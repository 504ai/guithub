import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import { CANONICAL_FORMAT_VERSION, diffSongs, type CanonicalSong } from '@guithub/core';
import type { BandRole, Db, OwnedSongRow } from './db.js';
import {
  SESSION_COOKIE,
  SESSION_DAYS,
  authenticate,
  createSession,
  createUser,
  deleteSession,
  findSessionUser,
  findUserById,
  findUserByUsername,
  listUsers,
  searchUsers,
  toPublicUser,
  updatePassword,
  verifyPassword,
  type PublicUser
} from './auth.js';
import {
  createSong,
  getSongByPath,
  listReadableSongs,
  listSongsOf,
  conversionCommits,
  recordConversion,
  recordVersion,
  repoDirFor,
  transferSong,
  type SongOwner
} from './library.js';
import {
  LastManagerError,
  addBandMember,
  atLeast,
  bandRole,
  changeBandMember,
  createBand,
  getBandBySlug,
  listBandMembers,
  listMyBands,
  songAccess,
  type Access
} from './bands.js';
import { NAME_PATTERN, NameError, isReservedName } from './names.js';
import {
  INVITE_TTL_DAYS,
  InviteError,
  acceptInvite,
  createInvite,
  findUsableInvite,
  inviteBand,
  listInvites,
  revokeInvite
} from './invites.js';
import {
  RESET_TTL_HOURS,
  ResetError,
  acceptReset,
  createReset,
  findUsableReset,
  listResets,
  resetTarget,
  revokeReset
} from './resets.js';
import { blameTrack, listVersions, readTextAt } from './history.js';
import { resolveRef } from './git.js';
import {
  ACCEPTED_EXTENSIONS,
  ATEX_PATH,
  CONVERSION_AUTHOR,
  SONG_JSON,
  MAIN_REF,
  UploadError,
  blankAlphaTex,
  commitVersion,
  readAlphaTexAt,
  readCanonicalAt,
  readOriginalAt,
  readProvenanceAt
} from './songs.js';

export interface AppOptions {
  readonly db: Db;
  readonly dataDir: string;
  readonly maxUploadBytes?: number;
  /** Set false when serving over plain HTTP on a trusted LAN. */
  readonly secureCookies?: boolean;
  /** Enable when running behind a reverse proxy such as Caddy. */
  readonly trustProxy?: boolean;
  /** Absolute origin used to build invite links, e.g. https://tabs.example.com */
  readonly publicUrl?: string;
  readonly logger?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: PublicUser;
  }
}

const DEFAULT_MAX_UPLOAD = 25 * 1024 * 1024;

