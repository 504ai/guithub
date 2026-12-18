import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { addNote, addTrack, barFileContent, canonicalizeScore, exportAlphaTex, importAlphaTex, removeTrack } from '@guithub/core';
import { buildApp } from '../src/app.js';
import { openDatabase, type Db } from '../src/db.js';
import { createUser, findUserByUsername } from '../src/auth.js';
import { addBandMember, getBandBySlug } from '../src/bands.js';
import { commitTree, resolveRef, updateRef, writeBlob, writeTree } from '../src/git.js';
import { getSongByPath, repoDirFor } from '../src/library.js';
import { MAIN_REF, parseScore } from '../src/songs.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures');
const PASSWORD = 'correct horse battery staple';

let app: FastifyInstance;
let db: Db;
let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'guithub-editor-'));
  db = openDatabase(join(dataDir, 'guithub.db'));
  app = await buildApp({ db, dataDir });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
  await rm(dataDir, { recursive: true, force: true });
});

async function user(username: string, isAdmin = false): Promise<string> {
  await createUser(db, {
    username,
    displayName: username[0]!.toUpperCase() + username.slice(1),
    email: `${username}@band.test`,
    password: PASSWORD,
    isAdmin
  });
  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { username, password: PASSWORD }
  });
  expect(login.statusCode).toBe(200);
  return login.cookies[0]!.value;
}

function call(cookie: string, method: 'GET' | 'POST', url: string, payload?: object) {
  return app.inject({
    method,
    url,
    cookies: { guithub_session: cookie },
    ...(payload ? { payload } : {})
  });
}

async function createSong(cookie: string, title: string, owner?: string): Promise<string> {
  const response = await call(cookie, 'POST', '/api/songs', { title, owner });
  expect(response.statusCode).toBe(201);
  const song = response.json().song as { slug: string; owner: { name: string } };
  return `${song.owner.name}/${song.slug}`;
}

function joinBand(slug: string, username: string, role: 'manager' | 'member' | 'fan'): void {
  addBandMember(db, {
    bandId: getBandBySlug(db, slug)!.id,
    userId: findUserByUsername(db, username)!.id,
    role,
    addedBy: null
  });
}

