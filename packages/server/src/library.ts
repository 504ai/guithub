import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { SongMetadata } from '@guithub/core';
import type { Db, OwnedSongRow, SongRow } from './db.js';
import { initBareRepo } from './git.js';
import type { CommitVersionResult } from './songs.js';

/** Every song is a bare git repository under `<dataDir>/songs/<id>.git`. */
export function repoDirFor(dataDir: string, songId: string): string {
  return join(dataDir, 'songs', `${songId}.git`);
}

export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'song'
  );
}

/** Where a song lives: exactly one of a user or a band. */
export type SongOwner = { readonly userId: string } | { readonly bandId: string };

function ownerId(owner: SongOwner): string {
  return 'userId' in owner ? owner.userId : owner.bandId;
}

/** Slugs are unique per owner. Ids are UUIDs, so one id never matches both columns. */
function uniqueSlug(db: Db, owner: SongOwner, base: string): string {
  const exists = db.prepare(
    'SELECT 1 FROM songs WHERE slug = ? AND ? IN (owner_user_id, owner_band_id)'
  );
  const id = ownerId(owner);
  if (!exists.get(base, id)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!exists.get(candidate, id)) return candidate;
  }
}

export interface CreateSongInput {
  readonly title: string;
  readonly artist?: string;
  readonly userId: string;
  readonly owner: SongOwner;
  readonly dataDir: string;
}

export async function createSong(db: Db, input: CreateSongInput): Promise<OwnedSongRow> {
  const now = new Date().toISOString();
  const row: SongRow = {
    id: randomUUID(),
    slug: uniqueSlug(db, input.owner, slugify(input.title)),
    owner_user_id: 'userId' in input.owner ? input.owner.userId : null,
    owner_band_id: 'bandId' in input.owner ? input.owner.bandId : null,
    title: input.title,
    artist: input.artist ?? '',
    created_at: now,
    created_by: input.userId,
    updated_at: now,
    updated_by: null,
    head_commit: null,
    version_count: 0,
    track_count: 0,
    bar_count: 0
  };

  // The repository is created before the row so that a crash leaves at most an
  // orphaned empty repo, never a song row pointing at storage that does not exist.
  await initBareRepo(repoDirFor(input.dataDir, row.id));

  db.prepare(
    `INSERT INTO songs
       (id, slug, owner_user_id, owner_band_id, title, artist, created_at, created_by,
        updated_at, updated_by, head_commit, version_count, track_count, bar_count)
     VALUES
       (@id, @slug, @owner_user_id, @owner_band_id, @title, @artist, @created_at, @created_by,
        @updated_at, @updated_by, @head_commit, @version_count, @track_count, @bar_count)`
  ).run(row);
  return db.prepare(`${SELECT_OWNED} WHERE s.id = ?`).get(row.id) as OwnedSongRow;
}

const SELECT_OWNED = `
  SELECT s.*, COALESCE(u.username, b.slug) AS owner_name
  FROM songs s
  LEFT JOIN users u ON u.id = s.owner_user_id
  LEFT JOIN bands b ON b.id = s.owner_band_id`;

/** Songs the user can read: their own, and those of every band they have a role in. */
export function listReadableSongs(db: Db, userId: string): OwnedSongRow[] {
  return db
    .prepare(
      `${SELECT_OWNED}
       WHERE s.owner_user_id = @userId
          OR s.owner_band_id IN (SELECT band_id FROM band_members WHERE user_id = @userId)
       ORDER BY s.updated_at DESC`
    )
    .all({ userId }) as OwnedSongRow[];
}

/** Songs on one owner's page, newest first. Callers decide whether the viewer may see them. */
export function listSongsOf(db: Db, owner: SongOwner): OwnedSongRow[] {
  const column = 'userId' in owner ? 'owner_user_id' : 'owner_band_id';
  return db
    .prepare(`${SELECT_OWNED} WHERE s.${column} = ? ORDER BY s.updated_at DESC`)
    .all(ownerId(owner)) as OwnedSongRow[];
}

/** Resolves `/:owner/:slug`, where owner is a username or a band slug. */
export function getSongByPath(db: Db, owner: string, slug: string): OwnedSongRow | undefined {
  return db
    .prepare(`${SELECT_OWNED} WHERE COALESCE(u.username, b.slug) = ? COLLATE NOCASE AND s.slug = ?`)
    .get(owner, slug) as OwnedSongRow | undefined;
}

/**
 * Moves a song to another owner. Metadata only: the repo is keyed by song id, so it
 * stays where it is. The slug gets a suffix if the target already uses it.
 */
export function transferSong(db: Db, song: SongRow, owner: SongOwner): OwnedSongRow {
  const userId = 'userId' in owner ? owner.userId : null;
  const bandId = 'bandId' in owner ? owner.bandId : null;
  if (song.owner_user_id !== userId || song.owner_band_id !== bandId) {
    db.transaction(() => {
      db.prepare(
        'UPDATE songs SET owner_user_id = ?, owner_band_id = ?, slug = ? WHERE id = ?'
      ).run(userId, bandId, uniqueSlug(db, owner, song.slug), song.id);
    })();
  }
  return db.prepare(`${SELECT_OWNED} WHERE s.id = ?`).get(song.id) as OwnedSongRow;
}

/**
 * Updates the song index after a version lands. The index is a cache over the git
 * repositories: it makes listing fast, and it can be rebuilt from them at any time.
 */
export function recordVersion(
  db: Db,
  songId: string,
  result: CommitVersionResult,
  userId: string
): void {
  const metadata: SongMetadata = result.metadata;
  db.prepare(
    `UPDATE songs SET
       title         = CASE WHEN @title <> '' THEN @title ELSE title END,
       artist        = @artist,
       updated_at    = @updated_at,
       updated_by    = @updated_by,
       head_commit   = @head_commit,
       version_count = version_count + 1,
       track_count   = @track_count,
       bar_count     = @bar_count
     WHERE id = @id`
  ).run({
    id: songId,
    title: metadata.title,
    artist: metadata.artist,
    updated_at: new Date().toISOString(),
    updated_by: userId,
    head_commit: result.commit,
    track_count: metadata.tracks.length,
    bar_count: metadata.barCount
  });
}

export function recordConversion(db: Db, songId: string, commit: string): void {
  db.prepare('INSERT OR IGNORE INTO conversion_commits (song_id, commit_hash) VALUES (?, ?)').run(
    songId,
    commit
  );
}

export function conversionCommits(db: Db, songId: string): string[] {
  return (
    db.prepare('SELECT commit_hash FROM conversion_commits WHERE song_id = ?').all(songId) as {
      commit_hash: string;
    }[]
  ).map(row => row.commit_hash);
}
