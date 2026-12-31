const sheetUrl = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQaTqPVndPccN9h1-RYUulv59x-Ursqed9lsoDnMfejpp8VoI1DjYFh2Cq5Xr-471I8RcKX7vJ2yJgj/pub?gid=0&single=true&output=csv';
const sheetReturnUrl = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQaTqPVndPccN9h1-RYUulv59x-Ursqed9lsoDnMfejpp8VoI1DjYFh2Cq5Xr-471I8RcKX7vJ2yJgj/pub?output=csv&gid=2128186552';
const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbyvHlxSf3NoF8MBZQYiHvJrBmBhYVE6V_GcGhr8iSK6AeKs5SISoUN_Ho4owsjjV0_5Fw/exec';
const ADMIN_DB_URL = 'https://script.google.com/macros/s/AKfycbyvHlxSf3NoF8MBZQYiHvJrBmBhYVE6V_GcGhr8iSK6AeKs5SISoUN_Ho4owsjjV0_5Fw/exec';

const ADMIN_SESSION_KEY = 'msc_admin_session';
const BOTM_MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];

let libraryCatalogCache = null;
let _sessionInterval = null;
let _borrowRequestsData = [];
let _borrowRowsRaw = [];
let _returnRowsRaw = [];
let _returnedIds = new Set();
let _returnSearchRequests = [];
let _returnSearchLoadPromise = null;
let _returnSearchDataLoaded = false;
let _selectedReturnRequest = null;

function clearAdminSessionStorage() {
    localStorage.removeItem(ADMIN_SESSION_KEY);
    sessionStorage.removeItem('adminLoggedIn');
    sessionStorage.removeItem('loginTime');
    sessionStorage.removeItem('teacherUnlocked');
}

function getValidAdminSession() {
    try {
        const raw = localStorage.getItem(ADMIN_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed.token !== 'string' || parsed.token.length < 16) return null;
        if (typeof parsed.expiresAt !== 'number' || Date.now() >= parsed.expiresAt) return null;
        return parsed;
    } catch (e) {
        return null;
    }
}

function getOpenLibraryCoverUrl(isbn, size = 'L') {
    const cleanIsbn = String(isbn || '').replace(/[^0-9X]/gi, '');
    if (!cleanIsbn) return '';
    return `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(cleanIsbn)}-${size}.jpg`;
}

function verifyImageUrl(url) {
    return new Promise(resolve => {
        if (!url) return resolve('');
        const img = new Image();
        img.onload = () => resolve(img.naturalWidth > 1 ? url : '');
        img.onerror = () => resolve('');
        img.src = url;
    });
}

