import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import type { OwnerPage as OwnerData } from '../types.js';
import { SongGrid } from './Songs.js';

/** `/:owner` — a user's page, or a band's page with its members. */
export function OwnerPage() {
  const { owner = '' } = useParams();
  const [data, setData] = useState<OwnerData | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setData(null);
    setError('');
    api
      .getOwner(owner)
      .then(setData)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load this page.')
      );
  }, [owner]);

  if (error) return <div className="container"><div className="error-banner">{error}</div></div>;
  if (!data) return <div className="container">Loading…</div>;

  const { owner: who, members, songs } = data;
  return (
    <div className="container">
      <div className="page-header">
        <div>
          <div className="breadcrumb">
            <Link to="/">Songs</Link> / {who.name}
          </div>
          <h1>{who.displayName}</h1>
          <p>
            {who.kind === 'band' ? `Band · you are a ${who.role}` : who.name}
          </p>
        </div>
      </div>

      <div className={members ? 'layout-sidebar' : undefined}>
        <div>
          {songs.length === 0 ? (
            <div className="empty">
              <p>No songs here that you can see.</p>
            </div>
          ) : (
            <SongGrid songs={songs} />
          )}
        </div>
        {members && (
          <div className="card">
            <h2 className="panel-title">Members</h2>
            <div className="version-list">
              {members.map(member => (
                <div key={member.username} className="version-row">
                  <div className="version-row__main">
                    <div className="version-row__message">{member.displayName}</div>
                    <div className="version-row__meta">
                      {member.username} · {member.role}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** `/bands/new` — anyone can start a band and becomes its manager. */
export function NewBandPage() {
  const navigate = useNavigate();
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { band } = await api.createBand(slug, name);
      navigate(`/${band.slug}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the band.');
      setBusy(false);
    }
  };

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h1>New band</h1>
          <p>You become its manager. Its address is shared with usernames.</p>
        </div>
      </div>
      <div className="card">
        <form onSubmit={submit}>
          {error && <div className="error-banner">{error}</div>}
          <div className="field">
            <label htmlFor="band-name">Name</label>
            <input id="band-name" value={name} onChange={event => setName(event.target.value)} autoFocus required />
          </div>
          <div className="field">
            <label htmlFor="band-slug">Address</label>
            <input
              id="band-slug"
              value={slug}
              onChange={event => setSlug(event.target.value)}
              pattern="[a-zA-Z0-9_\-]{2,32}"
              title="2-32 letters, numbers, dashes or underscores"
              required
            />
          </div>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create band'}
          </button>
        </form>
      </div>
    </div>
  );
}
