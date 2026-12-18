# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

GuitHub: version control, diff and blame for guitar tablature, as an invite-only website. Users upload Guitar Pro (and MusicXML/Capella) files; the server stores each upload as a git commit and shows bar-level diffs and blame. Tabs can be played back and edited in the browser (edits save as new versions). No CLI for end users.

## Commands

npm workspaces monorepo (`packages/core`, `packages/server`, `packages/web`). Node >= 20.19 (Node 22 recommended).

```sh
npm install
npm run build          # core → server → web, in that order (server and web depend on core's dist)
npm test               # vitest in core and server (web has no tests)
npm run typecheck      # builds core first, since server and web type-check against its dist
npm start              # node packages/server/dist/main.js — serves API + built web UI on 127.0.0.1:8080
```

Single test file / single test:

```sh
npm test -w @guithub/core -- test/diff.test.ts
npm test -w @guithub/server -- test/api.test.ts -t "partial test name"
```

Development: build, run the server (`npm start`, or `npm run dev -w @guithub/server` for `node --watch` on the built output), then `npm run dev -w @guithub/web` — Vite on :5173 proxies `/api` to :8080 so the session cookie behaves as in production. Server changes require `tsc` rebuild (no ts-node).

Server tests resolve `@guithub/core` to its TS source via an alias in `packages/server/vitest.config.ts`, so they do not need a core build. `git` must be on PATH for server tests and runtime.

First admin (no HTTP path exists to create one): `npm run create-admin -- --username alice --name "Alice" --email a@example.com` (password from `GUITHUB_ADMIN_PASSWORD`, else generated and printed).

Local testing: use `./data` (the default `GUITHUB_DATA_DIR`, gitignored) — don't point the server at a temp or scratch folder, since those get cleaned up and take the test account with them. `.claude/launch.json` defines `api` (the built server on :8080 with `./data`) and `web` (Vite on :5173) for the Claude desktop app's preview. Rebuild (`npm run build -w @guithub/web`, or the server/core) before restarting it. If `./data` is empty, create a test admin with `create-admin` and keep its password in `data/admin-password.txt`; never print it in chat or commit it. Don't read that file or script a login yourself: when the preview pane needs signing in, ask the user to sign in there as the test admin (username in `data/guithub.db`, currently `tester`) and give them the command for their OS (from the environment info) to copy the password, run from the repo root:

- Windows (PowerShell): `Get-Content data/admin-password.txt | Set-Clipboard`
- macOS: `pbcopy < data/admin-password.txt`
- Linux: `xclip -selection clipboard < data/admin-password.txt` (Wayland: `wl-copy < data/admin-password.txt`)

Remove a member's access: `npm run disable-user -- --username bob` (keeps the account and history, drops all sessions; an admin reset link re-enables it; warns if they were a band's only manager).

Debug scripts in `scripts/` import from `packages/core/dist`, so build core first:
- `node scripts/canon.mjs <file.gp|.atex>` — print the canonical text form
- `node scripts/difftest.mjs <before> <after>` — print the diff
- `diff-preview.mjs`, `highlight-preview.mjs`, `render-check.mjs` — HTML render checks without a browser

Server env vars (see `packages/server/src/start.ts`): `GUITHUB_DATA_DIR` (default `./data`), `GUITHUB_PORT`, `GUITHUB_HOST`, `GUITHUB_SECURE_COOKIES`, `GUITHUB_TRUST_PROXY`, `GUITHUB_PUBLIC_URL`, `GUITHUB_WEB_ROOT`.

## Architecture

**Core idea: git is the storage engine, operating on a canonical text projection of the score.**