const roleSchema = z.enum(['manager', 'member', 'fan']);

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { db, dataDir } = options;
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD;

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 1024 * 1024,
    // Caddy terminates TLS in front of this. Without trusting it, every request
    // appears to come from the proxy and rate limiting would key on a single IP.
    trustProxy: options.trustProxy ?? false
  });

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(multipart, {
    limits: { fileSize: maxUploadBytes, files: 1, fields: 10 }
  });

  // -------------------------------------------------------------------------
  // Authentication
  // -------------------------------------------------------------------------

  app.decorateRequest('user', undefined);

  app.addHook('preHandler', async request => {
    const sessionId = request.cookies[SESSION_COOKIE];
    if (!sessionId) return;
    const user = findSessionUser(db, sessionId);
    if (user) request.user = toPublicUser(user);
  });

  function requireUser(request: FastifyRequest, reply: FastifyReply): PublicUser | null {
    if (!request.user) {
      void reply.code(401).send({ error: 'Sign in to continue.' });
      return null;
    }
    return request.user;
  }

  function setSessionCookie(reply: FastifyReply, sessionId: string): void {
    void reply.setCookie(SESSION_COOKIE, sessionId, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: options.secureCookies ?? false,
      maxAge: SESSION_DAYS * 24 * 60 * 60
    });
  }

  const credentialsSchema = z.object({
    username: z.string().min(1).max(64),
    password: z.string().min(1).max(512)
  });

  /** Slow enough to make guessing pointless, loose enough to survive a typo. */
  const strictLimit = {
    rateLimit: { max: 10, timeWindow: '5 minutes' }
  } as const;

  app.post('/api/login', { config: strictLimit }, async (request, reply) => {
    const parsed = credentialsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Enter a username and password.' });

    const user = await authenticate(db, parsed.data.username, parsed.data.password);
    if (!user) return reply.code(401).send({ error: 'Incorrect username or password.' });

    const session = createSession(db, user.id);
    setSessionCookie(reply, session.id);
    return { user: toPublicUser(user) };
  });

  app.post('/api/logout', async (request, reply) => {
    const sessionId = request.cookies[SESSION_COOKIE];
    if (sessionId) deleteSession(db, sessionId);
    void reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async request => ({ user: request.user ?? null }));

  const passwordChangeSchema = z.object({
    currentPassword: z.string().min(1).max(512),
    newPassword: z.string().min(8).max(512)
  });

  /**
   * Changes your own password. There is deliberately no route for an admin to set
   * somebody else's: blame attributes bars to a person, and that only means something
   * if nobody else can become them. An admin who needs to remove access disables the
   * account with the `disable-user` CLI rather than taking it over.
   */
  app.post('/api/me/password', { config: strictLimit }, async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;

    const parsed = passwordChangeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'A new password needs at least 8 characters.' });
    }
    const { currentPassword, newPassword } = parsed.data;

    // The session already proves who this is, so re-asking for the current password
    // is not about identity — it is what stops someone at an unattended browser from
    // locking the owner out of their own account.
    const row = findUserById(db, user.id);
    if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
      return reply.code(401).send({ error: 'That is not your current password.' });
    }
    if (currentPassword === newPassword) {
      return reply.code(400).send({ error: 'The new password must be different from the old one.' });
    }

    await updatePassword(db, user.id, newPassword, request.cookies[SESSION_COOKIE]);
    return { ok: true };
  });

  const newUserSchema = z.object({
    username: z
      .string()
      .regex(NAME_PATTERN, 'Use 2-32 letters, numbers, dashes or underscores.')
      .refine(name => !isReservedName(name), 'That name is reserved.'),
    // The display name becomes the git author name, and git refuses a name made only
    // of punctuation such as "." or "<>" — every upload by that person would fail.
    displayName: z
      .string()
      .min(1)
      .max(64)
      .regex(/[\p{L}\p{N}]/u, 'Your name needs at least one letter or number.'),
    email: z.string().email().max(200),
    password: z.string().min(8).max(512)
  });

  /**
   * Adds a member directly. Admin only, with no unauthenticated path — not even when
   * the user table is empty. An endpoint that hands admin to its first caller is a
   * land grab on a public URL; the first administrator is created with the
   * `create-admin` CLI, which requires access to the server itself.
   */
  app.post('/api/users', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    if (!user.isAdmin) return reply.code(403).send({ error: 'Only an admin can add members.' });

    const parsed = newUserSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid details.' });
    }

    try {
      const created = await createUser(db, { ...parsed.data, isAdmin: false });
      return reply.code(201).send({ user: created });
    } catch (error) {
      if (error instanceof NameError) return sendNameError(reply, error);
      if (String(error).includes('UNIQUE')) {
        return reply.code(409).send({ error: 'That username is already taken.' });
      }
      throw error;
    }
  });

  /** Admin only: the full account list would otherwise leak across bands. */
  app.get('/api/users', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    if (!user.isAdmin) return reply.code(403).send({ error: 'Only an admin can list accounts.' });
    return { users: listUsers(db) };
  });

  // -------------------------------------------------------------------------
  // Password resets
  // -------------------------------------------------------------------------

  /** The page an invite or reset link opens, on the public origin when one is set. */
  function linkUrl(request: FastifyRequest, kind: 'invite' | 'reset', token: string): string {
    if (options.publicUrl) return `${options.publicUrl.replace(/\/$/, '')}/${kind}/${token}`;
    const host = request.headers.host ?? 'localhost';
    return `${request.protocol}://${host}/${kind}/${token}`;
  }

  /**
   * Issues a single-use reset link for someone who has forgotten their password. The
   * token is returned here and nowhere else.
   *
   * An admin issues the link but never chooses the password — the person at the other
   * end does. That is the whole point: an admin who could set your password could
   * commit as you, and blame is only meaningful while nobody can.
   */
  app.post('/api/resets', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    if (!user.isAdmin) {
      return reply.code(403).send({ error: 'Only an admin can issue a reset link.' });
    }

    const parsed = z.object({ userId: z.string().min(1).max(64) }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Which account?' });

    const target = findUserById(db, parsed.data.userId);
    if (!target) return reply.code(404).send({ error: 'No such account.' });

    const { token } = createReset(db, { userId: target.id, createdBy: user.id });
    return reply.code(201).send({
      url: linkUrl(request, 'reset', token),
      expiresInHours: RESET_TTL_HOURS,
      user: toPublicUser(target)
    });
  });

  app.get('/api/resets', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    if (!user.isAdmin) {
      return reply.code(403).send({ error: 'Only an admin can see reset links.' });
    }
    return { resets: listResets(db) };
  });

  app.delete('/api/resets/:id', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    if (!user.isAdmin) {
      return reply.code(403).send({ error: 'Only an admin can revoke a reset link.' });
    }
    const { id } = request.params as { id: string };
    if (!revokeReset(db, id)) return reply.code(404).send({ error: 'No such pending reset.' });
    return { ok: true };
  });

  /** Checks a link without consuming it, so the page can say whose account it is. */
  app.get('/api/resets/:token', { config: strictLimit }, async (request, reply) => {
    const { token } = request.params as { token: string };
    try {
      const reset = findUsableReset(db, token);
      const target = resetTarget(db, reset);
      return { ok: true, username: target.username, displayName: target.display_name };
    } catch (error) {
      if (error instanceof ResetError) {
        return reply.code(404).send({ error: error.message, problem: error.problem });
      }
      throw error;
    }
  });

  /** Redeems a reset link. The person chooses their own password, and is signed in. */
  app.post('/api/resets/accept', { config: strictLimit }, async (request, reply) => {
    const parsed = z
      .object({ token: z.string().min(1).max(200), password: z.string().min(8).max(512) })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'A new password needs at least 8 characters.' });
    }

    try {
      const user = await acceptReset(db, parsed.data);
      const session = createSession(db, user.id);
      setSessionCookie(reply, session.id);
      return { user };
    } catch (error) {
      if (error instanceof ResetError) {
        return reply.code(400).send({ error: error.message, problem: error.problem });
      }
      throw error;
    }
  });

  // -------------------------------------------------------------------------
  // Invites
  // -------------------------------------------------------------------------

  /**
   * Issues a single-use invite link. The token is returned here and nowhere else.
   * An admin can issue a plain invite or one into any band; a band manager can issue
   * one into their own band only.
   */
  app.post('/api/invites', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;

    const parsed = z
      .object({
        label: z.string().max(100).optional(),
        band: z.string().min(1).max(64).optional(),
        role: roleSchema.optional()
      })
      .safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid invite.' });
    const { band: bandSlug, role } = parsed.data;

    let band: { id: string; slug: string; role: BandRole } | undefined;
    if (bandSlug !== undefined) {
      if (!role) return reply.code(400).send({ error: 'Pick a role for the band invite.' });
      // Admins too: an admin invite into a band they don't manage would bypass "admins can't read bands".
      const found = bandAs(user, bandSlug, 'manager', reply)?.band;
      if (!found) {
        if (!reply.sent) void reply.code(404).send({ error: 'No such band.' });
        return;
      }
      band = { id: found.id, slug: found.slug, role };
    } else if (!user.isAdmin) {
      return reply.code(403).send({ error: 'Only an admin can invite people.' });
    }

    const { token, invite } = createInvite(db, {
      createdBy: user.id,
      label: parsed.data.label ?? '',
      band
    });
    return reply.code(201).send({
      invite,
      url: linkUrl(request, 'invite', token),
      expiresInDays: INVITE_TTL_DAYS
    });
  });

  app.get('/api/invites', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    if (!user.isAdmin) return reply.code(403).send({ error: 'Only an admin can see invites.' });
    return { invites: listInvites(db) };
  });

  app.delete('/api/invites/:id', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    if (!user.isAdmin) return reply.code(403).send({ error: 'Only an admin can revoke invites.' });
    const { id } = request.params as { id: string };
    if (!revokeInvite(db, id)) {
      return reply.code(404).send({ error: 'No such pending invite.' });
    }
    return { ok: true };
  });

  /** Checks a link without consuming it, so the sign-up page can explain itself. */
  app.get('/api/invites/:token', { config: strictLimit }, async (request, reply) => {
    const { token } = request.params as { token: string };
    try {
      const invite = findUsableInvite(db, token);
      return { ok: true, label: invite.label, band: inviteBand(db, invite), role: invite.role };
    } catch (error) {
      if (error instanceof InviteError) {
        return reply.code(404).send({ error: error.message, problem: error.problem });
      }
      throw error;
    }
  });

  /** Redeems an invite. The invitee chooses their own username and password. */
  app.post('/api/invites/accept', { config: strictLimit }, async (request, reply) => {
    const parsed = newUserSchema
      .extend({ token: z.string().min(10).max(200) })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid details.' });
    }

    try {
      const user = await acceptInvite(db, parsed.data);
      const session = createSession(db, user.id);
      setSessionCookie(reply, session.id);
      return reply.code(201).send({ user });
    } catch (error) {
      if (error instanceof InviteError) {
        return reply.code(400).send({ error: error.message, problem: error.problem });
      }
      if (error instanceof NameError) return sendNameError(reply, error);
      if (String(error).includes('UNIQUE')) {
        return reply.code(409).send({ error: 'That username is already taken.' });
      }
      throw error;
    }
  });

  // -------------------------------------------------------------------------
  // Songs
  // -------------------------------------------------------------------------

  /**
   * Resolves `/:owner/:slug` and checks the viewer's access. No access answers exactly
   * like a song that does not exist, so a private song's existence never leaks.
   */
  function songOr404(
    user: PublicUser,
    request: FastifyRequest,
    needed: Access,
    reply: FastifyReply
  ): OwnedSongRow | null {
    const { owner, slug } = request.params as { owner: string; slug: string };
    const song = getSongByPath(db, owner, slug);
    const access = song ? songAccess(db, user, song) : 'none';
    if (!song || access === 'none') {
      void reply.code(404).send({ error: 'No such song.' });
      return null;
    }
    if (!atLeast(access, needed)) {
      void reply.code(403).send({ error: 'You can view this song but not change it.' });
      return null;
    }
    return song;
  }

  /** Where this user may put songs: themself, or a band where they are more than a fan. */
  function ownerFor(user: PublicUser, name: string, reply: FastifyReply): SongOwner | null {
    if (name.toLowerCase() === user.username.toLowerCase()) return { userId: user.id };
    const band = getBandBySlug(db, name);
    const role = band ? bandRole(db, band.id, user.id) : null;
    // A band you are not in answers like one that does not exist.
    if (!band || !role) {
      void reply.code(404).send({ error: 'No such band.' });
      return null;
    }
    if (role === 'fan') {
      void reply.code(403).send({ error: 'Fans cannot add songs.' });
      return null;
    }
    return { bandId: band.id };
  }

  /**
   * A song stored before the editor has canonical text derived from its upload; edits
   * derive it from alphaTex, which spells some things differently. A song stored under an
   * older canonical format (e.g. drums as list positions, not drum numbers) differs too.
   * Converting once, as a system commit that blame skips, keeps the next upload's or edit's
   * diff to real changes.
   */
  async function convertIfNeeded(song: OwnedSongRow, userId: string): Promise<void> {
    const repoDir = repoDirFor(dataDir, song.id);
    const tip = await resolveRef(repoDir, MAIN_REF);
    if (!tip) return;
    const atex = await readAlphaTexAt(repoDir, tip);
    let original: { bytes: Buffer; filename: string } | null;
    if (atex === null) original = await readOriginalAt(repoDir, tip);
    else if (JSON.parse((await readTextAt(repoDir, tip, SONG_JSON)) ?? '{}').tabvc < CANONICAL_FORMAT_VERSION) {
      original = { bytes: Buffer.from(atex, 'utf8'), filename: ATEX_PATH };
    } else return;
    if (!original) return;
    try {
      const result = await commitVersion({
        repoDir,
        bytes: original.bytes,
        filename: original.filename,
        message: 'Converted for editing',
        author: CONVERSION_AUTHOR,
        source: 'conversion',
        expectedParent: tip
      });
      // shortcut: recorded as a version by whoever triggered it (updated_by); revisit if the UI shows "last edited by".
      recordVersion(db, song.id, result, userId);
      recordConversion(db, song.id, result.commit);
    } catch (error) {
      // Not convertible (the song stays read-only in the editor), or someone else
      // committed first: either way the caller carries on with the current tip.
      if (!(error instanceof UploadError)) throw error;
    }
  }

  /** Makes a song's first version a blank tab, so it can be written in the editor. Returns the tip. */
  async function startFromScratch(song: OwnedSongRow, user: PublicUser): Promise<string> {
    const repoDir = repoDirFor(dataDir, song.id);
    try {
      const result = await commitVersion({
        repoDir,
        bytes: Buffer.from(blankAlphaTex(song.title, song.artist), 'utf8'),
        filename: 'song.atex',
        message: 'Started from scratch',
        author: { name: user.displayName, email: user.email },
        source: 'edit',
        expectedParent: null
      });
      recordVersion(db, song.id, result, user.id);
      return result.commit;
    } catch (error) {
      // Someone else's first version (an upload, or a double click) landed first: edit that.
      if (!(error instanceof UploadError)) throw error;
      const tip = await resolveRef(repoDir, MAIN_REF);
      if (!tip) throw error;
      return tip;
    }
  }

  app.get('/api/songs', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    return { songs: listReadableSongs(db, user.id).map(toPublicSong) };
  });

  app.post('/api/songs', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const parsed = z
      .object({
        title: z.string().min(1).max(200),
        artist: z.string().max(200).optional(),
        owner: z.string().min(1).max(64).optional()
      })
      .safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'A song needs a title.' });

    const owner = ownerFor(user, parsed.data.owner ?? user.username, reply);
    if (!owner) return;

    const song = await createSong(db, {
      title: parsed.data.title,
      artist: parsed.data.artist ?? '',
      userId: user.id,
      owner,
      dataDir
    });
    return reply.code(201).send({ song: toPublicSong(song) });
  });

  app.get('/api/songs/:owner/:slug', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const song = songOr404(user, request, 'read', reply);
    if (!song) return;
    const versions = await listVersions(repoDirFor(dataDir, song.id));
    const conversions = new Set(conversionCommits(db, song.id));
    return {
      song: toPublicSong(song),
      versions: versions.map(version => ({ ...version, conversion: conversions.has(version.commit) })),
      access: songAccess(db, user, song)
    };
  });

  /** Moves a song to me or to one of my bands. The git repo does not move. */
  app.post('/api/songs/:owner/:slug/transfer', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const song = songOr404(user, request, 'manage', reply);
    if (!song) return;
    const parsed = z.object({ to: z.string().min(1).max(64) }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Where should it go?' });
    const owner = ownerFor(user, parsed.data.to, reply);
    if (!owner) return;
    return { song: toPublicSong(transferSong(db, song, owner)) };
  });

  /** Uploads a new version of a song. */
  app.post('/api/songs/:owner/:slug/versions', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const song = songOr404(user, request, 'write', reply);
    if (!song) return;

    const file = await request.file();
    if (!file) return reply.code(400).send({ error: 'Attach a tab file.' });

    let bytes: Buffer;
    try {
      bytes = await file.toBuffer();
    } catch (error) {
      if (error instanceof app.multipartErrors.RequestFileTooLargeError) {
        return reply.code(413).send({
          error: `That file is larger than ${Math.floor(maxUploadBytes / (1024 * 1024))} MB.`
        });
      }
      throw error;
    }

    const messageField = file.fields['message'];
    const message =
      messageField && 'value' in messageField ? String(messageField.value).slice(0, 500) : '';

    try {
      await convertIfNeeded(song, user.id);
      const result = await commitVersion({
        repoDir: repoDirFor(dataDir, song.id),
        bytes,
        filename: file.filename,
        message,
        author: { name: user.displayName, email: user.email }
      });
      recordVersion(db, song.id, result, user.id);
      return reply.code(201).send({
        commit: result.commit,
        message,
        editable: result.editable,
        soundChanged: result.soundChanged
      });
    } catch (error) {
      if (error instanceof UploadError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  /**
   * Starts an edit: returns the newest version's alphaTex and the commit it belongs to,
   * which the save must name. An old song is converted first (one system commit).
   */
  app.post('/api/songs/:owner/:slug/editable', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const song = songOr404(user, request, 'write', reply);
    if (!song) return;

    await convertIfNeeded(song, user.id);
    const repoDir = repoDirFor(dataDir, song.id);
    const tip = (await resolveRef(repoDir, MAIN_REF)) ?? (await startFromScratch(song, user));
    const atex = await readAlphaTexAt(repoDir, tip);
    if (atex === null) {
      return reply.code(422).send({
        error:
          "This song can't be edited in the browser: alphaTab, which GuitHub uses to read tabs, can't convert it to its editable form. Uploads still work."
      });
    }
    return { commit: tip, atex };
  });

  /** Saves edits as a new version. The server re-reads the alphaTex; nothing else is trusted. */
  app.post(
    '/api/songs/:owner/:slug/edits',
    // alphaTex runs several times the size of the binary it came from.
    { bodyLimit: maxUploadBytes * 4 },
    async (request, reply) => {
      const user = requireUser(request, reply);
      if (!user) return;
      const song = songOr404(user, request, 'write', reply);
      if (!song) return;
      const parsed = z
        .object({
          baseCommit: z.string().refine(isCommitish),
          atex: z.string().min(1).max(maxUploadBytes * 4),
          message: z.string().max(500).default('')
        })
        .safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Bad edit.' });

      try {
        const result = await commitVersion({
          repoDir: repoDirFor(dataDir, song.id),
          bytes: Buffer.from(parsed.data.atex, 'utf8'),
          filename: 'song.atex',
          message: parsed.data.message || 'Edited in browser',
          author: { name: user.displayName, email: user.email },
          source: 'edit',
          expectedParent: parsed.data.baseCommit
        });
        recordVersion(db, song.id, result, user.id);
        return reply.code(201).send({ commit: result.commit });
      } catch (error) {
        if (error instanceof UploadError) {
          return reply.code(error.statusCode).send({ error: error.message });
        }
        throw error;
      }
    }
  );

  /** What the viewer renders: the alphaTex when the version has one, else the upload. */
  app.get('/api/songs/:owner/:slug/versions/:commit/score', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const song = songOr404(user, request, 'read', reply);
    if (!song) return;
    const { commit } = request.params as { commit: string };
    if (!isCommitish(commit)) return reply.code(400).send({ error: 'Bad version id.' });

    const repoDir = repoDirFor(dataDir, song.id);
    const atex = await readAlphaTexAt(repoDir, commit);
    if (atex !== null) return reply.header('content-type', 'text/plain; charset=utf-8').send(atex);
    const original = await readOriginalAt(repoDir, commit);
    if (!original) return reply.code(404).send({ error: 'No such version.' });
    return reply.header('content-type', 'application/octet-stream').send(original.bytes);
  });

  /** The canonical form of one version, for rendering and for the diff view. */
  app.get('/api/songs/:owner/:slug/versions/:commit', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const song = songOr404(user, request, 'read', reply);
    if (!song) return;
    const { commit } = request.params as { commit: string };
    if (!isCommitish(commit)) return reply.code(400).send({ error: 'Bad version id.' });

    const repoDir = repoDirFor(dataDir, song.id);
    const canonical = await readCanonicalAt(repoDir, commit);
    if (!canonical) return reply.code(404).send({ error: 'No such version.' });
    const provenance = await readProvenanceAt(repoDir, commit);
    return { canonical: serialiseCanonical(canonical), provenance };
  });

  /** The exact bytes that were uploaded for this version. */
  app.get('/api/songs/:owner/:slug/versions/:commit/file', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const song = songOr404(user, request, 'read', reply);
    if (!song) return;
    const { commit } = request.params as { commit: string };
    if (!isCommitish(commit)) return reply.code(400).send({ error: 'Bad version id.' });

    const original = await readOriginalAt(repoDirFor(dataDir, song.id), commit);
    if (!original) return reply.code(404).send({ error: 'No file stored for that version.' });

    return reply
      .header('content-type', 'application/octet-stream')
      .header(
        'content-disposition',
        `attachment; filename="${sanitiseFilename(original.filename)}"`
      )
      .send(original.bytes);
  });

  /** Compares two versions. */
  app.get('/api/songs/:owner/:slug/diff', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const song = songOr404(user, request, 'read', reply);
    if (!song) return;
    const query = z
      .object({ from: z.string(), to: z.string() })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Choose two versions to compare.' });
    if (!isCommitish(query.data.from) || !isCommitish(query.data.to)) {
      return reply.code(400).send({ error: 'Bad version id.' });
    }

    const repoDir = repoDirFor(dataDir, song.id);
    const before = await readCanonicalAt(repoDir, query.data.from);
    const after = await readCanonicalAt(repoDir, query.data.to);
    if (!before || !after) return reply.code(404).send({ error: 'No such version.' });

    return { diff: diffSongs(before, after) };
  });

  /** Per-bar authorship for one track. */
  app.get('/api/songs/:owner/:slug/blame/:commit', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const song = songOr404(user, request, 'read', reply);
    if (!song) return;
    const { commit } = request.params as { commit: string };
    const query = z.object({ path: z.string().min(1).max(300) }).safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Which track?' });
    if (!isCommitish(commit)) return reply.code(400).send({ error: 'Bad version id.' });
    if (!isTrackPath(query.data.path)) return reply.code(400).send({ error: 'Bad track path.' });

    const repoDir = repoDirFor(dataDir, song.id);
    if ((await readTextAt(repoDir, commit, query.data.path)) === null) {
      return reply.code(404).send({ error: 'No such track in that version.' });
    }
    return {
      blame: await blameTrack(repoDir, commit, query.data.path, conversionCommits(db, song.id))
    };
  });

  // -------------------------------------------------------------------------
  // Bands and owners
  // -------------------------------------------------------------------------

  const bandSchema = z.object({
    slug: z
      .string()
      .regex(NAME_PATTERN, 'Use 2-32 letters, numbers, dashes or underscores.')
      .refine(name => !isReservedName(name), 'That name is reserved.'),
    name: z.string().trim().min(1).max(100)
  });

  /** Any signed-in user can start a band, and becomes its first manager. */
  app.post('/api/bands', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const parsed = bandSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid band.' });
    }
    try {
      const band = createBand(db, { ...parsed.data, userId: user.id });
      return reply.code(201).send({ band: { slug: band.slug, name: band.name, role: 'manager' } });
    } catch (error) {
      if (error instanceof NameError) return sendNameError(reply, error);
      throw error;
    }
  });

  app.get('/api/bands', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    return { bands: listMyBands(db, user.id) };
  });

  /** Visible to every role in the band; to anyone else it does not exist. */
  function bandPage(user: PublicUser, slug: string) {
    const band = getBandBySlug(db, slug);
    const role = band ? bandRole(db, band.id, user.id) : null;
    if (!band || !role) return null;
    return { band, role, members: listBandMembers(db, band.id) };
  }

  app.get('/api/bands/:slug', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const page = bandPage(user, (request.params as { slug: string }).slug);
    if (!page) return reply.code(404).send({ error: 'No such band.' });
    const { band, role, members } = page;
    return { band: { slug: band.slug, name: band.name, role }, members };
  });

  /**
   * The band at `slug` as this user sees it: 404 if they are not in it, 403 if they
   * are but `needed` is manager and they are not one.
   */
  function bandAs(user: PublicUser, slug: string, needed: 'manager' | 'any', reply: FastifyReply) {
    const band = getBandBySlug(db, slug);
    const role = band ? bandRole(db, band.id, user.id) : null;
    if (!band || !role) {
      void reply.code(404).send({ error: 'No such band.' });
      return null;
    }
    if (needed === 'manager' && role !== 'manager') {
      void reply.code(403).send({ error: 'Only a manager of this band can do that.' });
      return null;
    }
    return { band, role };
  }

  function sendLastManager(reply: FastifyReply, error: unknown) {
    if (error instanceof LastManagerError) return reply.code(409).send({ error: error.message });
    throw error;
  }

  app.patch('/api/bands/:slug', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const found = bandAs(user, (request.params as { slug: string }).slug, 'manager', reply);
    if (!found) return;
    const parsed = bandSchema.pick({ name: true }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'A band needs a name.' });
    db.prepare('UPDATE bands SET name = ? WHERE id = ?').run(parsed.data.name, found.band.id);
    return { band: { slug: found.band.slug, name: parsed.data.name, role: found.role } };
  });

  /**
   * Accounts a manager could add to this band, for the add-member lookup: matches on
   * username or display name, never email, and only for a band the caller manages, so
   * it is not an open directory. Limited separately because it runs as people type.
   */
  app.get(
    '/api/bands/:slug/candidates',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const user = requireUser(request, reply);
      if (!user) return;
      const found = bandAs(user, (request.params as { slug: string }).slug, 'manager', reply);
      if (!found) return;
      const q = String((request.query as { q?: unknown }).q ?? '').trim();
      if (q.length < 2 || q.length > 64) return { users: [] };
      return { users: searchUsers(db, q, { excludeBandId: found.band.id }) };
    }
  );

  /** Adds an existing account by exact username; the lookup above helps find it. */
  app.post('/api/bands/:slug/members', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const found = bandAs(user, (request.params as { slug: string }).slug, 'manager', reply);
    if (!found) return;
    const parsed = z
      .object({ username: z.string().min(1).max(64), role: roleSchema })
      .safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Give a username and a role.' });
    const target = findUserByUsername(db, parsed.data.username);
    if (!target) return reply.code(404).send({ error: 'No account with that username.' });
    if (bandRole(db, found.band.id, target.id)) {
      return reply.code(409).send({ error: 'They are already in this band.' });
    }
    addBandMember(db, {
      bandId: found.band.id,
      userId: target.id,
      role: parsed.data.role,
      addedBy: user.id
    });
    return reply.code(201).send({ members: listBandMembers(db, found.band.id) });
  });

  app.patch('/api/bands/:slug/members/:username', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const { slug, username } = request.params as { slug: string; username: string };
    const found = bandAs(user, slug, 'manager', reply);
    if (!found) return;
    const parsed = z.object({ role: roleSchema }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Pick a role.' });
    const target = findUserByUsername(db, username);
    try {
      const changed =
        target &&
        changeBandMember(db, { bandId: found.band.id, userId: target.id, role: parsed.data.role });
      if (!changed) return reply.code(404).send({ error: 'They are not in this band.' });
    } catch (error) {
      return sendLastManager(reply, error);
    }
    return { members: listBandMembers(db, found.band.id) };
  });

  /** Managers remove anyone; any member can remove themself, which is leaving. */
  app.delete('/api/bands/:slug/members/:username', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const { slug, username } = request.params as { slug: string; username: string };
    const target = findUserByUsername(db, username);
    const found = bandAs(user, slug, target?.id === user.id ? 'any' : 'manager', reply);
    if (!found) return;
    try {
      const changed =
        target && changeBandMember(db, { bandId: found.band.id, userId: target.id, role: null });
      if (!changed) return reply.code(404).send({ error: 'They are not in this band.' });
    } catch (error) {
      return sendLastManager(reply, error);
    }
    return { members: listBandMembers(db, found.band.id) };
  });

  /** This band's pending invites, for its managers. Plain admin invites never show here. */
  app.get('/api/bands/:slug/invites', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const found = bandAs(user, (request.params as { slug: string }).slug, 'manager', reply);
    if (!found) return;
    return { invites: listInvites(db, found.band.id) };
  });

  app.delete('/api/bands/:slug/invites/:id', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const { slug, id } = request.params as { slug: string; id: string };
    const found = bandAs(user, slug, 'manager', reply);
    if (!found) return;
    if (!revokeInvite(db, id, found.band.id)) {
      return reply.code(404).send({ error: 'No such pending invite.' });
    }
    return { ok: true };
  });

  /** A user or band page: who it is, and the songs on it this viewer can read. */
  app.get('/api/owners/:name', async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const { name } = request.params as { name: string };

    const person = findUserByUsername(db, name);
    if (person) {
      const songs = listSongsOf(db, { userId: person.id }).filter(
        song => songAccess(db, user, song) !== 'none'
      );
      return {
        owner: { kind: 'user', name: person.username, displayName: person.display_name },
        songs: songs.map(toPublicSong)
      };
    }

    const page = bandPage(user, name);
    if (!page) return reply.code(404).send({ error: 'Nothing here.' });
    const { band, role, members } = page;
    return {
      owner: { kind: 'band', name: band.slug, displayName: band.name, role },
      members,
      songs: listSongsOf(db, { bandId: band.id }).map(toPublicSong)
    };
  });

  app.get('/api/formats', async () => ({ accepted: ACCEPTED_EXTENSIONS }));

  /** Liveness probe for the container healthcheck and uptime monitoring. */
  app.get('/api/health', async () => ({ ok: true }));

  return app;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sendNameError(reply: FastifyReply, error: NameError) {
  return reply.code(error.problem === 'reserved' ? 400 : 409).send({ error: error.message });
}

function toPublicSong(row: OwnedSongRow) {
  return {
    id: row.id,
    slug: row.slug,
    owner: { kind: row.owner_user_id !== null ? 'user' : 'band', name: row.owner_name },
    title: row.title,
    artist: row.artist,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    headCommit: row.head_commit,
    versionCount: row.version_count,
    trackCount: row.track_count,
    barCount: row.bar_count
  };
}

function serialiseCanonical(canonical: CanonicalSong) {
  return {
    songJson: canonical.songJson,
    structure: canonical.structure,
    tracks: canonical.tracks.map(track => ({
      path: track.path,
      name: track.name,
      index: track.index,
      lines: track.lines
    }))
  };
}

/** Commit ids only: never let a caller pass `--upload-pack` or a path to git. */
export function isCommitish(value: string): boolean {
  return /^[0-9a-f]{7,40}$/.test(value);
}

/** Track paths are generated by the canonicaliser and always take this shape. */
export function isTrackPath(value: string): boolean {
  return /^tracks\/[A-Za-z0-9._-]+\.tab$/.test(value) || value === 'structure.tab';
}

export function sanitiseFilename(name: string): string {
  return name.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 120) || 'tab.gp';
}
