# Family Tree

Family tree app in two forms from one codebase: offline Windows desktop app (Tauri v2) and a multi-user website (`server/`, axum). React/TS + Fluent UI front end, Rust + SQLite. See README.md.

## Workspace
- `core/` (crate `ft_core`): everything about a tree — db, journal, family rules, dates, media, GEDCOM, poster, backup, sample, and `commands.rs` (tree commands by name + JSON args, used by the server). Most modules below live here.
- `src-tauri/`: desktop shell (Tauri commands, settings, ftmedia protocol).
- `server/`: web server. `store.rs` = server.db (users, sessions, trees, members, invites; argon2 passwords, session tokens stored as SHA-256). `app.rs` = routes; tree data in `<FT_DATA>/trees/<id>/` in the desktop format; web UI embedded from `dist-web/` (rust-embed; debug builds read it from disk).
- Front end: `src/platform.ts` decides desktop vs web (`VITE_TARGET=web`, `.env.web`): `invoke` goes to Tauri or `POST /api/t/<tree>/call/<cmd>`; uploads/downloads replace file dialogs. `src/web/` = web-only screens (sign in, families, members, account, admin).
- Deploy: `Dockerfile` (node build → rust build → debian-slim + fonts-noto-core), `deploy/docker-compose.yml` with Caddy for HTTPS.

## Web rules
- Roles owner > editor > viewer, enforced on the server (`require` in app.rs; `commands::is_read`). The UI hides editing for viewers (`canEdit`).
- Every non-GET `/api` request needs header `X-FT: 1` (CSRF guard); cookies HttpOnly, SameSite=Lax, Secure unless `FT_INSECURE_COOKIES=1`.
- Journal rows carry `user_id`; undo/redo are per user and refuse when the rows changed since (`still_matches`). Desktop uses user `None`.
- Clients poll `tree_version` every 4 s and reload when it changes (skipped while a dialog/editor field is focused).
- Restoring a backup on the server clears its undo history.
- Phones (≤760 px, `useNarrow`): two-row header (back, title, search, undo, ⋯ / tabs + view), round Add button, tree opens at 50 % at the top, press-and-hold = right-click menu (opened after the release click, else Fluent closes it at once), bigger + handles, People shows name + born only, one-column forms, tooltips hidden on touch screens. `node e2e/mobile.mjs` screenshots every screen at 390×844 and flags anything wider than the screen.
- Invitation links work once; registering with one consumes it (the client must not accept it again).

## Layout
- `core/src/db.rs` schema + migrations (append only). `journal.rs`: every write goes through `Tx`, which records row-level ops; undo/redo replays their inverse (stored in `change`, survives restart). Use `Tx::begin_unjournaled` for bulk work (sample, import).
- `family.rs` people/partnerships/parent links + integrity rules (no cycles, max 2 biological parents, no duplicates) and read queries. `dates.rs` flexible dates (stored normalised + `*_sort` key).
- `media.rs` content-addressed files + thumbnails, served to the page by the `ftmedia:` protocol (`http://ftmedia.localhost/thumb/<hash>/<256|1024>`, `/file/<hash>.<ext>`), only those two folders.
- `gedcom.rs` import/export 5.5.1 and 7.0 (.gdz). Own tags: `_KIND`, `_ENDED`, `_START`, `_NOPART` (parents without a partnership), `_FREL/_MREL` incl. `None`, `_SUMMARY`. Unmapped record tags kept in `gedcom_extra`.
- `poster.rs` SVG → PNG (resvg) / PDF (svg2pdf chunk, single page or tiled A4/A3). resvg must stay on the same usvg version as svg2pdf (0.45).
- `backup.rs` zip backup/restore (restore always into a new folder), daily `VACUUM INTO` copy.
- `src/layout/` pure TS layout engine (unions, partner blocks, ranks + dummies, barycentre ordering, isotonic placement, lanes). Tests in `layout.test.ts`.
- `src/tree/TreeCanvas.tsx` pan/zoom moves an HTML layer (compositor only); selection/dimming toggles classes, not React state, for speed. `TreeDrawing.tsx` is shared with poster export (`tree/poster.ts`).

## Gotchas learned
- Fluent dialogs must stay mounted and be driven by `open` (see `useSticky` in `edit/common.tsx`); unmounting an open one leaves `#root` aria-hidden. The start screen waits for the dialog to close before switching screens.
- Don't put a `className` on `FluentProvider` that sizes it: Fluent copies it to pop-up portals (an invisible full-screen layer blocked clicks).
- Fluent `DialogSurface` sizes need `!important` overrides; Dropdown has a 250px min-width (override inside grids).
- In server-rendered SVG (poster), avoid `clipPath` (React warns); portraits use `<mask>`.
- d3-zoom needs an explicit `.extent()` (default reads SVGLength and throws while hidden).
- e2e: `window.__testDialogs` (dev builds only, `src/dialogs.ts`) answers native file dialogs; a flat SVG line has no height so wait for `attached`, not visible.
- Wording: neutral relationship words; no labels for previous partners (see memory).

## Measured (2,000 people, dev build)
Import ~1–1.6 s, draw ~15 ms, zoom ~80 fps, pan ~90 fps, select ~0.3 s (browser repaint of the dimmed tree).

## Not built yet
Web: email (invites are links you send yourself), password reset by email, per-person edit history view, live push (polling only).
Desktop + web:
GEDCOM merge into an existing tree, place table/maps, sources UI (data model + GEDCOM only), HEIC, relationship finder, timeline, web sharing.