- Each song is a bare git repo at `<dataDir>/songs/<id>.git` (`server/src/library.ts`). SQLite (`<dataDir>/guithub.db`, better-sqlite3) holds users, sessions, bands, songs, invites, password resets — not music.
- **Ownership** (`docs/plans/bands.md`): a song is owned by a user (personal, owner-only) or a band (`bands`, `band_members` with role manager/member/fan). Slugs are unique per owner; URLs are `/:owner/:song` (API `/api/songs/:owner/:slug/...`). Usernames and band slugs share one case-insensitive namespace with a reserved list (`server/src/names.ts`). Every song route goes through `songOr404` → `songAccess` (`server/src/bands.ts`); no access answers 404, and site admins get no song access. A band always keeps at least one manager (`changeBandMember` refuses the last demote/remove/leave with 409). Transfer only rewrites owner columns; repos are keyed by song id. There is no account directory: the only lookup is `GET /api/bands/:slug/candidates`, for that band's managers, matching usernames and display names (never email) for the add-member field (`components/UserLookup.tsx`; plan: `docs/plans/username-lookup.md`).
- A version commit (`server/src/songs.ts` `commitVersion`) contains:
  - `original.<ext>` — the uploaded bytes, untouched (downloads are byte-identical); absent on browser edits
  - `song.atex` — alphaTab's alphaTex rewrite of the score: what the viewer renders and the editor edits, and what canonical text is derived from. Absent on versions stored before the editor and on files alphaTab can't convert (those can't be edited). The first upload or edit on such an old song first writes a "Converted for editing" system commit, recorded in `conversion_commits` so blame passes `--ignore-rev` for it
  - `song.json` — metadata, `version.json` — provenance (filename, sha256, canonical format version)
  - `structure.tab` — one line per bar: time sig, tempo, key, sections, repeats
  - `tracks/NN-<name>.tab` — **one line per bar** of musical content per track
- Because line N == bar N, `git blame -M -C` on a track file gives per-bar authorship that survives inserted/moved bars (`server/src/history.ts`). Diffs are *not* git diffs: the server reads canonical files at two commits and runs `diffSongs` from core.
- Commits are written with plumbing only (`hash-object`, `mktree`, `commit-tree`, `update-ref` with old-value compare-and-swap) — no working tree anywhere, so concurrent uploads are safe (`server/src/git.ts`). Git runs with global/system config disabled and `LC_ALL=C`.

**`packages/core`** (pure, no I/O; depends on alphaTab):
- `canonical.ts` — alphaTab `Score` → canonical text. Must be a pure, deterministic function: explicit index iteration, stable sorts, locale-free number formatting. Uploads are rejected if re-parsing the same bytes doesn't canonicalize identically. **Any change that alters output bytes must bump `CANONICAL_FORMAT_VERSION` in `types.ts`**, since existing history was written with the old grammar.
- `tokenize.ts` — parses canonical bar lines back (bracket/quote-aware).
- `drums.ts` — drum tab (issue #47): alphaTex keeps no tab line for drum hits, so `importAlphaTex` and the web's `applyStaves` place each hit on a line from its drum (`placeAllDrums`); the number typed or shown is the drum number. Canonical writes drum numbers (`!42`), never the track's articulation index, which renumbers when a new drum is first used.
- `linediff.ts` — prefix/suffix trim + LCS over bar sequences; `diff.ts` — song/track/bar/beat/note diff; `describe.ts` — human wording ("string 5, fret 7 → 9").

**`packages/server`** — Fastify 5. `main.ts` only checks the Node version then dynamically imports `start.ts` (so a native-module ABI mismatch fails legibly — keep it that way). `app.ts` holds all `/api/*` routes (zod validation, rate-limited auth endpoints). `start.ts` serves `packages/web/dist` as an SPA; asset-looking paths 404 instead of falling back to `index.html`. Auth: scrypt passwords, cookie sessions; invite and reset tokens are stored only as SHA-256. `db.ts` migrations are an append-only array tracked by `user_version` — never edit an existing entry.

**`packages/web`** — React 18 + react-router + Vite. Every page that shows a score (song, editor, compare, blame) is framed by `components/ScoreLayout.tsx`, laid out like a file on GitHub: the title scrolls away, a bar with the actions pins to the top, and the side rails pin beside the centred score with their own scrollbars (plan: `docs/plans/score-layout.md`). The bar's height is measured and published as `--sticky-h`, `scroll-padding-top` and `StickyOffsetContext`, so don't hard-code an offset for it. The routes sit inside `components/ErrorBoundary.tsx` (keyed by path), so an error while a page draws shows a message with a Reload button instead of a blank page. The editor's draft survives the reload, but it is saved before the edit is drawn, so it can hold the edit that crashed; the message says to discard it if restoring fails again. `TabViewer.tsx` renders with alphaTab and overlays diff/blame highlights using alphaTab's `boundsLookup` per-bar rectangles. alphaTab scrolls the window to its cursor whenever a score loads, even with the player off, so every instance must either set `scrollMode: Off` or use `usePlaybackScroll` (follow only while playing). The song page and the editor let the reader show notation, tablature or both (`staves.ts`, `components/StavesToggle.tsx`): they render with `StaveProfile.Default` and set each staff's show flags on the drawn score only (plan: `docs/plans/staves-toggle.md`). The left rail's mixer (`components/Mixer.tsx`, plan: `docs/plans/mixer.md`): solo, mute and master volume are the listener's and never saved; only a track's volume, set in the editor, is part of the song. Don't subscribe to alphaTab's `midiLoaded` (it overflows the stack in 1.8.4); use `midiLoad`. `PlayerBar.tsx` adds alphaTab playback; the soundfont downloads only on the first press of Play. The view page and the editor must play back alike, so shared playback behaviour (Space to play/pause, click a beat to start there, follow-while-playing scroll, cursor styling) lives in `PlayerBar` / `playerSettings` and the global `.at-cursor-*` CSS, never in a page. `Editor.tsx` (`/:owner/:song/edit`) applies core edit ops to the version's alphaTex and saves it via `POST /edits` (plan: `docs/plans/editor.md`). A selection of beats (`anchor` to cursor, a core `BeatRange`) makes every action act on the range (plan: `docs/plans/multiselect.md`); range ops change everything first and `settle` once, since each settle re-imports the score.

**Tests** use fixtures in `/fixtures` (`.gp` plus matching `.atex` alphaTex sources). Core tests include property tests (fast-check); server API tests build the app against a temp data dir.

## Deployment

`docker compose up -d --build` with `.env` (`GUITHUB_DOMAIN`, `ACME_EMAIL`): app container behind Caddy for TLS. The container runs as uid 1000 and `./data` must be owned by that uid — git refuses repos owned by another user, and `safe.directory` can't help because global git config is disabled. `scripts/backup.sh` writes a git bundle per song plus a DB copy; `scripts/offsite-backup.sh` pushes that with restic (uses a fixed staging path on purpose so retention works).

## Pull requests

Screenshots for changes a user can see in `packages/web`:
- New feature: "after" screenshots of it in use.
- Visual bug fix: before (`main`) and after (branch), same song and view.
- Chores, refactors, non-visual fixes: none.

Use `./data`, with a song from `/fixtures` if needed. Save PNGs to `pr-screenshots/` (gitignored). Reference them in the body file as `![alt](pr-screenshots/<file>.png)` and pass each one with `--attach` to `gh pr create` or `gh pr edit` (gh 2.99+): gh uploads them to GitHub and rewrites those links, e.g. `gh pr create --body-file body.md --attach pr-screenshots/before.png --attach pr-screenshots/after.png`. (The old `pr-screenshots` branch stays on GitHub only because earlier PRs link to it; don't add to it.)