async function fetchLibraryCatalog() {
    if (libraryCatalogCache) return libraryCatalogCache;
    try {
        const SHEET_ID = '1ZfFEooX7fWIMA9tMZlxcUndPfw2ebSHGJMLRIoyzyO0';
        const SHEET_NAME = 'Catalog';
        const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(SHEET_NAME)}`;
        const res = await fetch(CSV_URL);
        const text = await res.text();
        const rows = parseCSV(text);
        if (rows.length < 2) return [];
        const headers = rows[0].map(h => h.trim());
        const data = rows.slice(1).map(row => {
            const obj = {};
            headers.forEach((h, i) => {
                obj[h] = row[i] ? row[i].trim() : '';
            });
            return obj;
        });
        libraryCatalogCache = data;
        return data;
    } catch (e) {
        return [];
    }
}

async function findBookInSpreadsheet(isbn) {
    if (!isbn) return null;
    const cleanIsbn = isbn.replace(/[^0-9X]/gi, '').toLowerCase();
    const catalog = await fetchLibraryCatalog();
    const found = catalog.find(b => {
        const bIsbn = (b['ISBN'] || b['isbn'] || '').replace(/[^0-9X]/gi, '').toLowerCase();
        return bIsbn && bIsbn === cleanIsbn;
    });
    if (found) {
        return {
            title: found['Book Name'] || found['Title'] || '',
            author: found['Author'] || '',
            genre: found['Genre'] || '',
            grade: found['Grade Level'] || '',
            msc: found['MSC'] || '',
            synopsis: found['Synopsis'] || '',
            cover: found['Cover Image'] || '',
            quantity: found['Quantity'] || 1
        };
    }
    return null;
}

async function getBookDetailsWithFallback(isbn) {
    if (!isbn) return null;
    const apiDetails = await fetchBookDetailsFromAPI(isbn);
    const sheetDetails = await findBookInSpreadsheet(isbn);

    if (!apiDetails && !sheetDetails) return null;

    return {
        title: (apiDetails && apiDetails.title) ? apiDetails.title : (sheetDetails ? sheetDetails.title : ''),
        author: (apiDetails && apiDetails.author) ? apiDetails.author : (sheetDetails ? sheetDetails.author : ''),
        genre: (apiDetails && apiDetails.genre) ? apiDetails.genre : (sheetDetails ? sheetDetails.genre : ''),
        synopsis: (apiDetails && apiDetails.synopsis) ? apiDetails.synopsis : (sheetDetails ? sheetDetails.synopsis : ''),
        cover: (apiDetails && apiDetails.cover) ? apiDetails.cover : (sheetDetails ? sheetDetails.cover : ''),
        grade: (sheetDetails ? sheetDetails.grade : ''),
        msc: (sheetDetails ? sheetDetails.msc : ''),
        quantity: (sheetDetails ? sheetDetails.quantity : 1)
    };
}

function handleQueryParams() {
    const params = new URLSearchParams(window.location.search);
    const bookISBN = params.get('bookISBN');
    const type = params.get('type');

    if (window.location.hash === '#openBorrowForm') {
        openModal('borrowChoiceModal');
    } else if (window.location.hash === '#openReturnForm') {
        openReturnModal();
    }

    if (!bookISBN) return;

    if (type === 'return') {
        setTimeout(() => {
            openReturnModal();
            const isbnInput = document.getElementById('returnSearchIsbn');
            isbnInput.value = bookISBN;
            isbnInput.dispatchEvent(new Event('input'));
        }, 0);
        return;
    }

    setTimeout(async () => {
        const details = await getBookDetailsWithFallback(bookISBN);

        if (type === 'borrow' || type === null) {
            if (details) {
                document.getElementById('borrowIsbnInput').value = bookISBN;
                document.getElementById('borrowAutoTitle').value = details.title || '';
                document.getElementById('borrowAutoAuthor').value = details.author || '';
            } else {
                document.getElementById('borrowIsbnInput').value = bookISBN;
                alert("Book details could not be auto-filled. Please fill in the remaining fields.");
            }
            openModal('borrowIsbnModal');
        }
    }, 500);
}

function parseTimestampToDate(value) {
    if (!value) return null;
    const strVal = String(value).trim();
    const num = Number(strVal);
    let d;

    if (!Number.isNaN(num) && num > 100000000) {
        const ms = num < 10000000000 ? num * 1000 : num;
        d = new Date(ms);
    } else {
        d = new Date(strVal);
    }

    return Number.isNaN(d.getTime()) ? null : d;
}

function formatTimestamp(value) {
    if (!value) return '';
    const d = parseTimestampToDate(value);
    if (!d) return value;

    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

document.addEventListener('DOMContentLoaded', function() {
    initSessionTimer();
    setupModalHandlers();
    setupTeacherControls();
    setupBotmForm();
    setupChangelogForm();
    setupReturnSearch();

    const btnProminentBorrow = document.getElementById('btnProminentBorrow');
    const btnProminentReturn = document.getElementById('btnProminentReturn');
    const openBorrowNav = document.getElementById('openBorrowForm');
    const openReturnNav = document.getElementById('openReturnForm');

    if (btnProminentBorrow) btnProminentBorrow.addEventListener('click', (e) => { e.preventDefault(); openModal('borrowChoiceModal'); });
    if (btnProminentReturn) btnProminentReturn.addEventListener('click', (e) => { e.preventDefault(); openReturnModal(); });
    if (openBorrowNav) openBorrowNav.addEventListener('click', (e) => { e.preventDefault(); openModal('borrowChoiceModal'); });
    if (openReturnNav) openReturnNav.addEventListener('click', (e) => { e.preventDefault(); openReturnModal(); });

    const adminDateFilter = document.getElementById('adminDateFilter');
    if (adminDateFilter) {
        adminDateFilter.addEventListener('change', () => {
            renderAllAdminTables();
        });
    }

    setupFormSubmission('borrowIsbnForm', 'Borrow', () => ({
        isbn: document.getElementById('borrowIsbnInput').value,
        title: document.getElementById('borrowAutoTitle').value,
        author: document.getElementById('borrowAutoAuthor').value,
        name: document.getElementById('borrowName').value,
        roomNumber: document.getElementById('borrowRoom').value,
        signature: document.getElementById('borrowSignature').value
    }), 'borrowIsbnModal');

    setupFormSubmission('borrowManualForm', 'Borrow', () => ({
        isbn: 'Manual',
        title: document.getElementById('borrowManualTitle').value,
        author: document.getElementById('borrowManualAuthor').value,
        name: document.getElementById('borrowManualName').value,
        roomNumber: document.getElementById('borrowManualRoom').value,
        signature: document.getElementById('borrowManualSignature').value
    }), 'borrowManualModal');

    setupIsbnLookup('borrowLookupBtn', 'borrowIsbnInput', 'borrowAutoTitle', 'borrowAutoAuthor');

    const borrowIsbnInput = document.getElementById('borrowIsbnInput');
    if (borrowIsbnInput) {
        borrowIsbnInput.addEventListener('keypress', function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                document.getElementById('borrowLookupBtn').click();
            }
        });
    }

    window.addEventListener('click', (event) => {
        if (event.target.classList.contains('modal')) {
            event.target.style.display = 'none';
        }
    });

    const dataContainer = document.getElementById('data-container');
    const dataContainer1 = document.getElementById('data-container1');
    if (dataContainer || dataContainer1) {
        loadAdminRequestsData(dataContainer, dataContainer1);
    }

    const massContainer = document.getElementById('massIsbnContainer');
    if (massContainer) {
        massContainer.innerHTML = '';
        const massInputs = [];
        for (let i = 1; i <= 15; i++) {
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'mass-isbn-input';
            input.placeholder = `ISBN ${i}`;
            input.style.marginBottom = '10px';
            massContainer.appendChild(input);
            massInputs.push(input);
        }
        massInputs.forEach((input, index) => {
            input.addEventListener('keypress', function(e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (index + 1 < massInputs.length) {
                        massInputs[index + 1].focus();
                    }
                }
            });
        });
    }

    const addNormalLookupBtn = document.getElementById('addNormalLookupBtn');
    if (addNormalLookupBtn) {
        addNormalLookupBtn.addEventListener('click', async () => {
            const isbn = document.getElementById('addNormalIsbn').value.trim();
            const details = await fetchBookDetailsFromAPI(isbn);
            if (details) {
                if (document.getElementById('addNormalTitle') && details.title) document.getElementById('addNormalTitle').value = details.title;
                if (document.getElementById('addNormalAuthor') && details.author) document.getElementById('addNormalAuthor').value = details.author;
                if (document.getElementById('addNormalGenre') && details.genre) document.getElementById('addNormalGenre').value = details.genre;
                if (document.getElementById('addNormalSynopsis') && details.synopsis) document.getElementById('addNormalSynopsis').value = details.synopsis;
                if (document.getElementById('addNormalCover')) {
                    document.getElementById('addNormalCover').value = details.cover || 'ERR_Cover_Image.jpeg';
                }
            } else {
                alert("Book details not found automatically. You may enter them manually.");
            }
        });
    }

    const normalForm = document.getElementById('addBookNormalForm');
    if (normalForm) {
        normalForm.addEventListener('submit', function(e) {
            e.preventDefault();
            const coverVal = document.getElementById('addNormalCover').value.trim();
            const data = {
                action: "addBook",
                sheetTarget: "Catalog",
                isbn: document.getElementById('addNormalIsbn') ? document.getElementById('addNormalIsbn').value : '',
                title: document.getElementById('addNormalTitle').value,
                author: document.getElementById('addNormalAuthor').value,
                genre: document.getElementById('addNormalGenre').value,
                grade: document.getElementById('addNormalGrade').value,
                msc: document.getElementById('addNormalMsc').value,
                synopsis: document.getElementById('addNormalSynopsis').value,
                cover: coverVal || 'ERR_Cover_Image.jpeg',
                quantity: document.getElementById('addNormalQuantity').value
            };
            fetch(SCRIPT_URL, {
                method: 'POST',
                mode: 'no-cors',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify(data)
            }).then(() => {
                libraryCatalogCache = null;
                alert("Book added successfully.");
                normalForm.reset();
                closeModal('addBookModal');
            }).catch(() => {
                alert("Book submission attempted. Please check Google Sheet.");
            });
        });
    }

    const massForm = document.getElementById('addBookMassForm');
    if (massForm) {
        massForm.addEventListener('submit', async function(e) {
            e.preventDefault();
            const inputs = document.querySelectorAll('.mass-isbn-input');
            const books = [];
            for (const input of inputs) {
                const isbn = input.value.trim();
                if (isbn) {
                    const details = await fetchBookDetailsFromAPI(isbn);
                    if (details) {
                        details.isbn = isbn;
                        details.cover = details.cover || 'ERR_Cover_Image.jpeg';
                        books.push(details);
                    } else {
                        const verifiedCover = await verifyImageUrl(getOpenLibraryCoverUrl(isbn, 'L'));
                        books.push({
                            isbn: isbn,
                            title: 'Unknown Title (' + isbn + ')',
                            author: 'Unknown Author',
                            genre: '',
                            grade: '',
                            msc: '',
                            synopsis: '',
                            cover: verifiedCover || 'ERR_Cover_Image.jpeg',
                            quantity: 1
                        });
                    }
                }
            }
            if (books.length === 0) {
                alert("No valid books found to add.");
                return;
            }
            const data = { action: "addMass", sheetTarget: "Catalog", books: books };
            fetch(SCRIPT_URL, {
                method: 'POST',
                mode: 'no-cors',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify(data)
            }).then(() => {
                libraryCatalogCache = null;
                alert(books.length + " books added successfully.");
                massForm.reset();
                closeModal('addBookModal');
            }).catch(() => {
                alert("Books submission attempted. Please check Google Sheet.");
            });
        });
    }

    const searchDel = document.getElementById('deleteSearchInput');
    if (searchDel) {
        searchDel.addEventListener('input', function() {
            const term = this.value.toLowerCase();
            const rows = document.getElementById('deleteBooksBody').querySelectorAll('tr');
            rows.forEach(row => {
                const title = row.cells[1] ? row.cells[1].textContent.toLowerCase() : '';
                const author = row.cells[2] ? row.cells[2].textContent.toLowerCase() : '';
                if (title.includes(term) || author.includes(term)) {
                    row.style.display = '';
                } else {
                    row.style.display = 'none';
                }
            });
        });
    }

    const selectAllDel = document.getElementById('selectAllDelete');
    if (selectAllDel) {
        selectAllDel.addEventListener('change', function() {
            const checkboxes = document.querySelectorAll('.delete-checkbox');
            checkboxes.forEach(cb => {
                if (cb.closest('tr').style.display !== 'none') {
                    cb.checked = this.checked;
                }
            });
        });
    }

    const btnDelSelected = document.getElementById('btnDeleteSelected');
    if (btnDelSelected) {
        btnDelSelected.addEventListener('click', () => {
            const checked = document.querySelectorAll('.delete-checkbox:checked');
            if (checked.length === 0) {
                alert('No books selected.');
                return;
            }
            const rows = Array.from(checked).map(cb => parseInt(cb.value, 10));
            const payload = JSON.stringify({ action: "deleteSelected", sheetTarget: "Catalog", rows: rows });
            fetch(SCRIPT_URL, {
                method: 'POST',
                mode: 'no-cors',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: payload
            }).then(() => {
                libraryCatalogCache = null;
                alert('Deletion requested successfully.');
                setTimeout(fetchDeleteChartData, 1500);
            });
        });
    }

    const btnDelAll = document.getElementById('btnDeleteAll');
    if (btnDelAll) {
        btnDelAll.addEventListener('click', () => {
            if (confirm("Are you sure you want to delete ALL books?")) {
                if (confirm("FINAL WARNING: Click OK to delete the entire library database.")) {
                    const payload = JSON.stringify({ action: "deleteAll", sheetTarget: "Catalog" });
                    fetch(SCRIPT_URL, {
                        method: 'POST',
                        mode: 'no-cors',
                        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                        body: payload
                    }).then(() => {
                        libraryCatalogCache = null;
                        alert('All books deleted.');
                        setTimeout(fetchDeleteChartData, 1500);
                    });
                }
            }
        });
    }

    const btnRefresh = document.getElementById('btnRefreshDelete');
    if (btnRefresh) {
        btnRefresh.addEventListener('click', fetchDeleteChartData);
    }

    const openBotmBtn = document.getElementById('openUpdateBotmModal');
    if (openBotmBtn) {
        openBotmBtn.addEventListener('click', () => {
            openModal('updateBotmModal');
            fetchUpcomingBotm();
        });
    }

    const openChangelogBtn = document.getElementById('openUpdateLatestModal');
    if (openChangelogBtn) {
        openChangelogBtn.addEventListener('click', () => openModal('updateLatestModal'));
    }

    fetchBotm();
    fetchChangelog();
    handleQueryParams();
});

function initSessionTimer() {
    const isAdminPage = window.location.pathname.includes('admin.html');
    if (!isAdminPage) return;

    const session = getValidAdminSession();
    if (!session) {
        clearAdminSessionStorage();
        window.location.replace('login.html');
        return;
    }

    const countdownEl = document.getElementById('sessionCountdown');
    if (_sessionInterval) clearInterval(_sessionInterval);

    const updateCountdown = () => {
        const remainingMs = session.expiresAt - Date.now();
        if (remainingMs <= 0) {
            clearInterval(_sessionInterval);
            clearAdminSessionStorage();
            alert("Session expired. Automatically logging out.");
            window.location.replace('login.html');
            return;
        }
        const totalSec = Math.ceil(remainingMs / 1000);
        const mins = Math.floor(totalSec / 60);
        const secs = totalSec % 60;
        if (countdownEl) {
            countdownEl.textContent = `Session: ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        }
    };

    updateCountdown();
    _sessionInterval = setInterval(updateCountdown, 1000);

    const deleteOnLeave = () => {
        clearAdminSessionStorage();
    };
    window.addEventListener('pagehide', deleteOnLeave);
    window.addEventListener('beforeunload', deleteOnLeave);
}

