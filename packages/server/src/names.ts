import type { Db } from './db.js';

/**
 * Usernames and band slugs share one namespace, because both sit at the root of a URL
 * (`/:owner/:song`). These are taken by the app's own routes, now or later.
 */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'api', 'songs', 'bands', 'new', 'account', 'members', 'invite', 'reset',
  'login', 'logout', 'settings', 'admin', 'assets', 'font', 'static', 'health'
]);

export const NAME_PATTERN = /^[a-zA-Z0-9_-]{2,32}$/;

export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name.toLowerCase());
}

export class NameError extends Error {
  constructor(
    readonly problem: 'reserved' | 'taken',
    message: string
  ) {
    super(message);
    this.name = 'NameError';
  }
}

/**
 * Throws unless `name` is free across users and bands (case-insensitively — both
 * columns are COLLATE NOCASE). Call inside the transaction that inserts the name:
 * better-sqlite3 is synchronous and single-process, so that makes it race-free.
 */
export function assertNameFree(db: Db, name: string): void {
  if (isReservedName(name)) throw new NameError('reserved', 'That name is reserved.');
  const taken =
    db.prepare('SELECT 1 FROM users WHERE username = ?').get(name) ??
    db.prepare('SELECT 1 FROM bands WHERE slug = ?').get(name);
  if (taken) throw new NameError('taken', 'That name is already taken.');
}