async function upload(cookie: string, slug: string, fixture: string) {
  const boundary = '----guithubtest';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="message"\r\n\r\nupload\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fixture}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n`
    ),
    await readFile(join(FIXTURES, fixture)),
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);
  const response = await app.inject({
    method: 'POST',
    url: `/api/songs/${slug}/versions`,
    cookies: { guithub_session: cookie },
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload
  });
  return { statusCode: response.statusCode, body: response.json() as Record<string, unknown> };
}

/** alphaTex with the fret of track 0's first untied note changed, as the editor would send it. */
function bumpFirstFret(atex: string): string {
  const score = importAlphaTex(atex);
  const note = score.tracks[0]!.staves[0]!.bars
    .flatMap(bar => bar.voices[0]!.beats)
    .flatMap(beat => beat.notes)
    .find(n => !n.isTieOrigin && !n.isTieDestination)!;
  note.fret = note.fret === 5 ? 6 : 5;
  return exportAlphaTex(score);
}

function barsChanged(diff: { tracks: Array<Record<string, number>> }): number {
  return diff.tracks.reduce(
    (sum, t) => sum + (t.barsModified ?? 0) + (t.barsAdded ?? 0) + (t.barsRemoved ?? 0),
    0
  );
}

async function firstTrackBlame(cookie: string, slug: string, commit: string): Promise<string[]> {
  const version = await call(cookie, 'GET', `/api/songs/${slug}/versions/${commit}`);
  const path = version.json().canonical.tracks[0].path as string;
  const blame = await call(cookie, 'GET', `/api/songs/${slug}/blame/${commit}?path=${path}`);
  expect(blame.statusCode).toBe(200);
  return (blame.json().blame as Array<{ authorName: string }>).map(line => line.authorName);
}

/**
 * Commits a version the way GuitHub did before the editor: the upload plus canonical
 * text derived from it, and no song.atex. Every bar line gets `spelling` appended and
 * one trailing bar is added, standing in for the old canonical text spelling things
 * differently from alphaTex (drum ids, palm-mute lengths, trailing empty bars).
 */
/** A version written by older code: `spelling` marks its canonical lines; `format` stamps an older canonical format. */
async function commitLegacy(path: string, fixture: string, spelling: string, format?: number): Promise<string> {
  const [owner, slug] = path.split('/') as [string, string];
  const repoDir = repoDirFor(dataDir, getSongByPath(db, owner, slug)!.id);
  const bytes = await readFile(join(FIXTURES, fixture));
  const canonical = canonicalizeScore(parseScore(bytes, fixture));
  const blob = (text: string | Buffer) =>
    writeBlob(repoDir, typeof text === 'string' ? Buffer.from(text, 'utf8') : text);

  const trackEntries = [];
  for (const track of canonical.tracks) {
    const lines = [...track.lines.map(line => `${line}${spelling}`), 'v0: 1_'];
    trackEntries.push({
      mode: '100644' as const,
      type: 'blob' as const,
      hash: await blob(barFileContent(lines)),
      name: track.path.split('/')[1]!
    });
  }
  const root = await writeTree(repoDir, [
    {
      mode: '100644',
      type: 'blob',
      hash: await blob(format === undefined ? canonical.songJson : canonical.songJson.replace(/"tabvc": ?\d+/, `"tabvc": ${format}`)),
      name: 'song.json'
    },
    {
      mode: '100644',
      type: 'blob',
      hash: await blob(barFileContent(canonical.structure)),
      name: 'structure.tab'
    },
    { mode: '100644', type: 'blob', hash: await blob(bytes), name: fixture.endsWith('.atex') ? 'song.atex' : 'original.gp' },
    {
      mode: '100644',
      type: 'blob',
      hash: await blob(JSON.stringify({ originalFilename: fixture })),
      name: 'version.json'
    },
    { mode: '040000', type: 'tree', hash: await writeTree(repoDir, trackEntries), name: 'tracks' }
  ]);
  const parent = await resolveRef(repoDir, MAIN_REF);
  const commit = await commitTree(repoDir, root, parent ? [parent] : [], 'Legacy upload\n', {
    name: 'Old Timer',
    email: 'old@band.test'
  }, new Date('2025-01-01T00:00:00Z'));
  await updateRef(repoDir, MAIN_REF, commit, parent);
  return commit;
}

describe('editing in the browser', () => {
  it('saves an edit as a version that diffs and blames as exactly the edited bar', async () => {
    const alice = await user('alice', true);
    const bob = await user('bob');
    await call(alice, 'POST', '/api/bands', { slug: 'cranes', name: 'Cranes' });
    joinBand('cranes', 'bob', 'member');
    const slug = await createSong(alice, 'Peppy Crane', 'cranes');
    const v1 = await upload(alice, slug, 'song-b-complex.gp');
    expect(v1.body).toMatchObject({ editable: true, soundChanged: false });

    const opened = await call(bob, 'POST', `/api/songs/${slug}/editable`);
    expect(opened.statusCode).toBe(200);
    expect(opened.json().commit).toBe(v1.body.commit);

    const saved = await call(bob, 'POST', `/api/songs/${slug}/edits`, {
      baseCommit: opened.json().commit,
      atex: bumpFirstFret(opened.json().atex as string),
      message: 'Nudged the first note'
    });
    expect(saved.statusCode).toBe(201);
    const v2 = saved.json().commit as string;

    const diff = await call(alice, 'GET', `/api/songs/${slug}/diff?from=${v1.body.commit as string}&to=${v2}`);
    expect(barsChanged(diff.json().diff)).toBe(1);

    const authors = await firstTrackBlame(alice, slug, v2);
    expect(authors.filter(name => name === 'Bob')).toHaveLength(1);
    expect(authors.filter(name => name === 'Alice')).toHaveLength(authors.length - 1);

    // An edit has no upload: the viewer and the download both get the alphaTex.
    const score = await call(alice, 'GET', `/api/songs/${slug}/versions/${v2}/score`);
    expect(score.headers['content-type']).toContain('text/plain');
    const download = await call(alice, 'GET', `/api/songs/${slug}/versions/${v2}/file`);
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-disposition']).toContain('song.atex');
  });

  it('diffs and blames tracks removed and added in the editor by name', async () => {
    const alice = await user('alice', true);
    const bob = await user('bob');
    await call(alice, 'POST', '/api/bands', { slug: 'cranes', name: 'Cranes' });
    joinBand('cranes', 'bob', 'member');
    const slug = await createSong(alice, 'Shuffle', 'cranes');
    const v1 = (await upload(alice, slug, 'song-a.gp')).body.commit as string;
    const edit = async (base: string, op: (s: ReturnType<typeof importAlphaTex>) => void) => {
      const opened = (await call(bob, 'POST', `/api/songs/${slug}/editable`)).json();
      expect(opened.commit).toBe(base);
      const score = importAlphaTex(opened.atex as string);
      op(score);
      const saved = await call(bob, 'POST', `/api/songs/${slug}/edits`, { baseCommit: base, atex: exportAlphaTex(score) });
      expect(saved.statusCode).toBe(201);
      return saved.json().commit as string;
    };
    const statuses = async (from: string, to: string) =>
      ((await call(alice, 'GET', `/api/songs/${slug}/diff?from=${from}&to=${to}`)).json().diff.tracks as Array<{
        name: string;
        status: string;
      }>).map(t => `${t.name}:${t.status}`);

    // Removing the first track renumbers the bass's file; it must still pair, and keep Alice's blame.
    const v2 = await edit(v1, s => removeTrack(s, 0));
    expect(await statuses(v1, v2)).toEqual(expect.arrayContaining(['Guitar 1:removed', 'Bass:unchanged']));
    expect(new Set(await firstTrackBlame(alice, slug, v2))).toEqual(new Set(['Alice']));

    const v3 = await edit(v2, s => addTrack(s, { name: 'Lead', tuning: [64, 59, 55, 50, 45, 40], program: 27 }));
    expect(await statuses(v2, v3)).toEqual(expect.arrayContaining(['Bass:unchanged', 'Lead:added']));
  });

  it('refuses an edit that alphaTex reads back differently instead of storing the loss', async () => {
    const alice = await user('alice', true);
    const slug = await createSong(alice, 'Drums First');
    await upload(alice, slug, 'song-b-complex.gp');
    const opened = (await call(alice, 'POST', `/api/songs/${slug}/editable`)).json();
    const score = importAlphaTex(opened.atex as string);
    score.tracks.reverse();
    score.tracks.forEach((t, i) => (t.index = i));
    // With drums first, the mid-song `\tempo 140` before a quoted drum note reads back as a
    // labelled tempo (alphaTab 1.8) or doesn't parse (1.9): the server must refuse rather than store that.
    const lossy = await call(alice, 'POST', `/api/songs/${slug}/edits`, {
      baseCommit: opened.commit,
      atex: exportAlphaTex(score)
    });
    expect(lossy.statusCode).toBe(400);
    expect(lossy.json().error).toMatch(/reads this edit back differently|Could not read/);
    expect((await call(alice, 'GET', `/api/songs/${slug}`)).json().versions).toHaveLength(1);
  });

  it('refuses a save started from an older version, and keeps nothing', async () => {
    const alice = await user('alice', true);
    const slug = await createSong(alice, 'Race');
    await upload(alice, slug, 'song-a.gp');
    const opened = (await call(alice, 'POST', `/api/songs/${slug}/editable`)).json();
    await upload(alice, slug, 'song-a-note-changed.gp');

    const saved = await call(alice, 'POST', `/api/songs/${slug}/edits`, {
      baseCommit: opened.commit,
      atex: bumpFirstFret(opened.atex as string)
    });
    expect(saved.statusCode).toBe(409);
    expect((await call(alice, 'GET', `/api/songs/${slug}`)).json().versions).toHaveLength(2);
  });

  it('refuses bad alphaTex, outsiders and read-only members', async () => {
    const alice = await user('alice', true);
    const bob = await user('bob');
    const carol = await user('carol');
    await call(alice, 'POST', '/api/bands', { slug: 'cranes', name: 'Cranes' });
    joinBand('cranes', 'bob', 'fan');
    const slug = await createSong(alice, 'Guarded', 'cranes');
    const base = (await upload(alice, slug, 'song-a.gp')).body.commit as string;

    const garbage = await call(alice, 'POST', `/api/songs/${slug}/edits`, {
      baseCommit: base,
      atex: '\\track "x" ( %%%'
    });
    expect(garbage.statusCode).toBe(400);
    expect(
      (await call(alice, 'POST', `/api/songs/${slug}/edits`, { baseCommit: 'nope', atex: 'x' }))
        .statusCode
    ).toBe(400);
    expect((await call(bob, 'POST', `/api/songs/${slug}/editable`)).statusCode).toBe(403);
    expect(
      (await call(bob, 'POST', `/api/songs/${slug}/edits`, { baseCommit: base, atex: 'x' }))
        .statusCode
    ).toBe(403);
    expect((await call(carol, 'POST', `/api/songs/${slug}/editable`)).statusCode).toBe(404);
  });

  it('starts a song with no versions from a blank tab, once', async () => {
    const alice = await user('alice', true);
    const slug = await createSong(alice, 'From "Nothing"');
    const opened = await call(alice, 'POST', `/api/songs/${slug}/editable`);
    expect(opened.statusCode).toBe(200);
    expect(opened.json().atex).toContain('\\title "From \\"Nothing\\""');
    expect(opened.json().atex).toContain('\\tuning (E4 B3 G3 D3 A2 E2)');
    expect((await call(alice, 'POST', `/api/songs/${slug}/editable`)).json().commit).toBe(opened.json().commit);
    const versions = (await call(alice, 'GET', `/api/songs/${slug}`)).json().versions as Array<{ message: string }>;
    expect(versions.map(v => v.message)).toEqual(['Started from scratch']);
  });

  it('converts an old song once, and blame keeps crediting the people who wrote it', async () => {
    const alice = await user('alice', true);
    const slug = await createSong(alice, 'Heirloom');
    const legacy = await commitLegacy(slug, 'song-a.gp', ' old-spelling');
    expect(await firstTrackBlame(alice, slug, legacy)).not.toContain('Alice');

    const opened = await call(alice, 'POST', `/api/songs/${slug}/editable`);
    expect(opened.statusCode).toBe(200);
    const conversion = opened.json().commit as string;
    expect(conversion).not.toBe(legacy);

    // Opening again does not convert again.
    expect((await call(alice, 'POST', `/api/songs/${slug}/editable`)).json().commit).toBe(conversion);
    const versions = (await call(alice, 'GET', `/api/songs/${slug}`)).json().versions as Array<{
      conversion: boolean;
      authorName: string;
    }>;
    expect(versions.map(v => [v.authorName, v.conversion])).toEqual([
      ['GuitHub', true],
      ['Old Timer', false]
    ]);

    const saved = await call(alice, 'POST', `/api/songs/${slug}/edits`, {
      baseCommit: conversion,
      atex: bumpFirstFret(opened.json().atex as string)
    });
    expect(saved.statusCode).toBe(201);

    const authors = await firstTrackBlame(alice, slug, saved.json().commit as string);
    expect(authors).not.toContain('GuitHub');
    expect(authors.filter(name => name === 'Alice')).toHaveLength(1);
  });

  it('converts a song stored in an older canonical format once, so a drum edit changes one bar', async () => {
    const alice = await user('alice', true);
    const slug = await createSong(alice, 'Old Drums');
    await commitLegacy(slug, 'song-b-complex.atex', ' old-format', 1);
    const opened = (await call(alice, 'POST', `/api/songs/${slug}/editable`)).json();
    const score = importAlphaTex(opened.atex as string);
    addNote(score, { track: 1, staff: 0, bar: 0, voice: 0, beat: 0, string: 6 }, 42);
    const saved = await call(alice, 'POST', `/api/songs/${slug}/edits`, { baseCommit: opened.commit, atex: exportAlphaTex(score) });
    expect(saved.statusCode).toBe(201);

    const versions = (await call(alice, 'GET', `/api/songs/${slug}`)).json().versions as Array<{ commit: string; conversion: boolean }>;
    expect(versions.map(v => v.conversion)).toEqual([false, true, false]);
    const diff = await call(alice, 'GET', `/api/songs/${slug}/diff?from=${versions[1]!.commit}&to=${versions[0]!.commit}`);
    expect(barsChanged(diff.json().diff)).toBe(1);
  });

  it('converts an old song before an upload lands on it', async () => {
    const alice = await user('alice', true);
    const slug = await createSong(alice, 'Heirloom');
    await commitLegacy(slug, 'song-a.gp', ' old-spelling');
    expect((await upload(alice, slug, 'song-a-note-changed.gp')).statusCode).toBe(201);

    const versions = (await call(alice, 'GET', `/api/songs/${slug}`)).json().versions as Array<{
      commit: string;
      conversion: boolean;
    }>;
    expect(versions.map(v => v.conversion)).toEqual([false, true, false]);
    const diff = await call(
      alice,
      'GET',
      `/api/songs/${slug}/diff?from=${versions[1]!.commit}&to=${versions[0]!.commit}`
    );
    expect(barsChanged(diff.json().diff)).toBe(1);
  });
});