function logout() {
    if (_sessionInterval) clearInterval(_sessionInterval);
    clearAdminSessionStorage();
    window.location.replace('index.html');
}

function setupTeacherControls() {
    const btnTeacher = document.getElementById('btnTeacherControls');
    const unlockedSec = document.getElementById('unlockedTeacherControls');
    const authForm = document.getElementById('teacherAuthForm');

    if (sessionStorage.getItem('teacherUnlocked') === 'true' && unlockedSec) {
        unlockedSec.style.display = 'block';
    }

    if (btnTeacher) {
        btnTeacher.addEventListener('click', () => {
            if (sessionStorage.getItem('teacherUnlocked') === 'true') {
                unlockedSec.style.display = unlockedSec.style.display === 'none' ? 'block' : 'none';
            } else {
                openModal('teacherAuthModal');
            }
        });
    }

    if (authForm) {
        authForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const code = document.getElementById('teacherPinInput').value.trim();

            try {
                const res = await fetch(`/api/codes?teacherCode=${encodeURIComponent(code)}`);
                const data = await res.json();

                if (res.ok && data.codes) {
                    sessionStorage.setItem('teacherUnlocked', 'true');
                    sessionStorage.setItem('teacherCode', code);
                    closeModal('teacherAuthModal');
                    if (unlockedSec) unlockedSec.style.display = 'block';
                    alert("Teacher Controls Unlocked!");
                } else if (res.status === 403 && data.error) {
                    alert(data.error);
                } else {
                    alert(data.error || "Incorrect teacher code.");
                }
            } catch (err) {
                alert("Error authenticating teacher code.");
            }
        });
    }
}

