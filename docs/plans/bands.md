# Plan: bands (orgs), roles, and personal songs

The model follows GitHub's: a song is owned by a **user** (personal) or a **band** (an org). A user can belong to any number of bands, and has a role in each. Nobody is in a band by default.

## Decisions made

- **Existing data.** Clean slate: the migration deletes every existing song, and user accounts are kept. The site is in development, so old data and old URLs need no compatibility.
- **Personal songs.** Only the owner can see a personal song. To share it, transfer it into a band.
- **Invites.** Band managers can invite new people to the site, and the invite carries a band and a role. Site admins keep account duties (invites, resets, disable) but get **no** automatic read access to bands' songs.
- **URLs.** GitHub-style `/:owner/:song`. Users and bands share one name namespace. Old `/songs/:slug` links are simply dropped, with no redirect, because the site is still in development.

## Roles

| Access          | Personal owner | Manager | Member | Fan | Anyone else |
|-----------------|:--------------:|:-------:|:------:|:---:|:-----------:|
| See, diff, blame, download | ✓ | ✓ | ✓ | ✓ | 404 |
| Upload a version          | ✓ | ✓ | ✓ |   | 404 |
| Create a song             | ✓ | ✓ | ✓ |   | — |
| Rename or transfer a song | ✓ | ✓ |   |   | — |
| Add or remove members, change roles, invite | — | ✓ | | | — |
| Rename the band           | — | ✓ |   |   | — |

Every song route goes through one function, `songAccess(user, song) → 'none' | 'read' | 'write' | 'manage'`, which sits behind `songOr404` in `app.ts`. Each route asks for the level it needs. `none` returns **404, not 403**, so a private song's existence doesn't leak.

Invariant: a band always has at least one manager. Demoting, removing or leaving as the last manager is refused. `disable-user` warns when it disables a sole manager and lists the bands affected.

Any signed-in user can create a band and becomes its first manager.

## Schema: migration 4 (append-only, in `db.ts`)

- `bands(id PK, slug TEXT NOT NULL UNIQUE COLLATE NOCASE, name, created_at, created_by → users)`
- `band_members(band_id → bands ON DELETE CASCADE, user_id → users, role CHECK (role IN ('manager','member','fan')), added_at, added_by → users, PRIMARY KEY (band_id, user_id))`, plus an index on `user_id`.
- **`DROP TABLE songs` and recreate it.** It's a clean slate, so no rows are copied. Nothing has a foreign key to `songs(id)`, so dropping it is safe.
  - New columns `owner_user_id → users` and `owner_band_id → bands`, with `CHECK ((owner_user_id IS NULL) != (owner_band_id IS NULL))`.
  - Slugs become unique per owner, through partial unique indexes on `(owner_band_id, slug)` and `(owner_user_id, slug)`.
  - Keep `songs_updated`.
- `invites`: add nullable `band_id → bands` and `role`.
- No data is migrated. The old bare repos in `<dataDir>/songs/*.git` are orphaned, so delete them on the server once, when the migration deploys. They are unreadable without their rows anyway.

There's one namespace across `users.username` and `bands.slug`. Band creation and user creation each check the other table inside the same transaction. better-sqlite3 is synchronous and single-process, so that check is race-free.

**Reserved names** apply to usernames and band slugs: `api songs bands new account members invite reset login logout settings admin assets static health`. Before the migration ships, check that no current username collides with these.

Unaffected:
- Git repos are keyed by song id (`repoDirFor`), so storage stays as it is.
- `backup.sh` needs no change.
- `CANONICAL_FORMAT_VERSION` stays the same.

## API

- **Song routes** move to `/api/songs/:owner/:slug/...` (versions, file, diff, blame). Each checks `songAccess`.
- `GET /api/songs` returns only songs I can read (mine plus my bands'), with `owner: {kind, name}`.
- `POST /api/songs` takes `owner` (my username or a band slug where I'm a manager or member). It defaults to me.
- `POST /api/songs/:owner/:slug/transfer {to}` needs manage access on the source and write access on the target. It's a metadata-only change: re-slug the song if the name is taken at the target.
- **Bands**:
  - `POST /api/bands` creates a band.
  - `GET /api/bands` lists my bands with my role in each.
  - `GET /api/bands/:slug` is visible to members of any role.
  - `PATCH /api/bands/:slug` lets a manager change the name.
  - `GET|POST|PATCH|DELETE /api/bands/:slug/members[/:username]` handles membership. A manager can add existing users by **exact username**, with no directory search. A member can delete themselves, which is how they leave.
- `GET /api/owners/:name` returns the profile page data for a user or band, plus the songs on it that I can read.
- **Invites**:
  - A manager's invite needs `{band, role}`.
  - An admin's invite can be plain or for a band.
  - `acceptInvite` inserts the user and the `band_members` row in one transaction.
  - Managers can list and revoke their band's pending invites.
- `GET /api/users` (all users) becomes **admin-only**, because otherwise it leaks across bands. The Members page becomes the admin's accounts page, and band member lists replace it for everyone else.

## Web

- **Routes:**
  - `/:owner` (user or band page)
  - `/:owner/:song`
  - `/:owner/:song/compare`
  - `/:owner/:song/blame`
  - `/bands/new`
  - `/:band/members` (a manager edits; anyone else views)
  - The reserved names keep the static routes from colliding.
- **Songs home** shows my songs and my bands' songs, grouped or filterable by owner.
- **New song** gets an owner picker: me, plus bands where I'm a manager or member.
- **Role-aware UI.** Upload is hidden for fans, and transfer and members controls are shown only to managers. The server still enforces every rule.

## Tests (`packages/server/test`)

- A table-driven matrix of role × route, covering personal owner, manager, member, fan and non-member, across every song route. It asserts the 404s, and it's the security-critical test.
- Last-manager guard: demote, remove, leave.
- Namespace collision: user vs. band, case-insensitive, reserved names.
- Per-owner slugs: the same title in two bands gives no `-2`.
- Invite with band and role, and that the membership is created atomically on accept.
- Transfer: permissions, slug clash at the target, history intact.

## Phasing: both phases ship in one PR, since phase 1 alone leaves bands with no way to add members, and main auto-deploys

Phase 1 has to carry the URL change. With a clean slate, there is no reason to keep global slugs around for a release in between.

1. **Ownership, access, and namespaced URLs.**
   - Migration: bands, band_members, the new `songs` table, invite columns.
   - Reserved names.
   - `songAccess` on every song route.
   - The `/api/songs/:owner/:slug` API and the `/:owner/:song` web routes. The old `/songs/:slug` routes are removed outright.
   - Scoped `GET /api/songs`, and admin-only `GET /api/users`.
   - Create a band, plus an owner picker on new songs. That's the minimum needed to have any band songs at all.
   - Personal songs.
2. **Band management.**
   - Member and role management, with the last-manager guard.
   - Band invites.
   - Transfer.
   - Role-aware UI.
   - The `disable-user` warning.

## Later (not in this plan)

- **Fork** a song into my account or another band. A bare-repo `git fetch` into a new repo makes this cheap, and it's the most GitHub-like next step.
- **Blame identity.** Commits store display name and email, and colours key off the name. Across bands, two different people with the same display name would share a colour. A commit trailer with the user id would fix it.
- Deleting songs and bands, public or unlisted visibility, and band activity feeds.
