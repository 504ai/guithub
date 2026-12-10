import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { relativeTime } from '../format.js';
import { useAuth } from '../auth.js';
import type { Band, Song } from '../types.js';

export function SongsPage() {
  const [songs, setSongs] = useState<Song[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [bands, setBands] = useState<Band[]>([]);

  const load = async () => {
    try {
      const [result, mine] = await Promise.all([api.listSongs(), api.listBands()]);
      setSongs(result.songs);
      setBands(mine.bands);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load the songs.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h1>Songs</h1>
          <p>Your songs and your bands' songs, most recently changed first.</p>
        </div>
        <div className="page-header__actions">
          <Link className="btn" to="/bands/new">
            New band
          </Link>
          <button className="btn btn--primary" onClick={() => setCreating(true)}>
            New song
          </button>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {bands.length > 0 && (
        <p>
          Your bands:{' '}
          {bands.map((band, i) => (
            <span key={band.slug}>
              {i > 0 && ', '}
              <Link to={`/${band.slug}`}>{band.name}</Link> ({band.role})
            </span>
          ))}
        </p>
      )}

      {loading ? (
        <p>Loading…</p>
      ) : songs.length === 0 ? (
        <div className="empty">
          <p>No songs yet.</p>
          <p>Create one, then upload a Guitar Pro file or start from a blank tab.</p>
        </div>
      ) : (
        groupByOwner(songs).map(([owner, group]) => (
          <section key={owner} style={{ marginBottom: 24 }}>
            <h2 className="panel-title">
              <Link to={`/${owner}`}>{owner}</Link>
            </h2>
            <SongGrid songs={group} />
          </section>
        ))
      )}

      {creating && (
        <NewSongModal
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void load();
          }}
        />
      )}
    </div>
  );
}

function groupByOwner(songs: Song[]): [string, Song[]][] {
  const groups = new Map<string, Song[]>();
  for (const song of songs) {
    const group = groups.get(song.owner.name);
    if (group) group.push(song);
    else groups.set(song.owner.name, [song]);
  }
  return [...groups];
}

export function SongGrid({ songs }: { songs: Song[] }) {
  return (
    <div className="song-grid">
      {songs.map(song => (
        <Link key={song.id} to={`/${song.owner.name}/${song.slug}`} className="song-card">
          <div className="song-card__title">{song.title}</div>
          {song.artist && <div className="song-card__artist">{song.artist}</div>}
          <div className="song-card__meta">
            {song.versionCount === 0
              ? 'No versions yet'
              : `${song.versionCount} version${song.versionCount === 1 ? '' : 's'} · ${song.trackCount} track${song.trackCount === 1 ? '' : 's'} · ${song.barCount} bars`}
            <br />
            Updated {relativeTime(song.updatedAt)}
          </div>
        </Link>
      ))}
    </div>
  );
}

function NewSongModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const { user } = useAuth();
  const [owner, setOwner] = useState(user?.username ?? '');
  const [bands, setBands] = useState<Band[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api
      .listBands()
      .then(result => setBands(result.bands.filter(band => band.role !== 'fan')))
      .catch(() => setBands([]));
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.createSong(title, artist, owner);
      onCreated();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the song.');
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" onClick={event => event.stopPropagation()}>
        <h2>New song</h2>
        <form onSubmit={submit}>
          {error && <div className="error-banner">{error}</div>}
          <div className="field">
            <label htmlFor="title">Title</label>
            <input
              id="title"
              value={title}
              onChange={event => setTitle(event.target.value)}
              autoFocus
              required
            />
          </div>
          <div className="field">
            <label htmlFor="artist">Artist (optional)</label>
            <input id="artist" value={artist} onChange={event => setArtist(event.target.value)} />
          </div>
          {bands.length > 0 && (
            <div className="field">
              <label htmlFor="owner">Owner</label>
              <select id="owner" value={owner} onChange={event => setOwner(event.target.value)}>
                <option value={user?.username ?? ''}>{user?.username} (just me)</option>
                {bands.map(band => (
                  <option key={band.slug} value={band.slug}>
                    {band.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="modal__actions">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn--primary" disabled={busy}>
              {busy ? 'Creating…' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
