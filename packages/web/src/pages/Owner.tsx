import { useEffect, useRef, useState, type FormEvent, type Ref } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.js';
import { timeUntil } from '../format.js';
import type { BandMember, BandRole, Invite, OwnerPage as OwnerData } from '../types.js';
import { SongGrid } from './Songs.js';
import { UserLookup, useAccountMatches } from '../components/UserLookup.js';

const ROLES: readonly BandRole[] = ['manager', 'member', 'fan'];

function RoleSelect({
  value,
  onChange,
  label
}: {
  value: BandRole;
  onChange: (role: BandRole) => void;
  label: string;
}) {
  return (
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value as BandRole)}>
      {ROLES.map(role => (
        <option key={role} value={role}>
          {role}
        </option>
      ))}
    </select>
  );
}

/** `/:owner` — a user's page, or a band's page with its members. */
export function OwnerPage() {
  const { owner = '' } = useParams();
  const navigate = useNavigate();
  const me = useAuth().user?.username ?? '';
  const [data, setData] = useState<OwnerData | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  // Held here so the invite card's "Add instead" can fill in the add-member field.
  const [adding, setAdding] = useState('');
  const addRef = useRef<HTMLInputElement | null>(null);

  const isManager = data?.owner.kind === 'band' && data.owner.role === 'manager';

  useEffect(() => {
    setData(null);
    setLoadError('');
    api
      .getOwner(owner)
      .then(setData)
      .catch((caught: unknown) =>
        setLoadError(caught instanceof Error ? caught.message : 'Could not load this page.')
      );
  }, [owner]);

  const loadInvites = () =>
    api
      .listBandInvites(owner)
      .then(result => setInvites(result.invites))
      .catch(() => setInvites([]));

  useEffect(() => {
    if (isManager) void loadInvites();
  }, [owner, isManager]);

  /** Runs a band change and shows its error, if any. */
  const attempt = async (action: () => Promise<void>) => {
    setError('');
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.');
    }
  };

  const setMembers = (members: BandMember[]) =>
    setData(current => (current ? { ...current, members } : current));

  if (loadError) return <div className="container"><div className="error-banner">{loadError}</div></div>;
  if (!data) return <div className="container">Loading…</div>;

  const { owner: who, members, songs } = data;
  const leave = () =>
    attempt(async () => {
      await api.removeBandMember(who.name, me);
      navigate('/');
    });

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
        {who.kind === 'band' && (
          <div className="page-header__actions">
            <button type="button" className="btn" onClick={() => void leave()}>
              Leave band
            </button>
          </div>
        )}
      </div>

      {error && <div className="error-banner">{error}</div>}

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
          <div>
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
                    {isManager && member.username !== me && (
                      <>
                        <RoleSelect
                          label={`Role for ${member.username}`}
                          value={member.role}
                          onChange={role =>
                            void attempt(async () =>
                              setMembers((await api.setBandRole(who.name, member.username, role)).members)
                            )
                          }
                        />
                        <button
                          type="button"
                          className="btn btn--small"
                          onClick={() =>
                            void attempt(async () =>
                              setMembers((await api.removeBandMember(who.name, member.username)).members)
                            )
                          }
                        >
                          Remove
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {isManager && (
                <AddMemberForm
                  band={who.name}
                  username={adding}
                  setUsername={setAdding}
                  inputRef={addRef}
                  onAdded={setMembers}
                  attempt={attempt}
                />
              )}
            </div>
            {isManager && (
              <>
                <RenameBandForm
                  band={who.name}
                  name={who.displayName}
                  attempt={attempt}
                  onRenamed={name =>
                    setData(current =>
                      current ? { ...current, owner: { ...current.owner, displayName: name } } : current
                    )
                  }
                />
                <BandInvites
                  band={who.name}
                  invites={invites}
                  reload={loadInvites}
                  attempt={attempt}
                  onAddInstead={username => {
                    setAdding(username);
                    addRef.current?.scrollIntoView({ block: 'center' });
                    addRef.current?.focus();
                  }}
                />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

type Attempt = (action: () => Promise<void>) => Promise<void>;

function AddMemberForm({
  band,
  username,
  setUsername,
  inputRef,
  onAdded,
  attempt
}: {
  band: string;
  username: string;
  setUsername: (username: string) => void;
  inputRef: Ref<HTMLInputElement>;
  onAdded: (members: BandMember[]) => void;
  attempt: Attempt;
}) {
  const [role, setRole] = useState<BandRole>('member');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void attempt(async () => {
      onAdded((await api.addBandMember(band, username.trim(), role)).members);
      setUsername('');
    });
  };
  return (
    <form onSubmit={submit} className="add-member">
      <div className="field">
        <label htmlFor="add-member">Add someone who has an account</label>
        <UserLookup
          id="add-member"
          band={band}
          value={username}
          onChange={setUsername}
          inputRef={inputRef}
        />
      </div>
      <div className="form-row">
        <RoleSelect label="Role for the new member" value={role} onChange={setRole} />
        <button type="submit" className="btn btn--primary">
          Add
        </button>
      </div>
    </form>
  );
}

function RenameBandForm({
  band,
  name,
  attempt,
  onRenamed
}: {
  band: string;
  name: string;
  attempt: Attempt;
  onRenamed: (name: string) => void;
}) {
  const [value, setValue] = useState(name);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void attempt(async () => onRenamed((await api.renameBand(band, value)).band.name));
  };
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h2 className="panel-title">Band name</h2>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="band-rename">Shown on the band page; the address stays {band}</label>
          <input id="band-rename" value={value} onChange={event => setValue(event.target.value)} required />
        </div>
        <button type="submit" className="btn" disabled={value.trim() === name}>
          Rename
        </button>
      </form>
    </div>
  );
}

function BandInvites({
  band,
  invites,
  reload,
  attempt,
  onAddInstead
}: {
  band: string;
  invites: Invite[];
  reload: () => Promise<void>;
  attempt: Attempt;
  onAddInstead: (username: string) => void;
}) {
  const [label, setLabel] = useState('');
  // An invite link only helps someone without an account; if the name given here
  // matches accounts, the person may already have one.
  const existing = useAccountMatches(band, label)?.slice(0, 3) ?? [];
  const [role, setRole] = useState<BandRole>('member');
  const [link, setLink] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void attempt(async () => {
      setLink((await api.createInvite(label, { band, role })).url);
      setLabel('');
      await reload();
    });
  };
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h2 className="panel-title">Invite someone without an account</h2>
      <p className="card__hint">
        Makes a sign-up link to send them. Anyone who already has an account is added above.
      </p>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="band-invite-label">Who is it for? (optional)</label>
          <input
            id="band-invite-label"
            value={label}
            onChange={event => setLabel(event.target.value)}
            aria-describedby={existing.length > 0 ? 'band-invite-existing' : undefined}
          />
        </div>
        {existing.length > 0 && (
          <div id="band-invite-existing" className="account-nudge" role="status">
            <p>Already have an account? Add them instead of sending a link:</p>
            <ul>
              {existing.map(match => (
                <li key={match.username}>
                  <button
                    type="button"
                    className="btn btn--small"
                    onClick={() => {
                      onAddInstead(match.username);
                      setLabel('');
                    }}
                  >
                    Add {match.username}
                  </button>
                  <span>{match.displayName}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="form-row">
          <RoleSelect label="Role for the invitee" value={role} onChange={setRole} />
          <button type="submit" className="btn btn--primary">
            Create invite link
          </button>
        </div>
      </form>
      {link && (
        <div className="notice" style={{ marginTop: 16 }}>
          <p style={{ margin: '0 0 8px' }}>
            Send them this link. It works once, for 7 days, and is not shown again.
          </p>
          <div className="bar-line">{link}</div>
        </div>
      )}
      {invites.length > 0 && (
        <div className="version-list" style={{ marginTop: 16 }}>
          {invites.map(item => (
            <div key={item.id} className="version-row">
              <span className="version-row__main">
                <span className="version-row__message">{item.label || 'Unlabelled'}</span>
                <span className="version-row__meta">
                  {item.role} · expires {timeUntil(item.expiresAt)}
                </span>
              </span>
              <button
                type="button"
                className="btn btn--small"
                onClick={() =>
                  void attempt(async () => {
                    await api.revokeBandInvite(band, item.id);
                    await reload();
                  })
                }
              >
                Revoke
              </button>
            </div>
          ))}
        </div>
      )}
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
