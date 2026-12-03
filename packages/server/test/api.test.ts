import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp, isCommitish, isTrackPath, sanitiseFilename } from '../src/app.js';
import { openDatabase, type Db } from '../src/db.js';
import { createUser, disableUser, findUserByUsername } from '../src/auth.js';
import { createInvite } from '../src/invites.js';
import { createReset } from '../src/resets.js';
import { addBandMember, getBandBySlug, soleManagerBands } from '../src/bands.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures');

let app: FastifyInstance;
let db: Db;
let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'guithub-api-'));
  db = openDatabase(join(dataDir, 'guithub.db'));
  app = await buildApp({ db, dataDir });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
  await rm(dataDir, { recursive: true, force: true });
});

const ADMIN_PASSWORD = 'correct horse battery staple';

/**
 * Seeds the first admin the way the real deployment does — directly, via the CLI path
 * — because there is deliberately no unauthenticated HTTP route that creates one.
 */
async function signUpFirstUser(): Promise<string> {
  await createUser(db, {
    username: 'alice',
    displayName: 'Alice',
    email: 'alice@band.test',
    password: ADMIN_PASSWORD,
    isAdmin: true
  });
  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { username: 'alice', password: ADMIN_PASSWORD }
  });
  expect(login.statusCode).toBe(200);
  return login.cookies[0]!.value;
}

async function addMember(cookie: string, username: string): Promise<string> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/users',
    cookies: { guithub_session: cookie },
    payload: {
      username,
      displayName: username[0]!.toUpperCase() + username.slice(1),
      email: `${username}@band.test`,
      password: 'another good passphrase'
    }
  });
  expect(created.statusCode).toBe(201);

  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { username, password: 'another good passphrase' }
  });
  expect(login.statusCode).toBe(200);
  return login.cookies[0]!.value;
}

/** Creates a song and returns its `owner/slug` path. */
async function createSong(cookie: string, title: string, owner?: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/songs',
    cookies: { guithub_session: cookie },
    payload: { title, owner }
  });
  expect(response.statusCode).toBe(201);
  const song = response.json().song as { slug: string; owner: { name: string } };
  return `${song.owner.name}/${song.slug}`;
}

async function createBand(cookie: string, slug: string, name = slug): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/bands',
    cookies: { guithub_session: cookie },
    payload: { slug, name }
  });
  expect(response.statusCode).toBe(201);
}

/** Adds a role straight into the table, skipping the members API, to keep set-up short. */
function joinBand(slug: string, username: string, role: 'manager' | 'member' | 'fan'): void {
  addBandMember(db, {
    bandId: getBandBySlug(db, slug)!.id,
    userId: findUserByUsername(db, username)!.id,
    role,
    addedBy: null
  });
}