function setupFormSubmission(formId, type, dataExtractor, modalId) {
    const form = document.getElementById(formId);
    if (form) {
        form.addEventListener('submit', function(e) {
            e.preventDefault();
            const extracted = dataExtractor();
            const reqId = type === 'Borrow' ? 'REQ-' + Math.random().toString(36).substr(2, 9).toUpperCase() : extracted.requestId;
            const data = {
                requestId: reqId,
                type: type,
                timestamp: new Date().getTime(),
                ...extracted
            };
            submitToGoogleSheet(data, type === 'Borrow' ? reqId : null);
            form.reset();
            closeModal(modalId);
        });
    }
}

async function fetchBookDetailsFromAPI(isbn) {
    if (!isbn) return null;
    const cleanIsbn = String(isbn || '').replace(/[^0-9X]/gi, '');
    if (!cleanIsbn) return null;

    try {
        const response = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${cleanIsbn}&jscmd=data&format=json`);
        if (response.ok) {
            const data = await response.json();
            const key = Object.keys(data)[0];
            if (key && data[key]) {
                const book = data[key];
                const apiCover = book.cover ? (book.cover.large || book.cover.medium || book.cover.small || '') : '';
                const fallbackCover = apiCover || await verifyImageUrl(getOpenLibraryCoverUrl(cleanIsbn, 'L'));

                return {
                    title: book.title || '',
                    author: book.authors ? book.authors.map(a => a.name).join(', ') : '',
                    genre: book.subjects ? book.subjects.slice(0, 3).map(s => (typeof s === 'string' ? s : s.name)).join(', ') : '',
                    synopsis: typeof book.description === 'string' ? book.description : (book.description && book.description.value) || '',
                    cover: fallbackCover,
                    grade: '',
                    msc: '',
                    quantity: 1
                };
            }
        }
    } catch (e) {
        console.error('Error fetching from Open Library:', e);
    }

    const directCover = await verifyImageUrl(getOpenLibraryCoverUrl(cleanIsbn, 'L'));
    if (directCover) {
        return {
            title: '',
            author: '',
            genre: '',
            synopsis: '',
            cover: directCover,
            grade: '',
            msc: '',
            quantity: 1
        };
    }

    return null;
}

async function lookupIsbn(isbn, titleInputId, authorInputId) {
    if (!isbn) return;
    const details = await getBookDetailsWithFallback(isbn);
    if (details) {
        if (titleInputId && document.getElementById(titleInputId)) {
            document.getElementById(titleInputId).value = details.title || '';
        }
        if (authorInputId && document.getElementById(authorInputId)) {
            document.getElementById(authorInputId).value = details.author || '';
        }
    } else {
        alert("Book details not found automatically. You can proceed with standard text entry.");
    }
}

function setupIsbnLookup(btnId, isbnInputId, titleInputId, authorInputId) {
    const btn = document.getElementById(btnId);
    if (btn) {
        btn.addEventListener('click', () => {
            const isbn = document.getElementById(isbnInputId).value.trim();
            lookupIsbn(isbn, titleInputId, authorInputId);
        });
    }
}

function submitToGoogleSheet(data, generatedId) {
    const payload = JSON.stringify(data);
    fetch(SCRIPT_URL, {
        method: 'POST',
        mode: 'no-cors',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: payload
    }).then(() => {
        if (generatedId) {
            alert(`Request successfully recorded! Your Request ID is: ${generatedId}. Please save it for returning.`);
        } else {
            alert("Request successfully recorded!");
        }
    }).catch(error => {
        console.error(error.message);
        alert("There was an error saving your request.");
    });
}

function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.style.display = 'flex';
    }
}

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.style.display = 'none';
    }
}

function setupModalHandlers() {
    const openAdd = document.getElementById('openAddBookModal');
    const openDel = document.getElementById('openDeleteBookModal');

    if (openAdd) openAdd.addEventListener('click', () => openModal('addBookModal'));
    if (openDel) openDel.addEventListener('click', () => { openModal('deleteBookModal'); fetchDeleteChartData(); });
}

function parseCSV(text) {
    const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0);
    return lines.map(line => {
        const row = [];
        let insideQuote = false;
        let cell = '';
        for (let i = 0; i < line.length; i++) {
            const char = line[i];
            if (char === '"') {
                insideQuote = !insideQuote;
            } else if (char === ',' && !insideQuote) {
                row.push(cell.trim().replace(/^"|"$/g, ''));
                cell = '';
            } else {
                cell += char;
            }
        }
        row.push(cell.trim().replace(/^"|"$/g, ''));
        return row;
    });
}

function getColumnIndices(headers) {
    let returnedIndex = headers.findIndex(h => (h || '').toLowerCase().includes('returned'));
    if (returnedIndex === -1) returnedIndex = 8;

    let reqIdIndex = headers.findIndex(h => {
        const lower = (h || '').toLowerCase().trim();
        return lower.includes('request id') || lower.includes('requestid') || lower === 'id';
    });
    if (reqIdIndex === -1) reqIdIndex = 1;

    return { returnedIndex, reqIdIndex };
}

function filterRowsByDate(rows, daysValue) {
    if (!rows || rows.length <= 1 || !daysValue || daysValue === 'all') {
        return rows;
    }
    const days = parseInt(daysValue, 10);
    if (Number.isNaN(days)) return rows;

    const cutoffMs = Date.now() - (days * 24 * 60 * 60 * 1000);
    const header = rows[0];
    const filtered = rows.slice(1).filter(rowData => {
        const d = parseTimestampToDate(rowData[0]);
        if (!d) return true;
        return d.getTime() >= cutoffMs;
    });
    return [header, ...filtered];
}

function isRowOverdue(rowTimestamp) {
    const d = parseTimestampToDate(rowTimestamp);
    if (!d) return false;
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    return (Date.now() - d.getTime()) > fourteenDaysMs;
}

function renderSheetRows(container, rows, tableType) {
    if (!rows || rows.length === 0) {
        container.innerHTML = '<p>No data available.</p>';
        return;
    }

    const headers = rows[0].map(h => h || '');
    let maxCols = headers.length;
    rows.forEach(row => { if (row.length > maxCols) maxCols = row.length; });

    const { returnedIndex, reqIdIndex } = getColumnIndices(headers);

    if (rows.length === 1) {
        container.innerHTML = '<p>No requests found for the selected time range.</p>';
        return;
    }

    let tableHtml = '<table><thead><tr>';
    for (let i = 0; i < maxCols; i++) {
        tableHtml += `<th>${headers[i] || `Col ${i + 1}`}</th>`;
    }
    tableHtml += '<th>Actions</th>';
    tableHtml += '</tr></thead><tbody>';

    rows.slice(1).forEach(rowData => {
        const reqId = (rowData[reqIdIndex] || '').toString().trim();
        const reqIdUpper = reqId.toUpperCase();
        const returnedVal = (rowData[returnedIndex] || '').toString().trim().toUpperCase();
        const isExplicitlyReturned = returnedVal === 'Y' || returnedVal === 'YES' || returnedVal === 'RETURNED';
        const isMatchedReturned = reqIdUpper !== '' && _returnedIds.has(reqIdUpper);
        const isReturned = isExplicitlyReturned || isMatchedReturned;
        const overdue = !isReturned && isRowOverdue(rowData[0]);

        let rowStyle = 'background-color: #fff9c4;';
        if (isReturned) {
            rowStyle = 'background-color: #d4edda; color: #155724; font-weight: bold;';
        } else if (overdue) {
            rowStyle = 'background-color: #f8d7da; color: #721c24; font-weight: bold;';
        }

        tableHtml += `<tr style="${rowStyle}">`;

        for (let i = 0; i < maxCols; i++) {
            let cell = rowData[i] || '';
            if (i === 0) {
                cell = formatTimestamp(cell);
            }
            if (i === returnedIndex && isReturned) {
                cell = 'Y';
            }
            const safeCell = String(cell).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            tableHtml += `<td>${safeCell}</td>`;
        }

        if (!isReturned) {
            const safeReqId = reqId.replace(/"/g, '&quot;');
            tableHtml += `<td><button class="action-btn return-btn" style="padding: 5px 15px; font-size: 0.95rem; min-width: auto; margin-top: 0;" data-reqid="${safeReqId}" data-table="${tableType}">Mark as Returned</button></td>`;
        } else {
            tableHtml += '<td>Returned</td>';
        }

        tableHtml += '</tr>';
    });
    tableHtml += '</tbody></table>';

    container.innerHTML = tableHtml;

    const returnBtns = container.querySelectorAll('.return-btn');
    returnBtns.forEach(btn => {
        btn.addEventListener('click', function() {
            const reqId = this.getAttribute('data-reqid');
            const tr = this.closest('tr');
            const cells = tr ? Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim()) : [];
            markAsReturned(reqId, {
                isbn: cells[2] || '',
                title: cells[3] || '',
                name: cells[5] || ''
            });
        });
    });
}

function renderAllAdminTables() {
    const filterEl = document.getElementById('adminDateFilter');
    const daysValue = filterEl ? filterEl.value : '30';

    const dataContainer = document.getElementById('data-container');
    if (dataContainer && _borrowRowsRaw.length > 0) {
        renderSheetRows(dataContainer, filterRowsByDate(_borrowRowsRaw, daysValue), 'borrow');
    }

    const dataContainer1 = document.getElementById('data-container1');
    if (dataContainer1 && _returnRowsRaw.length > 0) {
        renderSheetRows(dataContainer1, filterRowsByDate(_returnRowsRaw, daysValue), 'return');
    }
}

function rebuildReturnedIds() {
    _returnedIds = new Set();

    if (_returnRowsRaw.length > 1) {
        const retHeaders = _returnRowsRaw[0].map(h => h || '');
        const { reqIdIndex } = getColumnIndices(retHeaders);
        _returnRowsRaw.slice(1).forEach(r => {
            const id = (r[reqIdIndex] || '').toString().trim().toUpperCase();
            if (id) _returnedIds.add(id);
        });
    }

    if (_borrowRowsRaw.length > 1) {
        const borHeaders = _borrowRowsRaw[0].map(h => h || '');
        const { returnedIndex, reqIdIndex } = getColumnIndices(borHeaders);
        _borrowRowsRaw.slice(1).forEach(r => {
            const status = (r[returnedIndex] || '').toString().trim().toUpperCase();
            if (status === 'Y' || status === 'YES' || status === 'RETURNED') {
                const id = (r[reqIdIndex] || '').toString().trim().toUpperCase();
                if (id) _returnedIds.add(id);
            }
        });
    }
}

async function loadAdminRequestsData(borrowContainer, returnContainer) {
    try {
        const [borrowRes, returnRes] = await Promise.all([
            fetch(sheetUrl, { cache: 'no-store' }),
            fetch(sheetReturnUrl, { cache: 'no-store' })
        ]);

        if (borrowRes.ok) {
            const borrowText = await borrowRes.text();
            _borrowRowsRaw = parseCSV(borrowText);
            _borrowRequestsData = [];
            if (_borrowRowsRaw.length > 1) {
                _borrowRowsRaw.slice(1).forEach(r => {
                    _borrowRequestsData.push({
                        timestamp: r[0] || '',
                        requestId: r[1] || '',
                        isbn: r[2] || '',
                        title: r[3] || '',
                        author: r[4] || '',
                        name: r[5] || '',
                        room: r[6] || ''
                    });
                });
            }
        } else if (borrowContainer) {
            borrowContainer.innerHTML = '<p>Could not load borrow data.</p>';
        }

        if (returnRes.ok) {
            const returnText = await returnRes.text();
            _returnRowsRaw = parseCSV(returnText);
        } else if (returnContainer) {
            returnContainer.innerHTML = '<p>Could not load return data.</p>';
        }

        rebuildReturnedIds();
        renderAllAdminTables();
    } catch (error) {
        console.error(error);
        if (borrowContainer) borrowContainer.innerHTML = '<p>Could not load data.</p>';
        if (returnContainer) returnContainer.innerHTML = '<p>Could not load return data.</p>';
    }
}

function markAsReturned(reqId, rowMeta = {}) {
    const cleanId = (reqId || '').toString().trim();
    if (!cleanId) {
        alert("Missing Request ID for this row. Please check the Request ID column in the sheet.");
        return;
    }

    const payload = JSON.stringify({
        sheetTarget: "MarkReturned",
        action: "markReturned",
        type: "Return",
        requestId: cleanId,
        requestID: cleanId,
        isbn: rowMeta.isbn || '',
        title: rowMeta.title || '',
        name: rowMeta.name || '',
        returned: "Y",
        timestamp: Date.now()
    });

    fetch(SCRIPT_URL, {
        method: 'POST',
        mode: 'no-cors',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: payload
    }).then(() => {
        _returnedIds.add(cleanId.toUpperCase());
        renderAllAdminTables();
        alert(`Request ${cleanId} marked as returned. Verifying sheet in 2 seconds...`);
        setTimeout(() => {
            const dataContainer = document.getElementById('data-container');
            const dataContainer1 = document.getElementById('data-container1');
            loadAdminRequestsData(dataContainer, dataContainer1);
        }, 2000);
    }).catch(error => {
        console.error(error);
        alert("Error sending return update to Google Sheet.");
    });
}

function openReturnModal() {
    const inputs = ['returnSearchTitle', 'returnSearchId', 'returnSearchIsbn'];
    inputs.forEach(id => {
        const input = document.getElementById(id);
        if (input) input.value = '';
    });
    clearSelectedReturnRequest();
    const results = document.getElementById('returnSearchResults');
    if (results) results.innerHTML = '<p>Loading borrowed books...</p>';
    openModal('returnRequestModal');
    loadReturnSearchData();
}

async function loadReturnSearchData() {
    if (_returnSearchDataLoaded) {
        renderReturnSearchResults();
        return;
    }
    if (_returnSearchLoadPromise) return _returnSearchLoadPromise;

    const results = document.getElementById('returnSearchResults');
    _returnSearchLoadPromise = (async () => {
        try {
            const [borrowResponse, returnResponse] = await Promise.all([
                fetch(sheetUrl, { cache: 'no-store' }),
                fetch(sheetReturnUrl, { cache: 'no-store' })
            ]);
            if (!borrowResponse.ok || !returnResponse.ok) {
                throw new Error(`Borrow/return lookup failed (${borrowResponse.status}/${returnResponse.status}).`);
            }

            _borrowRowsRaw = parseCSV(await borrowResponse.text());
            _returnRowsRaw = parseCSV(await returnResponse.text());
            rebuildReturnedIds();

            if (_borrowRowsRaw.length < 2) {
                _returnSearchRequests = [];
            } else {
                const headers = _borrowRowsRaw[0];
                const findIndex = (includes, fallback) => {
                    const index = headers.findIndex(header => includes.some(term =>
                        String(header || '').toLowerCase().replace(/[^a-z0-9]/g, '').includes(term)
                    ));
                    return index === -1 ? fallback : index;
                };
                const { returnedIndex, reqIdIndex } = getColumnIndices(headers);
                const columns = {
                    timestamp: findIndex(['timestamp', 'borrowdate', 'dateborrowed'], 0),
                    requestId: reqIdIndex,
                    isbn: findIndex(['isbn', 'barcode'], 2),
                    title: findIndex(['bookname', 'booktitle', 'title'], 3),
                    author: findIndex(['author'], 4),
                    name: findIndex(['borrowername', 'fullname', 'studentname'], 5),
                    room: findIndex(['roomnumber', 'room'], 6),
                    returned: returnedIndex
                };

                _returnSearchRequests = _borrowRowsRaw.slice(1).map(row => ({
                    timestamp: row[columns.timestamp] || '',
                    requestId: String(row[columns.requestId] || '').trim(),
                    isbn: String(row[columns.isbn] || '').trim(),
                    title: String(row[columns.title] || '').trim(),
                    author: String(row[columns.author] || '').trim(),
                    name: String(row[columns.name] || '').trim(),
                    room: String(row[columns.room] || '').trim(),
                    returned: String(row[columns.returned] || '').trim().toUpperCase()
                })).filter(item => item.requestId && item.title && item.name
                    && !['Y', 'YES', 'RETURNED'].includes(item.returned)
                    && !_returnedIds.has(item.requestId.toUpperCase()));
            }
            _returnSearchDataLoaded = true;
            renderReturnSearchResults();
        } catch (error) {
            console.error('Could not load borrowed book records:', error);
            if (results) results.innerHTML = '<p>Could not load borrowed books. Close this window and try again.</p>';
            _returnSearchLoadPromise = null;
            _returnSearchDataLoaded = false;
        }
    })();
    return _returnSearchLoadPromise;
}

function normalizeReturnIsbn(value) {
    return String(value || '').replace(/[^0-9a-z]/gi, '').toLowerCase();
}

function setupReturnSearch() {
    ['returnSearchTitle', 'returnSearchId', 'returnSearchIsbn'].forEach(id => {
        const input = document.getElementById(id);
        if (input) {
            input.addEventListener('input', () => {
                clearSelectedReturnRequest();
                renderReturnSearchResults();
            });
        }
    });

    const confirmation = document.getElementById('returnConfirmOwnership');
    const returnMethodInputs = document.querySelectorAll('input[name="returnMethod"]');
    const updateButton = () => {
        const checkedMethod = document.querySelector('input[name="returnMethod"]:checked');
        const submitButton = document.getElementById('returnSubmitButton');
        if (submitButton) {
            submitButton.disabled = !_selectedReturnRequest || !confirmation?.checked || !checkedMethod;
        }
    };
    if (confirmation) confirmation.addEventListener('change', updateButton);
    returnMethodInputs.forEach(input => input.addEventListener('change', updateButton));

    const form = document.getElementById('returnRequestForm');
    if (form) {
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (!_selectedReturnRequest || !confirmation?.checked) {
                alert('Select your borrowed book and confirm that it belongs to you.');
                return;
            }

            const returnMethod = document.querySelector('input[name="returnMethod"]:checked');
            if (!returnMethod) {
                alert('Choose a return arrangement.');
                return;
            }

            const item = _selectedReturnRequest;
            submitToGoogleSheet({
                requestId: item.requestId,
                type: 'Return',
                timestamp: Date.now(),
                isbn: item.isbn || 'Manual',
                title: item.title,
                author: item.author,
                name: item.name,
                roomNumber: item.room,
                signature: '',
                returnMethod: returnMethod.value
            }, null);
            form.reset();
            clearSelectedReturnRequest();
            document.getElementById('returnSearchResults').innerHTML = '<p>Enter a book name, request ID, or ISBN to find your loan.</p>';
            closeModal('returnRequestModal');
        });
    }
}

function clearSelectedReturnRequest() {
    _selectedReturnRequest = null;
    const details = document.getElementById('returnSelectedDetails');
    if (details) details.hidden = true;
    const confirmation = document.getElementById('returnConfirmOwnership');
    if (confirmation) confirmation.checked = false;
    document.querySelectorAll('input[name="returnMethod"]').forEach(input => { input.checked = false; });
    const submitButton = document.getElementById('returnSubmitButton');
    if (submitButton) submitButton.disabled = true;
}

function renderReturnSearchResults() {
    const results = document.getElementById('returnSearchResults');
    if (!results) return;

    const titleQuery = document.getElementById('returnSearchTitle')?.value.trim().toLowerCase() || '';
    const idQuery = document.getElementById('returnSearchId')?.value.trim().toLowerCase() || '';
    const isbnQuery = normalizeReturnIsbn(document.getElementById('returnSearchIsbn')?.value);
    if (!titleQuery && !idQuery && !isbnQuery) {
        results.innerHTML = '<p>Enter a book name, request ID, or ISBN to find your loan.</p>';
        return;
    }

    if (!_returnSearchDataLoaded) {
        results.innerHTML = '<p>Loading borrowed books...</p>';
        return;
    }

    const matches = _returnSearchRequests.filter(item =>
        (!titleQuery || item.title.toLowerCase().includes(titleQuery) || item.name.toLowerCase().includes(titleQuery))
        && (!idQuery || item.requestId.toLowerCase().includes(idQuery))
        && (!isbnQuery || normalizeReturnIsbn(item.isbn).includes(isbnQuery))
    ).slice(0, 20);

    if (!matches.length) {
        results.innerHTML = '<p>No matching active loan found. Check your search or contact the librarian.</p>';
        return;
    }

    results.replaceChildren();
    matches.forEach(item => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'return-result';
        button.setAttribute('aria-pressed', String(_selectedReturnRequest?.requestId === item.requestId));
        const title = document.createElement('strong');
        title.textContent = item.title;
        const detail = document.createElement('span');
        detail.textContent = `Borrower: ${item.name} | Request ID: ${item.requestId} | ISBN: ${item.isbn || 'N/A'}`;
        const date = document.createElement('small');
        date.textContent = `Borrowed: ${formatTimestamp(item.timestamp) || 'Date unavailable'}`;
        button.append(title, detail, date);
        button.addEventListener('click', () => selectReturnRequest(item));
        results.appendChild(button);
    });
}

async function selectReturnRequest(item) {
    _selectedReturnRequest = item;
    const details = document.getElementById('returnSelectedDetails');
    details.hidden = false;
    document.getElementById('returnSelectedTitle').textContent = item.title;
    document.getElementById('returnSelectedBorrower').textContent = item.name;
    document.getElementById('returnSelectedIsbn').textContent = item.isbn || 'Not recorded';
    document.getElementById('returnSelectedDate').textContent = formatTimestamp(item.timestamp) || 'Date unavailable';
    document.getElementById('returnSelectedId').textContent = item.requestId;
    const cover = document.getElementById('returnSelectedCover');
    cover.alt = `Cover of ${item.title}`;
    cover.onerror = () => {
        cover.onerror = null;
        cover.src = 'ERR_Cover_Image.jpeg';
    };
    cover.src = 'ERR_Cover_Image.jpeg';

    if (item.isbn) {
        const bookDetails = await findBookInSpreadsheet(item.isbn);
        if (_selectedReturnRequest === item) {
            cover.src = (bookDetails && bookDetails.cover) || getOpenLibraryCoverUrl(item.isbn) || 'ERR_Cover_Image.jpeg';
        }
    }
    renderReturnSearchResults();
}

function toggleAutofillStrikethrough(enable, fieldIds) {
    fieldIds.forEach(id => {
        if (!id) return;
        const el = document.getElementById(id);
        if (el) {
            if (enable) el.classList.add('field-strikethrough');
            else el.classList.remove('field-strikethrough');
        }
    });
}

function parseBotmRow(row) {
    const rawMonth = (row[0] || '').trim();
    const title = (row[1] || '').trim() || 'Unknown Title';
    const author = (row[2] || '').trim() || 'Unknown Author';
    const col3 = (row[3] || '').trim();
    const col4 = (row[4] || '').trim();

    let month = rawMonth;
    let year = '';

    const yearMatch = rawMonth.match(/\b(19|20)\d{2}\b/);
    if (yearMatch) {
        year = yearMatch[0];
        month = rawMonth.replace(yearMatch[0], '').trim();
    } else if (/^(19|20)\d{2}$/.test(col3)) {
        year = col3;
    } else if (/^(19|20)\d{2}$/.test(col4)) {
        year = col4;
    }

    const monthIndex = BOTM_MONTH_NAMES.findIndex(
        m => m.toLowerCase() === month.toLowerCase()
    );

    return {
        month: monthIndex >= 0 ? BOTM_MONTH_NAMES[monthIndex] : month,
        monthIndex,
        year,
        title,
        author
    };
}

function setupBotmForm() {
    const form = document.getElementById('botmForm');
    if (form) {
        form.addEventListener('submit', async function(e) {
            e.preventDefault();
            const isbnEl = document.getElementById('botmIsbn') || document.getElementById('botmIsbnInput');
            const monthVal = document.getElementById('botmMonth') ? document.getElementById('botmMonth').value : '';
            const yearVal = document.getElementById('botmYear') ? document.getElementById('botmYear').value.trim() : '';

            if (!/^(19|20)\d{2}$/.test(yearVal)) {
                alert("Please enter a valid 4-digit year for the Book of the Month.");
                return;
            }

            const botmData = {
                action: "updateBotm",
                sheetTarget: "BOTM",
                isbn: isbnEl ? isbnEl.value : '',
                month: monthVal,
                year: Number(yearVal),
                monthLabel: `${monthVal} ${yearVal}`,
                title: document.getElementById('botmTitle') ? document.getElementById('botmTitle').value : '',
                author: document.getElementById('botmAuthor') ? document.getElementById('botmAuthor').value : '',
                timestamp: new Date().getTime()
            };

            try {
                await fetch(SCRIPT_URL, {
                    method: 'POST',
                    mode: 'no-cors',
                    redirect: 'follow',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: JSON.stringify(botmData)
                });
                alert("Book of the Month updated successfully!");
                form.reset();
                closeModal('updateBotmModal');
                fetchBotm();
                fetchUpcomingBotm();
            } catch (error) {
                alert("Error updating Book of the Month.");
            }
        });
    }

    const botmLookupBtn = document.getElementById('botmLookupBtn');
    if (botmLookupBtn) {
        botmLookupBtn.addEventListener('click', async () => {
            const isbnEl = document.getElementById('botmIsbn') || document.getElementById('botmIsbnInput');
            const isbn = isbnEl ? isbnEl.value.trim() : '';
            if (!isbn) return alert("Please enter an ISBN first.");
            const details = await getBookDetailsWithFallback(isbn);
            if (details) {
                if (document.getElementById('botmTitle')) document.getElementById('botmTitle').value = details.title || '';
                if (document.getElementById('botmAuthor')) document.getElementById('botmAuthor').value = details.author || '';
            } else {
                alert("Book details not found. Please enter manually.");
            }
        });
    }
}

async function fetchBotm() {
    try {
        const response = await fetch('https://docs.google.com/spreadsheets/d/e/2PACX-1vQaTqPVndPccN9h1-RYUulv59x-Ursqed9lsoDnMfejpp8VoI1DjYFh2Cq5Xr-471I8RcKX7vJ2yJgj/pub?gid=399990247&single=true&output=csv');
        const textData = await response.text();
        const rows = parseCSV(textData);

        const now = new Date();
        const currentMonth = BOTM_MONTH_NAMES[now.getMonth()];
        const currentYear = String(now.getFullYear());

        const mEl = document.getElementById('botmMonthDisplay');
        const tEl = document.getElementById('botmTitleDisplay');
        const aEl = document.getElementById('botmAuthorDisplay');

        if (rows.length > 1) {
            const parsed = rows.slice(1).map(parseBotmRow);
            const matches = parsed.filter(
                entry => entry.month === currentMonth && entry.year === currentYear
            );
            const active = matches.length > 0 ? matches[matches.length - 1] : null;

            if (active) {
                if (mEl) mEl.innerHTML = `<strong>Month:</strong> ${active.month} ${active.year}`;
                if (tEl) tEl.innerHTML = `<strong>Title:</strong> ${active.title}`;
                if (aEl) aEl.innerHTML = `<strong>Author:</strong> ${active.author}`;
            } else {
                if (mEl) mEl.innerHTML = `<strong>Month:</strong> ${currentMonth} ${currentYear}`;
                if (tEl) tEl.innerHTML = `<strong>Title:</strong> No book scheduled for ${currentMonth} ${currentYear}`;
                if (aEl) aEl.innerHTML = `<strong>Author:</strong> —`;
            }
        }
    } catch (error) {
        console.error('Error fetching Book of the Month:', error);
    }
}

async function fetchUpcomingBotm() {
    const previewEl = document.getElementById('botmUpcomingPreview');
    if (!previewEl) return;
    try {
        const response = await fetch('https://docs.google.com/spreadsheets/d/e/2PACX-1vQaTqPVndPccN9h1-RYUulv59x-Ursqed9lsoDnMfejpp8VoI1DjYFh2Cq5Xr-471I8RcKX7vJ2yJgj/pub?gid=399990247&single=true&output=csv');
        const textData = await response.text();
        const rows = parseCSV(textData);
        if (rows.length <= 1) {
            previewEl.innerHTML = '<p style="color:#6c757d;text-align:center;margin:0;font-size:0.9rem;">No upcoming schedule found.</p>';
            return;
        }

        const now = new Date();
        const currentKey = now.getFullYear() * 12 + now.getMonth();

        const upcoming = rows.slice(1)
            .map(parseBotmRow)
            .filter(entry => {
                if (!entry.year || entry.monthIndex < 0) return false;
                const entryKey = Number(entry.year) * 12 + entry.monthIndex;
                return entryKey >= currentKey;
            })
            .sort((a, b) => (Number(a.year) * 12 + a.monthIndex) - (Number(b.year) * 12 + b.monthIndex));

        if (upcoming.length === 0) {
            previewEl.innerHTML = '<p style="color:#6c757d;text-align:center;margin:0;font-size:0.9rem;">No upcoming books scheduled with a year.</p>';
            return;
        }

        previewEl.innerHTML = upcoming.map(entry =>
            `<div style="padding:6px 4px;border-bottom:1px solid #dee2e6;font-size:0.9rem;"><strong>${entry.month} ${entry.year}:</strong> ${entry.title} — <em>${entry.author}</em></div>`
        ).join('');
    } catch (error) {
        previewEl.innerHTML = '<p style="color:#dc3545;text-align:center;margin:0;font-size:0.9rem;">Could not load schedule.</p>';
    }
}

function setupChangelogForm() {
    const form = document.getElementById('changelogForm');
    if (form) {
        form.addEventListener('submit', async function(e) {
            e.preventDefault();
            const msgInput = document.getElementById('changelogMessage').value;
            const changelogData = {
                action: "updateChangelog",
                sheetTarget: "Changelog",
                version: document.getElementById('changelogVersion') ? document.getElementById('changelogVersion').value : '1.0.0',
                message: msgInput.substring(0, 300),
                timestamp: new Date().getTime()
            };

            try {
                await fetch(SCRIPT_URL, {
                    method: 'POST',
                    mode: 'no-cors',
                    redirect: 'follow',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: JSON.stringify(changelogData)
                });
                alert("Changelog updated successfully!");
                form.reset();
                closeModal('updateLatestModal');
                fetchChangelog();
            } catch (error) {
                alert("Error updating Changelog.");
            }
        });
    }
}

async function fetchChangelog() {
    try {
        const response = await fetch('https://docs.google.com/spreadsheets/d/e/2PACX-1vQaTqPVndPccN9h1-RYUulv59x-Ursqed9lsoDnMfejpp8VoI1DjYFh2Cq5Xr-471I8RcKX7vJ2yJgj/pub?gid=799275151&single=true&output=csv');
        const textData = await response.text();
        const rows = parseCSV(textData);

        if (rows.length > 1) {
            const latest = rows[rows.length - 1];
            const version = latest[0] || '';
            const msg = latest[1] || '';
            const timeStr = formatTimestamp(latest[2]);
            const displayEl = document.getElementById('latestUpdateDisplay');
            if (displayEl) {
                displayEl.textContent = `[${timeStr}] v${version}: ${msg}`;
            }
        }
    } catch (error) {
        console.error('Error fetching Changelog:', error);
    }
}

async function fetchDeleteChartData() {
    const bodyEl = document.getElementById('deleteBooksBody');
    if (!bodyEl) return;
    bodyEl.innerHTML = '<tr><td colspan="4" style="text-align:center;">Loading...</td></tr>';
    try {
        const response = await fetch(ADMIN_DB_URL);
        const books = await response.json();
        bodyEl.innerHTML = '';
        if (Array.isArray(books) && books.length > 0) {
            books.forEach(book => {
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td style="text-align: center;"><input type="checkbox" class="delete-checkbox" value="${book.row}"></td>
                    <td>${book.title || book['Book Name'] || ''}</td>
                    <td>${book.author || book['Author'] || ''}</td>
                    <td>${book.quantity || book['Quantity'] || 1}</td>
                `;
                bodyEl.appendChild(tr);
            });
        } else {
            bodyEl.innerHTML = '<tr><td colspan="4" style="text-align:center;">No books found.</td></tr>';
        }
    } catch (error) {
        bodyEl.innerHTML = '<tr><td colspan="4" style="text-align:center;">Error loading books.</td></tr>';
    }
}
