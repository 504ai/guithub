import { randomUUID } from 'node:crypto';
import type { BandRole, BandRow, Db, SongRow } from './db.js';
import { assertNameFree } from './names.js';

export type Access = 'none' | 'read' | 'write' | 'manage';

const LEVEL: Record<Access, number> = { none: 0, read: 1, write: 2, manage: 3 };

export function atLeast(access: Access, needed: Access): boolean {
  return LEVEL[access] >= LEVEL[needed];
}

const ROLE_ACCESS: Record<BandRole, Access> = { manager: 'manage', member: 'write', fan: 'read' };

/**
 * The one place song permissions are decided. Site admins get nothing extra here on
 * purpose: they run accounts, not bands.
 */
export function songAccess(
  db: Db,
  user: { readonly id: string },
  song: Pick<SongRow, 'owner_user_id' | 'owner_band_id'>
): Access {
  if (song.owner_user_id !== null) return song.owner_user_id === user.id ? 'manage' : 'none';
  if (song.owner_band_id === null) return 'none';
  const role = bandRole(db, song.owner_band_id, user.id);
  return role ? ROLE_ACCESS[role] : 'none';
}

export function bandRole(db: Db, bandId: string, userId: string): BandRole | null {
  const row = db
    .prepare('SELECT role FROM band_members WHERE band_id = ? AND user_id = ?')
    .get(bandId, userId) as { role: BandRole } | undefined;
  return row?.role ?? null;
}

export function getBandBySlug(db: Db, slug: string): BandRow | undefined {
  return db.prepare('SELECT * FROM bands WHERE slug = ?').get(slug) as BandRow | undefined;
}

/** Creates a band with its creator as the first manager. */
export function createBand(
  db: Db,
  input: { slug: string; name: string; userId: string }
): BandRow {
  const now = new Date().toISOString();
  const row: BandRow = {
    id: randomUUID(),
    slug: input.slug,
    name: input.name,
    created_at: now,
    created_by: input.userId
  };
  db.transaction(() => {
    assertNameFree(db, row.slug);
    db.prepare(
      `INSERT INTO bands (id, slug, name, created_at, created_by)
       VALUES (@id, @slug, @name, @created_at, @created_by)`
    ).run(row);
    addBandMember(db, { bandId: row.id, userId: input.userId, role: 'manager', addedBy: input.userId });
  })();
  return row;
}

export function addBandMember(
  db: Db,
  input: { bandId: string; userId: string; role: BandRole; addedBy: string | null }
): void {
  db.prepare(
    'INSERT INTO band_members (band_id, user_id, role, added_at, added_by) VALUES (?, ?, ?, ?, ?)'
  ).run(input.bandId, input.userId, input.role, new Date().toISOString(), input.addedBy);
}

export class LastManagerError extends Error {
  constructor() {
    super('A band needs at least one manager. Make someone else a manager first.');
    this.name = 'LastManagerError';
  }
}

/**
 * Changes a member's role, or removes them when `role` is null. Returns false if they
 * were not a member. Refuses, and rolls back, anything that leaves the band with no
 * manager: one check after the write covers demoting, removing and leaving.
 */
export function changeBandMember(
  db: Db,
  input: { bandId: string; userId: string; role: BandRole | null }
): boolean {
  return db.transaction(() => {
    const changed =
      input.role === null
        ? db.prepare('DELETE FROM band_members WHERE band_id = ? AND user_id = ?').run(input.bandId, input.userId)
        : db
            .prepare('UPDATE band_members SET role = ? WHERE band_id = ? AND user_id = ?')
            .run(input.role, input.bandId, input.userId);
    if (changed.changes !== 1) return false;
    const managers = db
      .prepare("SELECT COUNT(*) AS n FROM band_members WHERE band_id = ? AND role = 'manager'")
      .get(input.bandId) as { n: number };
    if (managers.n === 0) throw new LastManagerError();
    // An ex-manager's pending links would otherwise still let new people in.
    if (input.role !== 'manager') {
      db.prepare('DELETE FROM invites WHERE band_id = ? AND created_by = ? AND used_at IS NULL').run(
        input.bandId,
        input.userId
      );
    }
    return true;
  })();
}

/** Bands where this user is the only manager, for the `disable-user` warning. */
export function soleManagerBands(db: Db, userId: string): BandRow[] {
  return db
    .prepare(
      `SELECT b.* FROM bands b JOIN band_members m ON m.band_id = b.id
       WHERE m.user_id = ? AND m.role = 'manager'
         AND (SELECT COUNT(*) FROM band_members o WHERE o.band_id = b.id AND o.role = 'manager') = 1
       ORDER BY b.slug`
    )
    .all(userId) as BandRow[];
}

export interface MyBand {
  readonly slug: string;
  readonly name: string;
  readonly role: BandRole;
}

export function listMyBands(db: Db, userId: string): MyBand[] {
  return db
    .prepare(
      `SELECT b.slug, b.name, m.role FROM band_members m JOIN bands b ON b.id = m.band_id
       WHERE m.user_id = ? ORDER BY b.slug`
    )
    .all(userId) as MyBand[];
}

/** Deliberately no email or admin flag: band lists are visible to fans. */
export interface BandMember {
  readonly username: string;
  readonly displayName: string;
  readonly role: BandRole;
}

export function listBandMembers(db: Db, bandId: string): BandMember[] {
  return db
    .prepare(
      `SELECT u.username, u.display_name AS displayName, m.role
       FROM band_members m JOIN users u ON u.id = m.user_id
       WHERE m.band_id = ? ORDER BY u.username`
    )
    .all(bandId) as BandMember[];
}
