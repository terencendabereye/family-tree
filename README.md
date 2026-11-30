# Family Tree

An offline Windows app to record a family and see it as a tree: people, partnerships, parents (birth, adoptive, step, foster, guardian), photos and documents, life stories and events. Data stays on your PC.

## Using it
- **Start screen**: new tree, open a folder, try the sample family, import a GEDCOM file, restore a backup.
- **Tree**: drag to pan, scroll to zoom, `F` to fit. Click a person to select them and see their lineage; the `+` buttons (or keys `P` parent, `A` partner, `C` child, `S` sibling) add relatives. Click a line to edit a partnership or a child's parents. Double-click shows that person's family. Right-click for more (views, hide descendants, delete). `Ctrl+Z` / `Ctrl+Y` undo and redo everything, even after a restart.
- **People**: sortable table with filters, full-text search (names, places, stories) and "Check data" for dates that look wrong.
- **Photos**: drag photos from Explorer onto a card, the profile or the Photos page. Tag people, set a portrait and crop it. HEIC is not supported yet (save as JPEG first).
- **⋯ menu**: export a poster (PDF one page or A4/A3 sheets, PNG, SVG) or GEDCOM (5.5.1 `.ged` + media folder, or 7.0 `.gdz`), with an option to hide living people's details; back up to a zip; open the tree's folder.

## Where data lives
Each tree is a folder (default `%USERPROFILE%\Family Trees\<name>`): `tree.db` (SQLite), `media\` (files named by SHA-256), `thumbs\`, `backups\` (a copy of the database once a day, last 10). Settings: `%USERPROFILE%\.family-tree\settings.json`.

## Development
```
npm install
npm run tauri dev        # app
npm test                 # layout tests (vitest)
cd src-tauri; cargo test # data, GEDCOM, media, poster, backup tests
```
End-to-end (real window over WebView2 CDP), with a throwaway profile:
```
$env:FAMILY_TREE_HOME="$env:TEMP\ft-e2e"; $env:WEBVIEW2_USER_DATA_FOLDER="$env:TEMP\ft-e2e-wv2"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333"; npm run tauri dev
node e2e/smoke.mjs   # editing, photos, export, import, backup
node e2e/perf.mjs    # imports a 2,000-person tree and measures it
```
Installer: `npm run tauri build` → `src-tauri/target/release/bundle/nsis/`.

## Web version (shared family, several contributors)
The same app runs as a website: `server/` is a Rust (axum) server with the web UI built in, using the same core code (`core/`) as the desktop app.

- **First visit** creates the administrator account. After that nobody can sign up without an **invitation link**.
- **Families**: anyone signed in can start a family tree (or import GEDCOM, or upload a desktop backup zip). In *⋯ → Family members and sharing* an owner makes invitation links (one use, 14 days) with a role: *Can look* (viewer), *Can edit* (editor) or *Owner* (can also share, rename, delete), or adds an existing account by username.
- Several people can edit at once; everyone's screen refreshes within a few seconds. **Undo only undoes your own changes**, and refuses if someone has changed the same details since.
- **Admin** (shield icon): add accounts, reset passwords, disable accounts, make sign-up links without a family.
- **To the desktop app**: *⋯ → Download for the desktop app* gives a backup zip; in the desktop app use *Restore a backup…*. GEDCOM export works too. A desktop backup zip can be uploaded the other way.

### Deploy on a VPS (Docker)
Needs Docker with the compose plugin, a domain name pointing at the server, and ports 80/443 open. A 512 MB VPS is enough to *run* it; the image is built by GitHub Actions (`.github/workflows/docker.yml`) and published as `ghcr.io/terencendabereye/family-tree`, so the server never builds anything.
```
git clone https://github.com/terencendabereye/family-tree.git && cd family-tree/deploy
cp .env.example .env        # set DOMAIN=family.yourdomain.com
docker compose up -d
```
Caddy fetches an HTTPS certificate automatically. Open `https://<DOMAIN>` and create the administrator account straight away. Data lives in the Docker volume `ft_data` (`server.db` with accounts, `trees/<id>/` per family, each with a daily database copy in `backups/`). Back it up with `docker compose cp app:/data ./family-tree-backup`. Update: `docker compose pull && docker compose up -d`.

On a 512 MB server, add some swap so large photo uploads can't run it out of memory:
```
fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

Without Docker: build `npm run build:web` then `cargo build --release -p family-tree-server` (on Linux) and run `target/release/family-tree-server` behind any HTTPS reverse proxy. Settings: `FT_DATA` (data folder, default `./data`), `FT_ADDR` (default `0.0.0.0:8080`). Cookies are HTTPS-only; for a quick local try over plain http set `FT_INSECURE_COOKIES=1`.

### Developing the web version
```
cargo run -p family-tree-server      # with FT_INSECURE_COOKIES=1 FT_DATA=<temp> FT_ADDR=127.0.0.1:8080
npm run dev:web                      # Vite on :1420, /api proxied to the server
npm run build:web                    # dist-web/, embedded into the server binary
cargo test -p family-tree-server     # API tests
node e2e/web.mjs                     # 3 people at once in Microsoft Edge (server must be running on :8080)
```

## Licence
GNU General Public License v3.0 or later — see [LICENSE](LICENSE).
