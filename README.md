# MSClibrary

The MSC Book Collection is a responsive, static library website for Merryhill School Calvine. It provides a searchable catalog, borrowing and return workflows, staff administration, update history, and help documentation.

## Live sites

- **GitHub Pages:** https://808-en.github.io/MSClibrary
- **Cloudflare Pages:** https://msclibrary.pages.dev

## Preview

![MSC Book Collection header](Header-IMG.jpg)

## Features

- Search and filter the catalog by title, author, genre, and grade level.
- Submit borrowing and return requests.
- Manage catalog and staff codes from the admin page.
- Review library updates on the changelog.
- Read guides and grade-level descriptions on the help page.
- Browse every public file and resource through `sitemap.html`.

## Grade levels

The catalog uses a single `Grade Level` value. `Grades 1–3` means basic books, followed by developing, middle-grade, and advanced reading ranges. Grade level is a guide rather than an exclusion.

## Repository layout

- `index.html` — Homepage and borrowing/return entry points
- `library.html` — Searchable book catalog
- `help.html` — Help, guides, credits, and grade-level explanation
- `changelog.html` — Website update history
- `login.html` — Staff PIN login
- `admin.html` — Staff catalog and code management
- `sitemap.html` — Human-readable site and file map
- `sitemap.xml` — Machine-readable search-engine sitemap
- `404.html` — Custom not-found page
- `style.css` — Shared site styling
- `script.js` — Homepage and shared client-side behavior
- `Lr5.html` — Spreadsheet redirect page
- `functions/api/codes.js` — Staff code API behavior

## Technology

The site uses semantic HTML, CSS, and browser JavaScript. It does not require a framework or build step. Catalog, changelog, and code features connect to external spreadsheet/API services.

## Editing

Update page content directly in the relevant HTML file. Shared visual styles belong in `style.css`, and shared behavior belongs in `script.js`. Keep `help.html`, `sitemap.html`, and `sitemap.xml` synchronized when pages are added or renamed.

## Security and deployment

Front-end PIN checks are not a substitute for server-side authorization. Use the API and staff controls only with appropriate access policies, and do not place secrets in repository files.

## License

MSClibrary is distributed under the GNU General Public License v3.0. See `LICENSE.md`.

## Support

For project support or bug reports, email `atticusherr@gmail.com`.
