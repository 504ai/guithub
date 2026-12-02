import type {
  Access,
  Band,
  BandMember,
  BandRole,
  BlameLine,
  OwnerPage,
  CanonicalSong,
  Invite,
  PasswordReset,
  Provenance,
  Song,
  SongDiff,
  User,
  UserMatch,
  Version
} from './types.js';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', ...init });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Response had no JSON body; the status-derived message will do.
    }
    throw new ApiError(message, response.status);
  }
  return (await response.json()) as T;
}

/** `owner/slug` → URL path, encoding each segment on its own. */
function songPath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

function json(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  };
}

export const api = {
  me: () => request<{ user: User | null }>('/api/me'),

  login: (username: string, password: string) =>
    request<{ user: User }>('/api/login', json({ username, password })),

  logout: () => request<{ ok: boolean }>('/api/logout', { method: 'POST' }),

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/me/password', json({ currentPassword, newPassword })),

  createUser: (input: {
    username: string;
    displayName: string;
    email: string;
    password: string;
    isAdmin?: boolean;
  }) => request<{ user: User }>('/api/users', json(input)),

  listUsers: () => request<{ users: User[] }>('/api/users'),

  listInvites: () => request<{ invites: Invite[] }>('/api/invites'),

  /** A plain invite (admins), or one into a band with a role. */
  createInvite: (label: string, band?: { band: string; role: BandRole }) =>
    request<{ invite: Invite; url: string; expiresInDays: number }>(
      '/api/invites',
      json({ label, ...band })
    ),

  revokeInvite: (id: string) =>
    request<{ ok: boolean }>(`/api/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  checkInvite: (token: string) =>
    request<{
      ok: boolean;
      label: string;
      band: { slug: string; name: string } | null;
      role: BandRole | null;
    }>(`/api/invites/${encodeURIComponent(token)}`),

  acceptInvite: (input: {
    token: string;
    username: string;
    displayName: string;
    email: string;
    password: string;
  }) => request<{ user: User }>('/api/invites/accept', json(input)),

  createReset: (userId: string) =>
    request<{ url: string; expiresInHours: number; user: User }>('/api/resets', json({ userId })),

  listResets: () => request<{ resets: PasswordReset[] }>('/api/resets'),

  revokeReset: (id: string) =>
    request<{ ok: boolean }>(`/api/resets/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  checkReset: (token: string) =>
    request<{ ok: boolean; username: string; displayName: string }>(
      `/api/resets/${encodeURIComponent(token)}`
    ),

  acceptReset: (token: string, password: string) =>
    request<{ user: User }>('/api/resets/accept', json({ token, password })),

  listSongs: () => request<{ songs: Song[] }>('/api/songs'),

  createSong: (title: string, artist?: string, owner?: string) =>
    request<{ song: Song }>('/api/songs', json({ title, artist, owner })),

  listBands: () => request<{ bands: Band[] }>('/api/bands'),

  createBand: (slug: string, name: string) =>
    request<{ band: Band }>('/api/bands', json({ slug, name })),

  renameBand: (slug: string, name: string) =>
    request<{ band: Band }>(`/api/bands/${encodeURIComponent(slug)}`, {
      ...json({ name }),
      method: 'PATCH'
    }),

  /** Accounts matching `q` that could be added to the band (managers only). */
  findBandCandidates: (slug: string, q: string, signal?: AbortSignal) =>
    request<{ users: UserMatch[] }>(
      `/api/bands/${encodeURIComponent(slug)}/candidates?q=${encodeURIComponent(q)}`,
      { signal }
    ),

  addBandMember: (slug: string, username: string, role: BandRole) =>
    request<{ members: BandMember[] }>(
      `/api/bands/${encodeURIComponent(slug)}/members`,
      json({ username, role })
    ),

  setBandRole: (slug: string, username: string, role: BandRole) =>
    request<{ members: BandMember[] }>(
      `/api/bands/${encodeURIComponent(slug)}/members/${encodeURIComponent(username)}`,
      { ...json({ role }), method: 'PATCH' }
    ),

  /** Removes a member; on yourself, this is leaving the band. */
  removeBandMember: (slug: string, username: string) =>
    request<{ members: BandMember[] }>(
      `/api/bands/${encodeURIComponent(slug)}/members/${encodeURIComponent(username)}`,
      { method: 'DELETE' }
    ),

  listBandInvites: (slug: string) =>
    request<{ invites: Invite[] }>(`/api/bands/${encodeURIComponent(slug)}/invites`),

  revokeBandInvite: (slug: string, id: string) =>
    request<{ ok: boolean }>(
      `/api/bands/${encodeURIComponent(slug)}/invites/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  transferSong: (slug: string, to: string) =>
    request<{ song: Song }>(`/api/songs/${songPath(slug)}/transfer`, json({ to })),

  getOwner: (name: string) => request<OwnerPage>(`/api/owners/${encodeURIComponent(name)}`),

  getSong: (slug: string) =>
    request<{ song: Song; versions: Version[]; access: Access }>(`/api/songs/${songPath(slug)}`),

  getVersion: (slug: string, commit: string) =>
    request<{ canonical: CanonicalSong; provenance: Provenance | null }>(
      `/api/songs/${songPath(slug)}/versions/${commit}`
    ),

  getDiff: (slug: string, from: string, to: string) =>
    request<{ diff: SongDiff }>(
      `/api/songs/${songPath(slug)}/diff?from=${from}&to=${to}`
    ),

  getBlame: (slug: string, commit: string, path: string) =>
    request<{ blame: BlameLine[] }>(
      `/api/songs/${songPath(slug)}/blame/${commit}?path=${encodeURIComponent(path)}`
    ),

  /** The uploaded file (or, for an edit, its alphaTex), for download. */
  fileUrl: (slug: string, commit: string) =>
    `/api/songs/${songPath(slug)}/versions/${commit}/file`,

  /** What to render: the version's alphaTex when it has one, so overlays match diff and blame. */
  scoreUrl: (slug: string, commit: string) =>
    `/api/songs/${songPath(slug)}/versions/${commit}/score`,

  /** Starts an edit; converts an old song first. 422 when the song can't be edited. */
  openEditor: (slug: string) =>
    request<{ commit: string; atex: string }>(`/api/songs/${songPath(slug)}/editable`, {
      method: 'POST'
    }),

  saveEdit: (slug: string, baseCommit: string, atex: string, message: string) =>
    request<{ commit: string }>(
      `/api/songs/${songPath(slug)}/edits`,
      json({ baseCommit, atex, message })
    ),

  async uploadVersion(
    slug: string,
    file: File,
    message: string
  ): Promise<{ commit: string; editable: boolean; soundChanged: boolean }> {
    const form = new FormData();
    form.append('message', message);
    form.append('file', file);
    const response = await fetch(`/api/songs/${songPath(slug)}/versions`, {
      method: 'POST',
      credentials: 'same-origin',
      body: form
    });
    if (!response.ok) {
      let message = `Upload failed (${response.status})`;
      try {
        const body = (await response.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // Keep the status-derived message.
      }
      throw new ApiError(message, response.status);
    }
    return (await response.json()) as { commit: string; editable: boolean; soundChanged: boolean };
  }
};