async function uploadVersion(
  cookie: string,
  slug: string,
  fixture: string,
  message: string
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const bytes = await readFile(join(FIXTURES, fixture));
  const boundary = '----guithubtest';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="message"\r\n\r\n${message}\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fixture}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n`
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);

  const response = await app.inject({
    method: 'POST',
    url: `/api/songs/${slug}/versions`,
    cookies: { guithub_session: cookie },
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload
  });
  return { statusCode: response.statusCode, body: response.json() };
}

describe('setup and authentication', () => {
  it('refuses to create an account over HTTP even with an empty database', async () => {
    // The regression that matters most for a public deployment: there must be no
    // unauthenticated path to an account, or the first stranger to find the host
    // becomes the admin of the instance.
    const response = await app.inject({
      method: 'POST',
      url: '/api/users',
      payload: {
        username: 'mallory',
        displayName: 'Mallory',
        email: 'm@example.test',
        password: 'let me in please'
      }
    });
    expect(response.statusCode).toBe(401);

    const me = await app.inject({ method: 'GET', url: '/api/me' });
    expect(me.json().user).toBeNull();
  });

  it('signs in the seeded admin', async () => {
    const cookie = await signUpFirstUser();
    const me = await app.inject({ method: 'GET', url: '/api/me', cookies: { guithub_session: cookie } });
    expect(me.json().user).toMatchObject({ username: 'alice', isAdmin: true });
  });

  it('refuses a second account created by a stranger', async () => {
    await signUpFirstUser();
    const response = await app.inject({
      method: 'POST',
      url: '/api/users',
      payload: {
        username: 'mallory',
        displayName: 'Mallory',
        email: 'm@example.test',
        password: 'let me in please'
      }
    });
    expect(response.statusCode).toBe(401);
  });

  it('rejects a wrong password and a wrong username alike', async () => {
    await signUpFirstUser();
    const wrongPassword = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'alice', password: 'nope' }
    });
    const noSuchUser = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'nobody', password: 'nope' }
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(noSuchUser.statusCode).toBe(401);
    expect(noSuchUser.json().error).toBe(wrongPassword.json().error);
  });

  it('locks every song endpoint behind a session', async () => {
    await signUpFirstUser();
    for (const url of ['/api/songs', '/api/songs/alice/anything', '/api/users', '/api/invites']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(401);
    }
  });

  it('ends the session on logout', async () => {
    const cookie = await signUpFirstUser();
    await app.inject({ method: 'POST', url: '/api/logout', cookies: { guithub_session: cookie } });
    const me = await app.inject({ method: 'GET', url: '/api/me', cookies: { guithub_session: cookie } });
    expect(me.json().user).toBeNull();
  });
});

describe('changing a password', () => {
  async function changePassword(
    cookie: string,
    currentPassword: string,
    newPassword: string
  ) {
    return app.inject({
      method: 'POST',
      url: '/api/me/password',
      cookies: { guithub_session: cookie },
      payload: { currentPassword, newPassword }
    });
  }

  it('replaces the password, and the old one stops working', async () => {
    const cookie = await signUpFirstUser();
    const changed = await changePassword(cookie, ADMIN_PASSWORD, 'a whole new passphrase');
    expect(changed.statusCode).toBe(200);

    const withOld = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'alice', password: ADMIN_PASSWORD }
    });
    expect(withOld.statusCode).toBe(401);

    const withNew = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'alice', password: 'a whole new passphrase' }
    });
    expect(withNew.statusCode).toBe(200);
  });

  it('refuses without the current password', async () => {
    const cookie = await signUpFirstUser();
    const response = await changePassword(cookie, 'not my password', 'a whole new passphrase');
    expect(response.statusCode).toBe(401);

    // The old password must still work: a failed attempt changes nothing.
    const login = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'alice', password: ADMIN_PASSWORD }
    });
    expect(login.statusCode).toBe(200);
  });

  it('refuses a new password that is too short, or the same as the old one', async () => {
    const cookie = await signUpFirstUser();
    expect((await changePassword(cookie, ADMIN_PASSWORD, 'short')).statusCode).toBe(400);
    expect((await changePassword(cookie, ADMIN_PASSWORD, ADMIN_PASSWORD)).statusCode).toBe(400);
  });

  it('refuses anyone who is not signed in', async () => {
    await signUpFirstUser();
    const response = await app.inject({
      method: 'POST',
      url: '/api/me/password',
      payload: { currentPassword: ADMIN_PASSWORD, newPassword: 'a whole new passphrase' }
    });
    expect(response.statusCode).toBe(401);
  });

  it('signs out the other sessions but keeps the one making the change', async () => {
    const first = await signUpFirstUser();
    const second = (
      await app.inject({
        method: 'POST',
        url: '/api/login',
        payload: { username: 'alice', password: ADMIN_PASSWORD }
      })
    ).cookies[0]!.value;

    // Both are live before the change.
    expect(
      (await app.inject({ method: 'GET', url: '/api/me', cookies: { guithub_session: second } }))
        .json().user
    ).toMatchObject({ username: 'alice' });

    await changePassword(first, ADMIN_PASSWORD, 'a whole new passphrase');

    const stale = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { guithub_session: second }
    });
    expect(stale.json().user).toBeNull();

    const current = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { guithub_session: first }
    });
    expect(current.json().user).toMatchObject({ username: 'alice' });
  });

  it('does not touch anybody else\'s sessions', async () => {
    const admin = await signUpFirstUser();
    const bob = await addMember(admin, 'bob');

    await changePassword(admin, ADMIN_PASSWORD, 'a whole new passphrase');

    const stillIn = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { guithub_session: bob }
    });
    expect(stillIn.json().user).toMatchObject({ username: 'bob' });
  });
});

describe('password resets', () => {
  async function issueReset(adminCookie: string, userId: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/resets',
      cookies: { guithub_session: adminCookie },
      payload: { userId }
    });
    return response;
  }

  function tokenFrom(url: string): string {
    return url.slice(url.lastIndexOf('/') + 1);
  }

  async function bobsId(adminCookie: string): Promise<string> {
    const users = await app.inject({
      method: 'GET',
      url: '/api/users',
      cookies: { guithub_session: adminCookie }
    });
    return (users.json().users as { id: string; username: string }[]).find(
      u => u.username === 'bob'
    )!.id;
  }

  it('lets someone who forgot their password choose a new one', async () => {
    const admin = await signUpFirstUser();
    await addMember(admin, 'bob');
    const issued = await issueReset(admin, await bobsId(admin));
    expect(issued.statusCode).toBe(201);

    const token = tokenFrom(issued.json().url as string);
    const redeemed = await app.inject({
      method: 'POST',
      url: '/api/resets/accept',
      payload: { token, password: 'a brand new passphrase' }
    });
    expect(redeemed.statusCode).toBe(200);
    expect(redeemed.json().user).toMatchObject({ username: 'bob' });

    // Redeeming signs you in, so you are not left at a login screen.
    const cookie = redeemed.cookies[0]!.value;
    const me = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { guithub_session: cookie }
    });
    expect(me.json().user).toMatchObject({ username: 'bob' });

    const login = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'bob', password: 'a brand new passphrase' }
    });
    expect(login.statusCode).toBe(200);
  });

  it('never grants admin through a reset', async () => {
    const admin = await signUpFirstUser();
    await addMember(admin, 'bob');
    const issued = await issueReset(admin, await bobsId(admin));
    const redeemed = await app.inject({
      method: 'POST',
      url: '/api/resets/accept',
      payload: { token: tokenFrom(issued.json().url as string), password: 'a brand new passphrase' }
    });
    expect(redeemed.json().user.isAdmin).toBe(false);
  });

  it('signs out every session the account had open', async () => {
    const admin = await signUpFirstUser();
    const bobCookie = await addMember(admin, 'bob');
    expect(
      (await app.inject({ method: 'GET', url: '/api/me', cookies: { guithub_session: bobCookie } }))
        .json().user
    ).toMatchObject({ username: 'bob' });

    const issued = await issueReset(admin, await bobsId(admin));
    await app.inject({
      method: 'POST',
      url: '/api/resets/accept',
      payload: { token: tokenFrom(issued.json().url as string), password: 'a brand new passphrase' }
    });

    const stale = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { guithub_session: bobCookie }
    });
    expect(stale.json().user).toBeNull();
  });

  it('accepts a link exactly once', async () => {
    const admin = await signUpFirstUser();
    await addMember(admin, 'bob');
    const issued = await issueReset(admin, await bobsId(admin));
    const token = tokenFrom(issued.json().url as string);

    const first = await app.inject({
      method: 'POST',
      url: '/api/resets/accept',
      payload: { token, password: 'a brand new passphrase' }
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: 'POST',
      url: '/api/resets/accept',
      payload: { token, password: 'someone elses idea' }
    });
    expect(second.statusCode).toBe(400);
    expect(second.json().problem).toBe('used');
  });

  it('issuing a new link invalidates the previous one', async () => {
    const admin = await signUpFirstUser();
    await addMember(admin, 'bob');
    const id = await bobsId(admin);
    const first = tokenFrom((await issueReset(admin, id)).json().url as string);
    const second = tokenFrom((await issueReset(admin, id)).json().url as string);

    const stale = await app.inject({
      method: 'POST',
      url: '/api/resets/accept',
      payload: { token: first, password: 'a brand new passphrase' }
    });
    expect(stale.statusCode).toBe(400);

    const fresh = await app.inject({
      method: 'POST',
      url: '/api/resets/accept',
      payload: { token: second, password: 'a brand new passphrase' }
    });
    expect(fresh.statusCode).toBe(200);
  });

  it('refuses an expired link', async () => {
    const admin = await signUpFirstUser();
    await addMember(admin, 'bob');
    const id = await bobsId(admin);
    const { token } = createReset(db, {
      userId: id,
      createdBy: id,
      now: new Date(Date.now() - 48 * 60 * 60 * 1000)
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/resets/accept',
      payload: { token, password: 'a brand new passphrase' }
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().problem).toBe('expired');
  });

  it('refuses an unknown token, and a password that is too short', async () => {
    const admin = await signUpFirstUser();
    await addMember(admin, 'bob');
    const issued = await issueReset(admin, await bobsId(admin));

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/resets/accept',
          payload: { token: 'not-a-real-token', password: 'a brand new passphrase' }
        })
      ).statusCode
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/resets/accept',
          payload: { token: tokenFrom(issued.json().url as string), password: 'short' }
        })
      ).statusCode
    ).toBe(400);
  });

  it('only lets an admin issue, list or revoke a reset', async () => {
    const admin = await signUpFirstUser();
    const bobCookie = await addMember(admin, 'bob');
    const id = await bobsId(admin);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/resets',
          cookies: { guithub_session: bobCookie },
          payload: { userId: id }
        })
      ).statusCode
    ).toBe(403);

    expect(
      (await app.inject({ method: 'GET', url: '/api/resets', cookies: { guithub_session: bobCookie } }))
        .statusCode
    ).toBe(403);

    expect((await app.inject({ method: 'POST', url: '/api/resets', payload: { userId: id } })).statusCode).toBe(401);
  });

  it('keeps a used reset on the record, and can revoke an unused one', async () => {
    const admin = await signUpFirstUser();
    await addMember(admin, 'bob');
    const id = await bobsId(admin);
    const issued = await issueReset(admin, id);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/resets',
      cookies: { guithub_session: admin }
    });
    expect(listed.json().resets).toHaveLength(1);
    expect(listed.json().resets[0]).toMatchObject({ username: 'bob', issuedBy: 'Alice', used: false });

    await app.inject({
      method: 'POST',
      url: '/api/resets/accept',
      payload: { token: tokenFrom(issued.json().url as string), password: 'a brand new passphrase' }
    });

    // The audit trail survives use — that is what makes an admin-issued reset
    // accountable rather than invisible.
    const after = await app.inject({
      method: 'GET',
      url: '/api/resets',
      cookies: { guithub_session: admin }
    });
    expect(after.json().resets[0]).toMatchObject({ used: true });

    // A used one cannot be revoked away.
    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/resets/${after.json().resets[0].id}`,
      cookies: { guithub_session: admin }
    });
    expect(revoked.statusCode).toBe(404);
  });

  it('stores only the hash of a token', async () => {
    const admin = await signUpFirstUser();
    await addMember(admin, 'bob');
    const issued = await issueReset(admin, await bobsId(admin));
    const token = tokenFrom(issued.json().url as string);
    const rows = db.prepare('SELECT token_hash FROM password_resets').all() as {
      token_hash: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).not.toBe(token);
    expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('invites', () => {
  async function issueInvite(cookie: string, label = 'bass player'): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/invites',
      cookies: { guithub_session: cookie },
      payload: { label }
    });
    expect(response.statusCode).toBe(201);
    const url = response.json().url as string;
    return url.slice(url.lastIndexOf('/') + 1);
  }

  const accept = (token: string, username = 'dave') =>
    app.inject({
      method: 'POST',
      url: '/api/invites/accept',
      payload: {
        token,
        username,
        displayName: 'Dave Okafor',
        email: `${username}@band.test`,
        password: 'a perfectly fine passphrase'
      }
    });

  it('lets an invited person choose their own account and signs them in', async () => {
    const alice = await signUpFirstUser();
    const token = await issueInvite(alice);

    const check = await app.inject({ method: 'GET', url: `/api/invites/${token}` });
    expect(check.json()).toMatchObject({ ok: true, label: 'bass player' });

    const response = await accept(token);
    expect(response.statusCode).toBe(201);
    expect(response.json().user).toMatchObject({ username: 'dave', isAdmin: false });

    const cookie = response.cookies[0]!.value;
    const me = await app.inject({ method: 'GET', url: '/api/me', cookies: { guithub_session: cookie } });
    expect(me.json().user).toMatchObject({ username: 'dave' });
  });

  it('never grants admin through an invite', async () => {
    const alice = await signUpFirstUser();
    const token = await issueInvite(alice);
    // Even when the caller asks for it.
    const response = await app.inject({
      method: 'POST',
      url: '/api/invites/accept',
      payload: {
        token,
        username: 'dave',
        displayName: 'Dave',
        email: 'd@band.test',
        password: 'a perfectly fine passphrase',
        isAdmin: true
      }
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().user.isAdmin).toBe(false);
  });

  it('accepts an invite exactly once', async () => {
    const alice = await signUpFirstUser();
    const token = await issueInvite(alice);

    expect((await accept(token, 'dave')).statusCode).toBe(201);
    const second = await accept(token, 'mallory');
    expect(second.statusCode).toBe(400);
    expect(second.json().problem).toBe('used');
  });

  it('refuses an unknown token', async () => {
    await signUpFirstUser();
    const response = await accept('not-a-real-token-at-all');
    expect(response.statusCode).toBe(400);
    expect(response.json().problem).toBe('unknown');
  });

  it('refuses an expired invite', async () => {
    const alice = await signUpFirstUser();
    const me = await app.inject({ method: 'GET', url: '/api/me', cookies: { guithub_session: alice } });
    const adminId = me.json().user.id as string;
    // Issued far enough in the past that it has lapsed.
    const { token } = createInvite(db, {
      createdBy: adminId,
      ttlDays: 7,
      now: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    });

    const response = await accept(token);
    expect(response.statusCode).toBe(400);
    expect(response.json().problem).toBe('expired');
  });

  it('stores only the hash of a token', async () => {
    const alice = await signUpFirstUser();
    const token = await issueInvite(alice);
    const rows = db.prepare('SELECT token_hash FROM invites').all() as { token_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).not.toBe(token);
    expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('only lets an admin issue or list invites', async () => {
    const alice = await signUpFirstUser();
    const token = await issueInvite(alice);
    const dave = (await accept(token)).cookies[0]!.value;

    for (const [method, url] of [
      ['POST', '/api/invites'],
      ['GET', '/api/invites']
    ] as const) {
      const response = await app.inject({ method, url, cookies: { guithub_session: dave }, payload: {} });
      expect(response.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it('revokes a pending invite', async () => {
    const alice = await signUpFirstUser();
    const token = await issueInvite(alice);
    const listed = await app.inject({
      method: 'GET',
      url: '/api/invites',
      cookies: { guithub_session: alice }
    });
    const id = listed.json().invites[0].id as string;

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/invites/${id}`,
      cookies: { guithub_session: alice }
    });
    expect(revoked.statusCode).toBe(200);
    expect((await accept(token)).statusCode).toBe(400);
  });
});

describe('song lifecycle over HTTP', () => {
  it('carries a song from upload through diff, blame and download', async () => {
    const alice = await signUpFirstUser();
    const bob = await addMember(alice, 'bob');
    await createBand(alice, 'cranes');
    joinBand('cranes', 'bob', 'member');
    const slug = await createSong(alice, 'Peppy Crane', 'cranes');

    const v1 = await uploadVersion(alice, slug, 'song-a.gp', 'First pass at the riff');
    expect(v1.statusCode).toBe(201);
    const v2 = await uploadVersion(bob, slug, 'song-a-note-changed.gp', 'Moved the 7 to a 9');
    expect(v2.statusCode).toBe(201);

    // History, newest first, with the right names on it.
    const detail = await app.inject({
      method: 'GET',
      url: `/api/songs/${slug}`,
      cookies: { guithub_session: alice }
    });
    const versions = detail.json().versions as Array<Record<string, string>>;
    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({ authorName: 'Bob', message: 'Moved the 7 to a 9' });
    expect(detail.json().song).toMatchObject({ title: 'Peppy Crane', versionCount: 2, trackCount: 2 });

    // The diff describes exactly one note.
    const diff = await app.inject({
      method: 'GET',
      url: `/api/songs/${slug}/diff?from=${v1.body.commit as string}&to=${v2.body.commit as string}`,
      cookies: { guithub_session: alice }
    });
    const tracks = diff.json().diff.tracks as Array<Record<string, unknown>>;
    const guitar = tracks.find(track => track.name === 'Guitar 1')!;
    expect(guitar).toMatchObject({ barsModified: 1, barsAdded: 0, barsRemoved: 0 });

    // Blame credits Bob for the bar he changed and Alice for the rest.
    const blame = await app.inject({
      method: 'GET',
      url: `/api/songs/${slug}/blame/${v2.body.commit as string}?path=tracks/01-guitar-1.tab`,
      cookies: { guithub_session: alice }
    });
    const lines = blame.json().blame as Array<Record<string, unknown>>;
    expect(lines.map(line => line.authorName)).toEqual(['Alice', 'Bob', 'Alice', 'Alice']);

    // The download is byte-identical to what was uploaded.
    const download = await app.inject({
      method: 'GET',
      url: `/api/songs/${slug}/versions/${v1.body.commit as string}/file`,
      cookies: { guithub_session: alice }
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-disposition']).toContain('song-a.gp');
    expect(Buffer.from(download.rawPayload).equals(await readFile(join(FIXTURES, 'song-a.gp')))).toBe(true);
  });

  it('explains why a bad file was rejected and stores nothing', async () => {
    const cookie = await signUpFirstUser();
    const slug = await createSong(cookie, 'Broken');
    const boundary = '----guithubtest';
    const payload = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="notes.txt"\r\n\r\n` +
        `just some notes\r\n--${boundary}--\r\n`
    );
    const response = await app.inject({
      method: 'POST',
      url: `/api/songs/${slug}/versions`,
      cookies: { guithub_session: cookie },
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(/Unsupported file type/);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/songs/${slug}`,
      cookies: { guithub_session: cookie }
    });
    expect(detail.json().versions).toEqual([]);
  });

  it('says plainly when a file is over the size limit', async () => {
    await app.close();
    app = await buildApp({ db, dataDir, maxUploadBytes: 1024 * 1024 });
    await app.ready();
    const cookie = await signUpFirstUser();
    const slug = await createSong(cookie, 'Huge');
    const boundary = '----guithubtest';
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="huge.gp"\r\n` +
          `Content-Type: application/octet-stream\r\n\r\n`
      ),
      Buffer.alloc(2 * 1024 * 1024, 1),
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);
    const response = await app.inject({
      method: 'POST',
      url: `/api/songs/${slug}/versions`,
      cookies: { guithub_session: cookie },
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload
    });
    expect(response.statusCode).toBe(413);
    expect(response.json().error).toBe('That file is larger than 1 MB.');
  });

  it('gives songs with the same title distinct addresses', async () => {
    const cookie = await signUpFirstUser();
    expect(await createSong(cookie, 'Untitled')).toBe('alice/untitled');
    expect(await createSong(cookie, 'Untitled')).toBe('alice/untitled-2');
  });

  it('keeps slugs per owner, so the same title in two places gets no suffix', async () => {
    const cookie = await signUpFirstUser();
    await createBand(cookie, 'first-band');
    await createBand(cookie, 'second-band');
    expect(await createSong(cookie, 'Untitled')).toBe('alice/untitled');
    expect(await createSong(cookie, 'Untitled', 'first-band')).toBe('first-band/untitled');
    expect(await createSong(cookie, 'Untitled', 'second-band')).toBe('second-band/untitled');
  });
});

describe('song access', () => {
  type Who = 'owner' | 'other' | 'manager' | 'member' | 'fan' | 'outsider' | 'admin';

  /**
   * alice is a site admin in no band. bob owns a personal song and manages "wolves";
   * carol is a member, dave a fan, erin in no band at all.
   */
  async function setUp() {
    const alice = await signUpFirstUser();
    const cookies: Record<Who, string> = {
      admin: alice,
      owner: await addMember(alice, 'bob'),
      member: await addMember(alice, 'carol'),
      fan: await addMember(alice, 'dave'),
      other: await addMember(alice, 'erin'),
      manager: '',
      outsider: ''
    };
    cookies.manager = cookies.owner;
    cookies.outsider = cookies.other;

    await createBand(cookies.owner, 'wolves', 'The Wolves');
    joinBand('wolves', 'carol', 'member');
    joinBand('wolves', 'dave', 'fan');

    const personal = await createSong(cookies.owner, 'Solo');
    const band = await createSong(cookies.owner, 'Howl', 'wolves');
    const commits: Record<string, string> = {};
    for (const path of [personal, band]) {
      const v = await uploadVersion(cookies.owner, path, 'song-a.gp', 'first');
      expect(v.statusCode).toBe(201);
      commits[path] = v.body.commit as string;
    }
    return { cookies, personal, band, commits };
  }

  function routes(path: string, commit: string) {
    return [
      { name: 'detail', url: `/api/songs/${path}` },
      { name: 'version', url: `/api/songs/${path}/versions/${commit}` },
      { name: 'file', url: `/api/songs/${path}/versions/${commit}/file` },
      { name: 'diff', url: `/api/songs/${path}/diff?from=${commit}&to=${commit}` },
      { name: 'blame', url: `/api/songs/${path}/blame/${commit}?path=tracks/01-guitar-1.tab` }
    ];
  }

  // Expected [read status, upload status] for each viewer.
  const personalMatrix: [Who, number, number][] = [
    ['owner', 200, 201],
    ['other', 404, 404],
    // Sharing a band with the owner grants nothing on their personal songs.
    ['member', 404, 404],
    ['fan', 404, 404],
    ['admin', 404, 404]
  ];
  const bandMatrix: [Who, number, number][] = [
    ['manager', 200, 201],
    ['member', 200, 201],
    ['fan', 200, 403],
    ['outsider', 404, 404],
    ['admin', 404, 404]
  ];

  it('allows exactly the roles in the plan on every song route', async () => {
    const { cookies, personal, band, commits } = await setUp();
    const cases: [string, [Who, number, number][]][] = [
      [personal, personalMatrix],
      [band, bandMatrix]
    ];
    for (const [path, matrix] of cases) {
      for (const [who, readStatus, uploadStatus] of matrix) {
        for (const route of routes(path, commits[path]!)) {
          const response = await app.inject({
            method: 'GET',
            url: route.url,
            cookies: { guithub_session: cookies[who] }
          });
          expect(response.statusCode, `${who} GET ${route.name} ${path}`).toBe(readStatus);
        }
        const upload = await uploadVersion(cookies[who], path, 'song-a-note-changed.gp', who);
        expect(upload.statusCode, `${who} upload ${path}`).toBe(uploadStatus);
      }
    }
  });

  it('answers no access exactly like a song that does not exist', async () => {
    const { cookies, personal } = await setUp();
    const hidden = await app.inject({
      method: 'GET',
      url: `/api/songs/${personal}`,
      cookies: { guithub_session: cookies.other }
    });
    const missing = await app.inject({
      method: 'GET',
      url: '/api/songs/nobody/nothing',
      cookies: { guithub_session: cookies.other }
    });
    expect(hidden.statusCode).toBe(404);
    expect(hidden.json()).toEqual(missing.json());
  });

  it('lists only the songs each person can read', async () => {
    const { cookies } = await setUp();
    const list = async (who: Who) =>
      (
        (
          await app.inject({ method: 'GET', url: '/api/songs', cookies: { guithub_session: cookies[who] } })
        ).json().songs as { slug: string; owner: { kind: string; name: string } }[]
      )
        .map(song => `${song.owner.kind}:${song.owner.name}/${song.slug}`)
        .sort();

    expect(await list('owner')).toEqual(['band:wolves/howl', 'user:bob/solo']);
    expect(await list('member')).toEqual(['band:wolves/howl']);
    expect(await list('fan')).toEqual(['band:wolves/howl']);
    expect(await list('outsider')).toEqual([]);
    expect(await list('admin')).toEqual([]);
  });

  it('lets members but not fans or outsiders add songs to a band', async () => {
    const { cookies } = await setUp();
    expect(await createSong(cookies.member, 'Pack', 'wolves')).toBe('wolves/pack');
    const post = (who: Who, owner: string) =>
      app.inject({
        method: 'POST',
        url: '/api/songs',
        cookies: { guithub_session: cookies[who] },
        payload: { title: 'Nope', owner }
      });
    expect((await post('fan', 'wolves')).statusCode).toBe(403);
    expect((await post('outsider', 'wolves')).statusCode).toBe(404);
    // A band that does not exist answers the same as one you are not in.
    expect((await post('outsider', 'no-such-band')).json()).toEqual(
      (await post('outsider', 'wolves')).json()
    );
    // Nor can you put a song in another user's account.
    expect((await post('outsider', 'bob')).statusCode).toBe(404);
  });

  it('shows a band to its members only', async () => {
    const { cookies } = await setUp();
    for (const who of ['manager', 'member', 'fan'] as const) {
      const response = await app.inject({
        method: 'GET',
        url: '/api/bands/wolves',
        cookies: { guithub_session: cookies[who] }
      });
      expect(response.statusCode, who).toBe(200);
      expect(response.json().members).toEqual([
        { username: 'bob', displayName: 'Bob', role: 'manager' },
        { username: 'carol', displayName: 'Carol', role: 'member' },
        { username: 'dave', displayName: 'Dave', role: 'fan' }
      ]);
    }
    for (const who of ['outsider', 'admin'] as const) {
      for (const url of ['/api/bands/wolves', '/api/owners/wolves']) {
        const response = await app.inject({ method: 'GET', url, cookies: { guithub_session: cookies[who] } });
        expect(response.statusCode, `${who} ${url}`).toBe(404);
      }
    }

    const mine = await app.inject({ method: 'GET', url: '/api/bands', cookies: { guithub_session: cookies.fan } });
    expect(mine.json().bands).toEqual([{ slug: 'wolves', name: 'The Wolves', role: 'fan' }]);
  });

  it('shows a user page with only the songs the viewer can read', async () => {
    const { cookies } = await setUp();
    const view = async (who: Who) =>
      (await app.inject({ method: 'GET', url: '/api/owners/bob', cookies: { guithub_session: cookies[who] } })).json();
    expect((await view('owner')).songs.map((song: { slug: string }) => song.slug)).toEqual(['solo']);
    const other = await view('other');
    expect(other.owner).toEqual({ kind: 'user', name: 'bob', displayName: 'Bob' });
    expect(other.songs).toEqual([]);
  });
});

describe('names', () => {
  const newUser = (cookie: string, username: string) =>
    app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { guithub_session: cookie },
      payload: { username, displayName: 'Someone', email: 'x@band.test', password: 'another good passphrase' }
    });
  const newBand = (cookie: string, slug: string) =>
    app.inject({
      method: 'POST',
      url: '/api/bands',
      cookies: { guithub_session: cookie },
      payload: { slug, name: 'A band' }
    });

  it('shares one case-insensitive namespace between users and bands', async () => {
    const alice = await signUpFirstUser();
    expect((await newBand(alice, 'Alice')).statusCode).toBe(409);
    expect((await newBand(alice, 'wolves')).statusCode).toBe(201);
    expect((await newBand(alice, 'WOLVES')).statusCode).toBe(409);
    expect((await newUser(alice, 'Wolves')).statusCode).toBe(409);
  });

  it('refuses reserved names for users and bands, whatever the case', async () => {
    const alice = await signUpFirstUser();
    for (const name of ['api', 'Songs', 'bands', 'NEW', 'members', 'admin']) {
      expect((await newBand(alice, name)).statusCode, `band ${name}`).toBe(400);
      expect((await newUser(alice, name)).statusCode, `user ${name}`).toBe(400);
    }
    // The direct path the CLI uses is guarded too.
    await expect(
      createUser(db, { username: 'Settings', displayName: 'S', email: 's@band.test', password: 'long enough pass' })
    ).rejects.toThrow(/reserved/);
  });

  it('refuses an invite that would take a band name', async () => {
    const alice = await signUpFirstUser();
    await newBand(alice, 'wolves');
    const issued = await app.inject({
      method: 'POST',
      url: '/api/invites',
      cookies: { guithub_session: alice },
      payload: {}
    });
    const url = issued.json().url as string;
    const response = await app.inject({
      method: 'POST',
      url: '/api/invites/accept',
      payload: {
        token: url.slice(url.lastIndexOf('/') + 1),
        username: 'Wolves',
        displayName: 'W',
        email: 'w@band.test',
        password: 'a perfectly fine passphrase'
      }
    });
    expect(response.statusCode).toBe(409);
    // The invite was not consumed by the failed attempt.
    expect((await app.inject({ method: 'GET', url: `/api/invites/${url.slice(url.lastIndexOf('/') + 1)}` })).statusCode).toBe(200);
  });
});

describe('account list', () => {
  it('is admin only', async () => {
    const alice = await signUpFirstUser();
    const bob = await addMember(alice, 'bob');
    expect((await app.inject({ method: 'GET', url: '/api/users', cookies: { guithub_session: bob } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/users', cookies: { guithub_session: alice } })).statusCode).toBe(200);
  });
});

describe('input validation', () => {
  it('only accepts commit-shaped version ids', () => {
    expect(isCommitish('a'.repeat(40))).toBe(true);
    expect(isCommitish('abc1234')).toBe(true);
    expect(isCommitish('--upload-pack=evil')).toBe(false);
    expect(isCommitish('HEAD')).toBe(false);
    expect(isCommitish('../../etc/passwd')).toBe(false);
  });

  it('only accepts generated track paths', () => {
    expect(isTrackPath('tracks/01-guitar-1.tab')).toBe(true);
    expect(isTrackPath('structure.tab')).toBe(true);
    expect(isTrackPath('tracks/../../../etc/passwd')).toBe(false);
    expect(isTrackPath('original.gp')).toBe(false);
  });

  it('strips path separators out of download filenames', () => {
    expect(sanitiseFilename('../../etc/passwd')).toBe('.._.._etc_passwd');
    expect(sanitiseFilename('')).toBe('tab.gp');
  });

  it('rejects a version id that is not a commit', async () => {
    const cookie = await signUpFirstUser();
    const slug = await createSong(cookie, 'Guard');
    const response = await app.inject({
      method: 'GET',
      url: `/api/songs/${slug}/versions/HEAD`,
      cookies: { guithub_session: cookie }
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('disabling a member', () => {
  it('signs them out everywhere and stops them signing back in', async () => {
    const admin = await signUpFirstUser();
    const bob = await addMember(admin, 'bob');

    disableUser(db, findUserByUsername(db, 'bob')!.id);

    const me = await app.inject({ method: 'GET', url: '/api/me', cookies: { guithub_session: bob } });
    expect(me.json().user).toBeNull();
    const login = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'bob', password: 'another good passphrase' }
    });
    expect(login.statusCode).toBe(401);
  });
});

describe('sessions at rest', () => {
  it('stores only the hash of the cookie, so a database copy cannot sign anyone in', async () => {
    const cookie = await signUpFirstUser();
    const rows = db.prepare('SELECT id FROM sessions').all() as { id: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).not.toBe(cookie);

    const stolen = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { guithub_session: rows[0]!.id }
    });
    expect(stolen.json().user).toBeNull();
  });
});

describe('display names', () => {
  it('refuses a name git cannot use as an author, which would break every upload', async () => {
    const admin = await signUpFirstUser();
    const response = await app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { guithub_session: admin },
      payload: {
        username: 'dot',
        displayName: '<>',
        email: 'dot@band.test',
        password: 'another good passphrase'
      }
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(/letter or number/);
  });
});

describe('rate limiting', () => {
  it('stops password guessing after ten failed sign-ins', async () => {
    await signUpFirstUser();
    const statuses: number[] = [];
    // signUpFirstUser used one attempt from this address already.
    for (let i = 0; i < 10; i++) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/login',
        payload: { username: 'alice', password: 'a wrong guess' }
      });
      statuses.push(response.statusCode);
    }
    expect(statuses.slice(0, 9).every(status => status === 401)).toBe(true);
    expect(statuses[9]).toBe(429);
  });
});

describe('band management', () => {
  type Who = 'admin' | 'bob' | 'carol' | 'dave' | 'erin' | 'frank';

  /** bob manages "wolves", carol is a member, dave a fan; erin and frank are in no band. */
  async function setUp() {
    const alice = await signUpFirstUser();
    const c: Record<Who, string> = {
      admin: alice,
      bob: await addMember(alice, 'bob'),
      carol: await addMember(alice, 'carol'),
      dave: await addMember(alice, 'dave'),
      erin: await addMember(alice, 'erin'),
      frank: await addMember(alice, 'frank')
    };
    await createBand(c.bob, 'wolves', 'The Wolves');
    joinBand('wolves', 'carol', 'member');
    joinBand('wolves', 'dave', 'fan');
    return c;
  }

  const call = (
    cookie: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object
  ) => app.inject({ method, url, cookies: { guithub_session: cookie }, ...(payload ? { payload } : {}) });

  const roleOf = async (cookie: string, username: string) => {
    const band = await call(cookie, 'GET', '/api/bands/wolves');
    const members = band.json().members as { username: string; role: string }[];
    return members.find(member => member.username === username)?.role;
  };

  it('lets a manager add, re-role and remove members, and anyone leave', async () => {
    const c = await setUp();
    const members = '/api/bands/wolves/members';

    expect((await call(c.bob, 'POST', members, { username: 'frank', role: 'fan' })).statusCode).toBe(201);
    expect((await call(c.bob, 'POST', members, { username: 'frank', role: 'fan' })).statusCode).toBe(409);
    expect((await call(c.bob, 'POST', members, { username: 'nobody', role: 'fan' })).statusCode).toBe(404);
    expect(await roleOf(c.bob, 'frank')).toBe('fan');

    expect((await call(c.bob, 'PATCH', `${members}/frank`, { role: 'member' })).statusCode).toBe(200);
    expect(await roleOf(c.bob, 'frank')).toBe('member');

    expect((await call(c.bob, 'DELETE', `${members}/frank`)).statusCode).toBe(200);
    expect((await call(c.bob, 'DELETE', `${members}/frank`)).statusCode).toBe(404);
    expect(await roleOf(c.bob, 'frank')).toBeUndefined();

    // Leaving: a member removes themself.
    expect((await call(c.carol, 'DELETE', `${members}/carol`)).statusCode).toBe(200);
    expect((await call(c.carol, 'GET', '/api/bands/wolves')).statusCode).toBe(404);
  });

  it('keeps manager actions to managers: 403 for members and fans, 404 for outsiders', async () => {
    const c = await setUp();
    const members = '/api/bands/wolves/members';
    const actions = [
      ['POST', members, { username: 'frank', role: 'fan' }],
      ['PATCH', `${members}/dave`, { role: 'member' }],
      ['DELETE', `${members}/bob`, undefined],
      ['PATCH', '/api/bands/wolves', { name: 'Hijacked' }],
      ['GET', '/api/bands/wolves/invites', undefined],
      ['POST', '/api/invites', { band: 'wolves', role: 'fan' }]
    ] as const;
    const viewers = [
      ['carol', 403],
      ['dave', 403],
      ['erin', 404]
    ] as const;
    for (const [who, status] of viewers) {
      for (const [method, url, payload] of actions) {
        const response = await call(c[who], method, url, payload);
        expect(response.statusCode, `${who} ${method} ${url}`).toBe(status);
      }
    }
    expect(await roleOf(c.bob, 'dave')).toBe('fan');
  });

  it('lets a manager rename the band without changing its address', async () => {
    const c = await setUp();
    const renamed = await call(c.bob, 'PATCH', '/api/bands/wolves', { name: 'Wolf Pack' });
    expect(renamed.statusCode).toBe(200);
    const band = await call(c.carol, 'GET', '/api/bands/wolves');
    expect(band.json().band).toMatchObject({ slug: 'wolves', name: 'Wolf Pack' });
  });

  it('lets a manager look up accounts to add, by username or display name', async () => {
    const c = await setUp();
    const person = (username: string, displayName: string) =>
      createUser(db, {
        username,
        displayName,
        email: `${username}@private.test`,
        password: 'another good passphrase',
        isAdmin: false
      });
    await person('morgan', 'Morgan Smith');
    await person('smithy', 'Smithy');
    const lookup = async (q: string, who: string = c.bob) => {
      const response = await call(who, 'GET', `/api/bands/wolves/candidates?q=${encodeURIComponent(q)}`);
      expect(response.statusCode, q).toBe(200);
      return response.json().users as { username: string; displayName: string }[];
    };

    expect(await lookup('mor')).toEqual([{ username: 'morgan', displayName: 'Morgan Smith' }]);
    expect(await lookup('MOR')).toEqual([{ username: 'morgan', displayName: 'Morgan Smith' }]);
    // Username matches come before display-name matches.
    expect((await lookup('smith')).map(user => user.username)).toEqual(['smithy', 'morgan']);
    // Never by email, and never too short to narrow anything down.
    expect(await lookup('private')).toEqual([]);
    expect(await lookup('m')).toEqual([]);
    // LIKE wildcards are taken literally.
    expect(await lookup('%a')).toEqual([]);
    expect(await lookup('m_rgan')).toEqual([]);
    // Current members can't be added again, and nor can disabled accounts.
    expect(await lookup('ca')).toEqual([]);
    expect((await lookup('fr')).map(user => user.username)).toEqual(['frank']);
    disableUser(db, findUserByUsername(db, 'frank')!.id);
    expect(await lookup('fr')).toEqual([]);

    for (let i = 0; i < 10; i++) await person(`zed${i}`, `Zed ${i}`);
    expect(await lookup('zed')).toHaveLength(8);

    // Only a band's managers can look anyone up.
    const url = '/api/bands/wolves/candidates?q=mor';
    expect((await call(c.carol, 'GET', url)).statusCode).toBe(403);
    expect((await call(c.dave, 'GET', url)).statusCode).toBe(403);
    expect((await call(c.erin, 'GET', url)).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
  });

  it('never leaves a band without a manager', async () => {
    const c = await setUp();
    const members = '/api/bands/wolves/members';
    const bobId = findUserByUsername(db, 'bob')!.id;
    expect(soleManagerBands(db, bobId).map(band => band.slug)).toEqual(['wolves']);

    // bob is the sole manager: demoting himself, or removing himself (leaving), is refused.
    expect((await call(c.bob, 'PATCH', `${members}/bob`, { role: 'member' })).statusCode).toBe(409);
    expect((await call(c.bob, 'DELETE', `${members}/bob`)).statusCode).toBe(409);
    expect(await roleOf(c.bob, 'bob')).toBe('manager');

    // With a second manager, all of it works.
    expect((await call(c.bob, 'PATCH', `${members}/carol`, { role: 'manager' })).statusCode).toBe(200);
    expect(soleManagerBands(db, bobId)).toEqual([]);
    expect((await call(c.bob, 'PATCH', `${members}/bob`, { role: 'member' })).statusCode).toBe(200);
    expect((await call(c.carol, 'DELETE', `${members}/bob`)).statusCode).toBe(200);

    // Now carol is the only manager, and the same rules hold for her.
    expect((await call(c.carol, 'PATCH', `${members}/carol`, { role: 'fan' })).statusCode).toBe(409);
    expect((await call(c.carol, 'DELETE', `${members}/carol`)).statusCode).toBe(409);
    expect((await call(c.carol, 'POST', members, { username: 'bob', role: 'manager' })).statusCode).toBe(201);
    expect((await call(c.carol, 'DELETE', `${members}/carol`)).statusCode).toBe(200);
  });

  it('carries a band and role through an invite into the new account', async () => {
    const c = await setUp();
    expect((await call(c.bob, 'POST', '/api/invites', { band: 'wolves' })).statusCode).toBe(400);
    expect((await call(c.bob, 'POST', '/api/invites', {})).statusCode).toBe(403);

    const issued = await call(c.bob, 'POST', '/api/invites', { band: 'wolves', role: 'member' });
    expect(issued.statusCode).toBe(201);
    const url = issued.json().url as string;
    const token = url.slice(url.lastIndexOf('/') + 1);

    const check = await app.inject({ method: 'GET', url: `/api/invites/${token}` });
    expect(check.json()).toMatchObject({ band: { slug: 'wolves', name: 'The Wolves' }, role: 'member' });

    const accepted = await app.inject({
      method: 'POST',
      url: '/api/invites/accept',
      payload: {
        token,
        username: 'gina',
        displayName: 'Gina',
        email: 'g@band.test',
        password: 'a perfectly fine passphrase'
      }
    });
    expect(accepted.statusCode).toBe(201);
    const band = await call(accepted.cookies[0]!.value, 'GET', '/api/bands/wolves');
    expect(band.json().band.role).toBe('member');

    // Only the band's managers: not a site admin outside it, not a member, not another band's manager.
    const invite = (cookie: string) => call(cookie, 'POST', '/api/invites', { band: 'wolves', role: 'manager' });
    expect((await invite(c.admin)).statusCode).toBe(404);
    expect((await invite(c.carol)).statusCode).toBe(403);
    await createBand(c.erin, 'hawks');
    expect((await invite(c.erin)).statusCode).toBe(404);
  });

  it("cancels a manager's pending invites when they stop being a manager", async () => {
    const c = await setUp();
    expect((await call(c.bob, 'PATCH', '/api/bands/wolves/members/carol', { role: 'manager' })).statusCode).toBe(200);
    const url = (await call(c.carol, 'POST', '/api/invites', { band: 'wolves', role: 'manager' })).json().url as string;
    const token = url.slice(url.lastIndexOf('/') + 1);
    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).statusCode).toBe(200);

    expect((await call(c.bob, 'PATCH', '/api/bands/wolves/members/carol', { role: 'member' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).statusCode).not.toBe(200);
  });

  it("shows a manager only their own band's invites", async () => {
    const c = await setUp();
    await createBand(c.erin, 'hawks');
    const issue = async (cookie: string, payload: object) =>
      (await call(cookie, 'POST', '/api/invites', payload)).json().invite.id as string;
    const hawks = await issue(c.erin, { band: 'hawks', role: 'fan' });
    const plain = await issue(c.admin, { label: 'plain' });
    const ours = await issue(c.bob, { band: 'wolves', role: 'fan' });

    const listed = await call(c.bob, 'GET', '/api/bands/wolves/invites');
    expect((listed.json().invites as { id: string }[]).map(invite => invite.id)).toEqual([ours]);
    expect((await call(c.bob, 'GET', '/api/bands/hawks/invites')).statusCode).toBe(404);
    expect((await call(c.bob, 'GET', '/api/invites')).statusCode).toBe(403);
    expect((await call(c.bob, 'DELETE', `/api/bands/wolves/invites/${hawks}`)).statusCode).toBe(404);
    expect((await call(c.bob, 'DELETE', `/api/bands/wolves/invites/${plain}`)).statusCode).toBe(404);
    expect((await call(c.bob, 'DELETE', `/api/invites/${plain}`)).statusCode).toBe(403);
    expect((await call(c.bob, 'DELETE', `/api/bands/wolves/invites/${ours}`)).statusCode).toBe(200);

    // The admin still sees everything that is left.
    const all = await call(c.admin, 'GET', '/api/invites');
    const ids = (all.json().invites as { id: string }[]).map(invite => invite.id);
    expect(ids.sort()).toEqual([hawks, plain].sort());
  });

  it('tells the song page what the viewer may do', async () => {
    const c = await setUp();
    const band = await createSong(c.bob, 'Howl', 'wolves');
    const personal = await createSong(c.bob, 'Solo');
    const accessOf = async (who: Who, path: string) =>
      (await call(c[who], 'GET', `/api/songs/${path}`)).json().access;
    expect(await accessOf('bob', band)).toBe('manage');
    expect(await accessOf('carol', band)).toBe('write');
    expect(await accessOf('dave', band)).toBe('read');
    expect(await accessOf('bob', personal)).toBe('manage');
  });

  it('transfers a song only for its manager, to somewhere they can write', async () => {
    const c = await setUp();
    const band = await createSong(c.bob, 'Howl', 'wolves');
    const personal = await createSong(c.bob, 'Solo');
    await createBand(c.carol, 'cubs');
    joinBand('cubs', 'bob', 'fan');
    const transfer = (who: Who, path: string, to: string) =>
      call(c[who], 'POST', `/api/songs/${path}/transfer`, { to });

    expect((await transfer('dave', band, 'dave')).statusCode).toBe(403);
    expect((await transfer('carol', band, 'carol')).statusCode).toBe(403);
    expect((await transfer('erin', band, 'erin')).statusCode).toBe(404);
    expect((await transfer('carol', personal, 'carol')).statusCode).toBe(404);
    // The target needs write access too: a band where bob is a fan refuses, a stranger's is not there.
    expect((await transfer('bob', personal, 'cubs')).statusCode).toBe(403);
    expect((await transfer('bob', personal, 'erin')).statusCode).toBe(404);

    const moved = await transfer('bob', personal, 'wolves');
    expect(moved.statusCode).toBe(200);
    expect(moved.json().song).toMatchObject({ slug: 'solo', owner: { kind: 'band', name: 'wolves' } });
    expect((await call(c.carol, 'GET', '/api/songs/wolves/solo')).statusCode).toBe(200);
  });

  it('re-slugs on a clash and keeps the history when moving', async () => {
    const c = await setUp();
    const band = await createSong(c.bob, 'Howl', 'wolves');
    await createSong(c.bob, 'Howl');
    const v1 = await uploadVersion(c.bob, band, 'song-a.gp', 'first');
    const v2 = await uploadVersion(c.bob, band, 'song-a-note-changed.gp', 'second');
    expect(v2.statusCode).toBe(201);

    const moved = await call(c.bob, 'POST', `/api/songs/${band}/transfer`, { to: 'bob' });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().song).toMatchObject({
      slug: 'howl-2',
      owner: { kind: 'user', name: 'bob' },
      versionCount: 2
    });

    expect((await call(c.bob, 'GET', `/api/songs/${band}`)).statusCode).toBe(404);
    const detail = await call(c.bob, 'GET', '/api/songs/bob/howl-2');
    const messages = (detail.json().versions as { message: string }[]).map(version => version.message);
    expect(messages).toEqual(['second', 'first']);
    const from = v1.body.commit as string;
    const to = v2.body.commit as string;
    const diff = await call(c.bob, 'GET', `/api/songs/bob/howl-2/diff?from=${from}&to=${to}`);
    expect(diff.json().diff.hasChanges).toBe(true);
    // The band's members lose it with the move.
    expect((await call(c.carol, 'GET', '/api/songs/bob/howl-2')).statusCode).toBe(404);
  });
});
