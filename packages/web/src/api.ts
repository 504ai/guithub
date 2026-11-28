import type {
  Band,
  BlameLine,
  OwnerPage,
  CanonicalSong,
  Invite,
  PasswordReset,
  Provenance,
  Song,
  SongDiff,
  User,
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

  createInvite: (label: string) =>
    request<{ invite: Invite; url: string; expiresInDays: number }>(
      '/api/invites',
      json({ label })
    ),

  revokeInvite: (id: string) =>
    request<{ ok: boolean }>(`/api/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  checkInvite: (token: string) =>
    request<{ ok: boolean; label: string }>(`/api/invites/${encodeURIComponent(token)}`),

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

  getOwner: (name: string) => request<OwnerPage>(`/api/owners/${encodeURIComponent(name)}`),

  getSong: (slug: string) =>
    request<{ song: Song; versions: Version[] }>(`/api/songs/${songPath(slug)}`),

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

  fileUrl: (slug: string, commit: string) =>
    `/api/songs/${songPath(slug)}/versions/${commit}/file`,

  async uploadVersion(slug: string, file: File, message: string): Promise<{ commit: string }> {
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
    return (await response.json()) as { commit: string };
  }
};
