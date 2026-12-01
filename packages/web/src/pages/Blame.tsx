import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { TabViewer, type BarHighlight } from '../components/TabViewer.js';
import { RailSection, ScoreLayout } from '../components/ScoreLayout.js';
import { exactTime, relativeTime } from '../format.js';
import { useAuthorColor, withAlpha } from '../authors.js';
import type { BlameLine, CanonicalSong, SongMetadata, Version } from '../types.js';

type Mode = 'author' | 'age';

/**
 * Who wrote each bar.
 *
 * The canonical track file holds exactly one line per bar, so `git blame` on it maps
 * line N to bar N directly — no heuristics, and git's own move detection keeps credit
 * with the person who wrote a part even after it is rearranged.
 */
export function BlamePage() {
  const { owner = '', song: songName = '' } = useParams();
  const slug = `${owner}/${songName}`;
  const [searchParams, setSearchParams] = useSearchParams();
  const [versions, setVersions] = useState<Version[]>([]);
  const [canonical, setCanonical] = useState<CanonicalSong | null>(null);
  const [blame, setBlame] = useState<BlameLine[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<Mode>('author');
  const [trackPath, setTrackPath] = useState<string | null>(null);
  const colorFor = useAuthorColor(versions);

  const commit = searchParams.get('v') ?? '';

  useEffect(() => {
    void api
      .getSong(slug)
      .then(result => {
        setVersions(result.versions);
        if (!commit && result.versions[0]) {
          setSearchParams({ v: result.versions[0].commit }, { replace: true });
        }
      })
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load the song.')
      );
  }, [slug]);

  useEffect(() => {
    if (!commit) return;
    void api
      .getVersion(slug, commit)
      .then(result => {
        setCanonical(result.canonical);
        setTrackPath(current => current ?? result.canonical.tracks[0]?.path ?? null);
      })
      .catch(() => setCanonical(null));
  }, [slug, commit]);

  useEffect(() => {
    if (!commit || !trackPath) return;
    setLoading(true);
    void api
      .getBlame(slug, commit, trackPath)
      .then(result => {
        setBlame(result.blame);
        setError('');
      })
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load blame.')
      )
      .finally(() => setLoading(false));
  }, [slug, commit, trackPath]);

  const metadata = useMemo<SongMetadata | null>(
    () => (canonical ? (JSON.parse(canonical.songJson) as SongMetadata) : null),
    [canonical]
  );

  const authors = useMemo(() => {
    const seen = new Map<string, number>();
    for (const line of blame) seen.set(line.authorName, (seen.get(line.authorName) ?? 0) + 1);
    return [...seen.entries()].sort((a, b) => b[1] - a[1]);
  }, [blame]);

  const highlights = useMemo(() => {
    const map = new Map<number, BarHighlight>();
    if (blame.length === 0) return map;

    const times = blame.map(line => new Date(line.date).getTime()).filter(Number.isFinite);
    const oldest = Math.min(...times);
    const newest = Math.max(...times);
    const span = Math.max(1, newest - oldest);

    for (const line of blame) {
      const title = `Bar ${line.bar + 1} — ${line.authorName}, ${relativeTime(line.date)}\n${line.summary}`;
      if (mode === 'author') {
        map.set(line.bar, {
          color: withAlpha(colorFor(line.authorName), 0.3),
          edge: withAlpha(colorFor(line.authorName), 0.6),
          title
        });
      } else {
        // Newer edits sit darker, so the parts of the song still in flux stand out.
        const age = (new Date(line.date).getTime() - oldest) / span;
        map.set(line.bar, { color: `rgba(124, 156, 255, ${0.08 + age * 0.34})`, title });
      }
    }
    return map;
  }, [blame, mode, colorFor]);

  const trackIndex = useMemo(() => {
    const match = trackPath ? /^tracks\/(\d+)-/.exec(trackPath) : null;
    return match ? Number(match[1]) - 1 : null;
  }, [trackPath]);

  const tracks = metadata?.tracks ?? [];

  return (
    <ScoreLayout
      crumbs={
        <>
          <Link to="/">Songs</Link> / <Link to={`/${slug}`}>{slug}</Link> / Blame
        </>
      }
      title="Who wrote what"
      meta="Every bar coloured by the person who last changed it."
      controls={
        <label className="picker">
          <span>Version</span>
          <select value={commit} onChange={event => setSearchParams({ v: event.target.value })}>
            {versions.map(version => (
              <option key={version.commit} value={version.commit}>
                {version.message} — {version.authorName}, {relativeTime(version.date)}
              </option>
            ))}
          </select>
        </label>
      }
      actions={
        <div className="segmented" role="group" aria-label="Colour bars by">
          <button
            className={`segmented__option ${mode === 'author' ? 'segmented__option--active' : ''}`}
            aria-pressed={mode === 'author'}
            onClick={() => setMode('author')}
          >
            By author
          </button>
          <button
            className={`segmented__option ${mode === 'age' ? 'segmented__option--active' : ''}`}
            aria-pressed={mode === 'age'}
            onClick={() => setMode('age')}
          >
            By age
          </button>
        </div>
      }
      toolbar={
        tracks.length > 1 ? (
          <div className="chips" role="group" aria-label="Track">
            {tracks.map(track => (
              <button
                key={track.path}
                className="chip"
                aria-pressed={trackPath === track.path}
                onClick={() => setTrackPath(track.path)}
              >
                {track.name}
              </button>
            ))}
          </div>
        ) : undefined
      }
      right={
        <>
          <RailSection title="Contributors to this track">
            <div className="version-list">
              {authors.map(([name, count]) => (
                <div key={name} className="version-row version-row--static">
                  <span className="author-chip__dot author-chip__dot--large" style={{ background: colorFor(name) }} />
                  <span className="version-row__main">
                    <span className="version-row__message">{name}</span>
                    <span className="version-row__meta">
                      {count} bar{count === 1 ? '' : 's'} ·{' '}
                      {Math.round((count / Math.max(1, blame.length)) * 100)}%
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </RailSection>
          {mode === 'age' && (
            <RailSection title="Age">
              <div className="age-key">
                <span className="age-key__ramp" aria-hidden="true" />
                <span className="age-key__labels">
                  <span>Older</span>
                  <span>Newer</span>
                </span>
              </div>
            </RailSection>
          )}
        </>
      }
    >
      {error && <div className="error-banner">{error}</div>}

      {commit && (
        <TabViewer
          key={`${commit}-${trackPath}`}
          fileUrl={api.scoreUrl(slug, commit)}
          trackIndex={trackIndex}
          highlights={highlights}
        />
      )}

      <div className="card card--after">
        <h2 className="panel-title">Bar by bar</h2>
        {loading ? (
          <p>Loading…</p>
        ) : (
          <table className="blame-table">
            <thead>
              <tr>
                <th className="blame-table__bar">Bar</th>
                <th>Author</th>
                <th>When</th>
                <th>Version</th>
                <th>Content</th>
              </tr>
            </thead>
            <tbody>
              {blame.map(line => (
                <tr key={line.bar}>
                  <td className="blame-table__bar">{line.bar + 1}</td>
                  <td className="blame-table__author">
                    <span className="author-chip">
                      <span
                        className="author-chip__dot"
                        style={{ background: colorFor(line.authorName) }}
                      />
                      {line.authorName}
                    </span>
                  </td>
                  <td title={exactTime(line.date)}>{relativeTime(line.date)}</td>
                  <td>{line.summary}</td>
                  <td className="blame-table__content" title={line.content}>
                    {line.content}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </ScoreLayout>
  );
}
