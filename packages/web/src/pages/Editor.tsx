import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import * as alphaTab from '@coderline/alphatab';
import {
  EditError,
  addNote,
  deleteNote,
  exportAlphaTex,
  importAlphaTex,
  setFret,
  setRest,
  DURATIONS,
  barLength,
  copyBar,
  deleteBar,
  deleteBeat,
  durationName,
  insertBar,
  insertBeat,
  pasteBar,
  setDuration,
  toggleDot,
  toggleTriplet,
  type BarClip,
  NOTE_EFFECTS,
  noteEffects,
  setBend,
  toggleNoteEffect,
  type NoteEffect,
  setString,
  type NotePosition,
  MAX_SECTION_LENGTH,
  MAX_TRACK_NAME_LENGTH,
  addTrack,
  barStructure,
  removeTrack,
  renameTrack,
  setKey,
  setRepeat,
  setSection,
  setTempo,
  setTimeSignature,
  setTuning
} from '@guithub/core';
import { ApiError, api } from '../api.js';
import { PlayerBar, playerSettings } from '../components/PlayerBar.js';
import { applyScoreTheme, useTheme } from '../theme.js';

type Cursor = NotePosition;
type Op = (score: alphaTab.model.Score) => void;

const RENDER_DELAY_MS = 150;
const CLIP_KEY = 'guithub-bar-clip';

/** Toolbar label and shortcut for each technique. Shift+T is tie because T is triplet. */
const EFFECT_UI: Record<NoteEffect, { label: string; key: string }> = {
  hammer: { label: 'Hammer/pull', key: 'H' },
  slide: { label: 'Slide', key: 'S' },
  bend: { label: 'Bend', key: 'B' },
  vibrato: { label: 'Vibrato', key: 'V' },
  palmMute: { label: 'Palm mute', key: 'P' },
  letRing: { label: 'Let ring', key: 'L' },
  harmonic: { label: 'Harmonic', key: 'N' },
  dead: { label: 'Dead note', key: 'X' },
  ghost: { label: 'Ghost note', key: 'G' },
  accent: { label: 'Accent', key: 'A' },
  staccato: { label: 'Staccato', key: 'C' },
  tie: { label: 'Tie', key: 'Shift+T' }
};
const SECOND_DIGIT_MS = 500;

/** Tuning presets as MIDI notes, highest string first (alphaTab's order). */
const TUNINGS: { name: string; notes: number[] }[] = [
  { name: 'Standard', notes: [64, 59, 55, 50, 45, 40] },
  { name: 'Drop D', notes: [64, 59, 55, 50, 45, 38] },
  { name: 'Half step down', notes: [63, 58, 54, 49, 44, 39] },
  { name: 'Whole step down', notes: [62, 57, 53, 48, 43, 38] },
  { name: 'Drop C', notes: [62, 57, 53, 48, 43, 36] },
  { name: 'DADGAD', notes: [62, 57, 55, 50, 45, 38] },
  { name: 'Open G', notes: [62, 59, 55, 50, 43, 38] },
  { name: '7-string standard', notes: [64, 59, 55, 50, 45, 40, 35] },
  { name: 'Bass standard', notes: [43, 38, 33, 28] },
  { name: 'Bass drop D', notes: [43, 38, 33, 26] },
  { name: '5-string bass', notes: [43, 38, 33, 28, 23] }
];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Low string first, as guitarists say a tuning: "D A D G B E". */
const tuningLabel = (notes: number[]) => [...notes].reverse().map(n => NOTE_NAMES[n % 12]).join(' ');
/** General MIDI programs (zero-based): fingered bass when the top string is bass range, else clean electric guitar. */
const programFor = (notes: number[]) => (notes[0]! < 50 ? 33 : 27);
/** Major keys from 7 flats (-7) to 7 sharps (7). */
const KEY_NAMES = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
const MINOR_NAMES = ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯'];

/**
 * An input that applies its value on Enter or when it loses focus, not on every
 * keystroke: each apply is an undo step and a re-render. A refused value snaps back.
 */
function CommitField({
  label,
  value,
  onCommit,
  ...rest
}: { label: string; value: string; onCommit: (value: string) => boolean } & Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange'
>) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value && !onCommit(draft)) setDraft(value);
  };
  return (
    <label className="player-bar__field">
      {label}
      <input
        {...rest}
        value={draft}
        onChange={event => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') commit();
          else if (event.key === 'Escape') setDraft(value);
        }}
      />
    </label>
  );
}

const EFFECT_KEYS = new Map<string, NoteEffect>(
  (Object.entries({
    h: 'hammer', s: 'slide', b: 'bend', v: 'vibrato', p: 'palmMute', l: 'letRing',
    n: 'harmonic', x: 'dead', g: 'ghost', a: 'accent', c: 'staccato'
  }) as [string, NoteEffect][])
);

/** Finds the beat a cursor points at, or null when the score has no such beat. */
function beatAt(score: alphaTab.model.Score, c: Cursor): alphaTab.model.Beat | null {
  return (
    score.tracks[c.track]?.staves[c.staff]?.bars[c.bar]?.voices[c.voice]?.beats[c.beat] ?? null
  );
}

function stringCount(score: alphaTab.model.Score, c: Cursor): number {
  return score.tracks[c.track]?.staves[c.staff]?.tuning.length ?? 6;
}

/**
 * Click-and-type tab editor. Every edit runs a core operation on a fresh copy of the
 * score and stores the resulting alphaTex, so undo is a list of texts and what is shown
 * is exactly what will be saved.
 */
export function EditorPage() {
  const { owner = '', song: songName = '' } = useParams();
  const slug = `${owner}/${songName}`;
  const navigate = useNavigate();
  const { theme } = useTheme();
  const draftKey = (commit: string) => `guithub-draft:${slug}:${commit}`;

  const mountRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [atApi, setAtApi] = useState<alphaTab.AlphaTabApi | null>(null);
  const [baseCommit, setBaseCommit] = useState('');
  const [history, setHistory] = useState<{ texts: string[]; index: number }>({ texts: [], index: 0 });
  const [score, setScore] = useState<alphaTab.model.Score | null>(null);
  const [trackIndex, setTrackIndex] = useState(0);
  const [cursor, setCursor] = useState<Cursor>({ track: 0, staff: 0, bar: 0, voice: 0, beat: 0, string: 1 });
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [newTrack, setNewTrack] = useState({ name: '', tuning: 0 });
  const midiStale = useRef(false);
  const digits = useRef<{ text: string; timer: number }>({ text: '', timer: 0 });

  const text = history.texts[history.index] ?? '';
  const dirty = history.index > 0;

  // Load the newest version (an old song is converted on the server first).
  useEffect(() => {
    let cancelled = false;
    api
      .openEditor(slug)
      .then(({ commit, atex }) => {
        if (cancelled) return;
        setBaseCommit(commit);
        setHistory({ texts: [atex], index: 0 });
        const saved = localStorage.getItem(draftKey(commit));
        if (saved && saved !== atex) setDraft(saved);
      })
      .catch(error => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : 'Could not open the editor.');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  // One alphaTab instance for the page.
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const instance = new alphaTab.AlphaTabApi(mount, {
      core: {
        engine: 'svg',
        logLevel: alphaTab.LogLevel.Error,
        fontDirectory: `${import.meta.env.BASE_URL}font/`,
        includeNoteBounds: true
      },
      display: { layoutMode: alphaTab.LayoutMode.Page, staveProfile: alphaTab.StaveProfile.Tab, scale: 1 },
      player: playerSettings
    });
    applyScoreTheme(instance.settings, theme);
    instance.updateSettings();
    setAtApi(instance);
    return () => {
      setAtApi(null);
      instance.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadError]);

  // Re-read the current text into a fresh model, shortly after the last change: a
  // render of a long song takes ~0.5 s, so typing several frets renders once.
  useEffect(() => {
    if (!text || !atApi) return;
    const timer = window.setTimeout(() => {
      const fresh = importAlphaTex(text);
      const last = fresh.tracks.length - 1;
      if (trackIndex > last) {
        // A track was removed (or an added one undone): show the last one instead.
        setTrackIndex(last);
        setCursor({ track: last, staff: 0, bar: 0, voice: 0, beat: 0, string: 1 });
        return;
      }
      setScore(fresh);
      atApi.renderScore(fresh, [trackIndex], { reuseViewport: true });
    }, history.index === 0 && !score ? 0 : RENDER_DELAY_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, atApi, trackIndex]);

  // Keep unsaved edits across a reload, and warn before leaving with them.
  useEffect(() => {
    if (!baseCommit) return;
    if (dirty) localStorage.setItem(draftKey(baseCommit), text);
    // Undoing every edit clears the draft; a fresh load (one text) must not, or the
    // draft from last time is gone before it can be restored.
    else if (history.texts.length > 1) localStorage.removeItem(draftKey(baseCommit));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, dirty, baseCommit]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Draw the cursor box around the selected beat once alphaTab has laid it out.
  const drawCursor = useCallback(() => {
    if (!atApi?.score) return setBox(null);
    const beat = beatAt(atApi.score, cursor);
    const bounds = beat ? atApi.renderer.boundsLookup?.findBeat(beat)?.visualBounds : null;
    setBox(bounds ? { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h } : null);
  }, [atApi, cursor]);
  useEffect(() => {
    if (!atApi) return;
    return atApi.renderFinished.on(drawCursor);
  }, [atApi, drawCursor]);
  useEffect(drawCursor, [drawCursor]);

  // Clicking a note selects it; clicking elsewhere in a beat selects the beat.
  useEffect(() => {
    if (!atApi) return;
    const position = (beat: alphaTab.model.Beat) => ({
      track: beat.voice.bar.staff.track.index,
      staff: beat.voice.bar.staff.index,
      bar: beat.voice.bar.index,
      voice: beat.voice.index,
      beat: beat.index
    });
    // Focus the surface so the next key press reaches the editor's shortcuts.
    const focus = () => surfaceRef.current?.focus({ preventScroll: true });
    const offNote = atApi.noteMouseDown.on(note => {
      setCursor({ ...position(note.beat), string: note.string });
      focus();
    });
    const offBeat = atApi.beatMouseDown.on(beat => {
      setCursor(c => ({ ...c, ...position(beat) }));
      focus();
    });
    return () => {
      offNote();
      offBeat();
    };
  }, [atApi]);

  const apply = useCallback(
    (op: Op, describe: string): boolean => {
      if (!text) return false;
      try {
        const copy = importAlphaTex(text);
        op(copy);
        const next = exportAlphaTex(copy);
        if (next === text) return true;
        // The server refuses text that reads back differently; say so now, not on save.
        if (exportAlphaTex(importAlphaTex(next)) !== next) {
          throw new EditError("alphaTab can't store that change without altering other parts of the song, so it wasn't made.");
        }
        setHistory(h => ({ texts: [...h.texts.slice(0, h.index + 1), next], index: h.index + 1 }));
        midiStale.current = true;
        setStatus(describe);
        return true;
      } catch (error) {
        setStatus(error instanceof EditError ? error.message : `Could not make that change: ${String(error)}`);
        return false;
      }
    },
    [text]
  );

  // alphaTab counts strings from the lowest; tab readers count from the top line.
  const shown = (string: number) => (score ? stringCount(score, cursor) : 6) - string + 1;

  const noteHere = (): alphaTab.model.Note | null =>
    (score && beatAt(score, cursor)?.notes.find(n => n.string === cursor.string)) ?? null;

  // Decided on the fresh copy, not the rendered score, which lags an edit by the render delay.
  const typeFret = (fret: number) =>
    apply(
      s =>
        beatAt(s, cursor)?.notes.some(n => n.string === cursor.string)
          ? setFret(s, cursor, fret)
          : addNote(s, cursor, fret),
      `Fret ${fret} on string ${shown(cursor.string)}`
    );

  const move = (delta: number) => {
    if (!score) return;
    const bars = score.tracks[cursor.track]?.staves[cursor.staff]?.bars ?? [];
    let { bar, beat } = cursor;
    beat += delta;
    while (bar >= 0 && bar < bars.length) {
      const count = bars[bar]?.voices[cursor.voice]?.beats.length ?? 0;
      if (beat >= 0 && beat < count) return setCursor(c => ({ ...c, bar, beat }));
      if (beat < 0) {
        bar -= 1;
        beat = (bars[bar]?.voices[cursor.voice]?.beats.length ?? 0) - 1;
      } else {
        bar += 1;
        beat = 0;
      }
    }
  };

  const undo = () => setHistory(h => ({ ...h, index: Math.max(0, h.index - 1) }));
  const redo = () => setHistory(h => ({ ...h, index: Math.min(h.texts.length - 1, h.index + 1) }));

  const beatHere = score ? beatAt(score, cursor) : null;
  const barCount = score?.masterBars.length ?? 0;
  const barPos = { track: cursor.track, staff: cursor.staff, bar: cursor.bar };

  const changeDuration = (duration: number) =>
    apply(s => setDuration(s, cursor, duration), `Made it a ${durationName(duration)}`);
  const addBeat = () => {
    if (apply(s => insertBeat(s, cursor), 'Added a rest after this beat')) {
      setCursor(c => ({ ...c, beat: c.beat + 1 }));
    }
  };
  const removeBeat = () => {
    if (apply(s => deleteBeat(s, cursor), 'Deleted beat')) {
      setCursor(c => ({ ...c, beat: Math.max(0, c.beat - 1) }));
    }
  };
  const addBar = (after: boolean) => {
    const at = cursor.bar + (after ? 1 : 0);
    if (apply(s => insertBar(s, at), `Inserted bar ${at + 1}`)) {
      setCursor(c => ({ ...c, bar: at, beat: 0 }));
    }
  };
  const removeBar = () => {
    if (apply(s => deleteBar(s, cursor.bar), `Deleted bar ${cursor.bar + 1}`)) {
      setCursor(c => ({ ...c, bar: Math.max(0, Math.min(c.bar, barCount - 2)), beat: 0 }));
    }
  };
  const copy = () => {
    if (!score) return;
    try {
      sessionStorage.setItem(CLIP_KEY, JSON.stringify(copyBar(score, barPos)));
      setStatus(`Copied bar ${cursor.bar + 1}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not copy that bar.');
    }
  };
  const paste = () => {
    const raw = sessionStorage.getItem(CLIP_KEY);
    if (!raw) return setStatus('Copy a bar first.');
    const clip = JSON.parse(raw) as BarClip;
    apply(s => pasteBar(s, barPos, clip), `Pasted into bar ${cursor.bar + 1}`);
  };

  const noteAtCursor = noteHere();
  const effectsHere: NoteEffect[] = score && noteAtCursor ? noteEffects(score, cursor) : [];
  // alphaTab bend values are quarter tones: 2 = half bend (1 semitone), 4 = full (2).
  const bendHere = Math.round((noteAtCursor?.maxBendPoint?.value ?? 0) / 2);
  const toggleEffect = (effect: NoteEffect) => {
    if (effect === 'bend') {
      const next = ((bendHere + 1) % 3) as 0 | 1 | 2;
      apply(s => setBend(s, cursor, next), ['Removed bend', 'Half bend', 'Full bend'][next]!);
    } else {
      const on = effectsHere.includes(effect);
      apply(s => toggleNoteEffect(s, cursor, effect), `${EFFECT_UI[effect].label} ${on ? 'off' : 'on'}`);
    }
  };

  const selectTrack = (index: number) => {
    setTrackIndex(index);
    setCursor({ track: index, staff: 0, bar: 0, voice: 0, beat: 0, string: 1 });
  };

  const barNo = cursor.bar + 1;
  const structure = score && cursor.bar < barCount ? barStructure(score, cursor.bar) : null;
  const changeTime = (value: string) => {
    const match = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(value);
    if (!match) {
      setStatus('Write the time signature like 4/4 or 7/8.');
      return false;
    }
    return apply(
      s => setTimeSignature(s, cursor.bar, Number(match[1]), Number(match[2])),
      `Time signature ${match[1]}/${match[2]} from bar ${barNo}`
    );
  };

  const trackHere = score?.tracks[cursor.track];
  const tuningHere = trackHere?.staves[0]?.tuning ?? [];
  const tuningPreset = TUNINGS.findIndex(t => t.notes.join() === tuningHere.join());
  const createTrack = () => {
    const { notes } = TUNINGS[newTrack.tuning]!;
    const index = score?.tracks.length ?? 0;
    const added = apply(
      s => addTrack(s, { name: newTrack.name, tuning: notes, program: programFor(notes) }),
      `Added the track ${newTrack.name.trim()}`
    );
    if (added) {
      setNewTrack(t => ({ ...t, name: '' }));
      selectTrack(index);
    }
  };
  const deleteTrack = () => {
    if (!trackHere || !window.confirm(`Remove the track "${trackHere.name}" and everything in it?`)) return;
    if (apply(s => removeTrack(s, cursor.track), `Removed the track ${trackHere.name}`)) {
      selectTrack(Math.max(0, cursor.track - 1));
    }
  };

  // The cursor can point past the shown score for one render delay (a just-added track).
  const fill = score?.tracks[cursor.track]?.staves[cursor.staff]?.bars[cursor.bar] ? barLength(score, barPos) : null;
  const fillWarning =
    fill && fill.actual !== fill.expected
      ? ` · bar is ${fill.actual > fill.expected ? 'too long' : 'too short'} for its time signature`
      : '';

  const onKeyDown = (event: React.KeyboardEvent) => {
    if ((event.target as HTMLElement).closest('input, textarea, select')) return;
    const mod = event.ctrlKey || event.metaKey;
    const strings = score ? stringCount(score, cursor) : 6;
    // Alt+1..7: whole note down to 64th. Checked before frets, which are plain digits.
    if (event.altKey && /^[1-7]$/.test(event.key)) {
      event.preventDefault();
      changeDuration(DURATIONS[Number(event.key) - 1]!);
      return;
    }
    if (/^\d$/.test(event.key) && !mod) {
      event.preventDefault();
      const d = digits.current;
      window.clearTimeout(d.timer);
      d.text += event.key;
      const commit = () => {
        const fret = Number(d.text);
        d.text = '';
        typeFret(fret);
      };
      // Two digits within half a second make 10-24; one digit commits after the pause.
      if (d.text.length === 2 || Number(d.text) > 2) commit();
      else d.timer = window.setTimeout(commit, SECOND_DIGIT_MS);
      return;
    }
    const handled = (() => {
      switch (true) {
        case mod && event.key.toLowerCase() === 'z' && event.shiftKey:
        case mod && event.key.toLowerCase() === 'y':
          redo();
          return true;
        case mod && event.key.toLowerCase() === 'z':
          undo();
          return true;
        case event.key === 'ArrowLeft':
          move(-1);
          return true;
        case event.key === 'ArrowRight':
          move(1);
          return true;
        case event.key === 'ArrowUp' && event.altKey:
        case event.key === 'ArrowDown' && event.altKey: {
          const to = cursor.string + (event.key === 'ArrowUp' ? 1 : -1);
          if (apply(s => setString(s, cursor, to), `Moved to string ${shown(to)}`)) {
            setCursor(c => ({ ...c, string: Math.min(strings, Math.max(1, to)) }));
          }
          return true;
        }
        case event.key === 'ArrowUp':
          setCursor(c => ({ ...c, string: Math.min(strings, c.string + 1) }));
          return true;
        case event.key === 'ArrowDown':
          setCursor(c => ({ ...c, string: Math.max(1, c.string - 1) }));
          return true;
        case (event.key === 'Delete' || event.key === 'Backspace') && mod:
          removeBeat();
          return true;
        case event.key === 'Delete' || event.key === 'Backspace':
          apply(s => deleteNote(s, cursor), 'Deleted note');
          return true;
        case event.key === '.':
          apply(s => toggleDot(s, cursor), 'Toggled dot');
          return true;
        case event.key === 'T' && event.shiftKey && !mod:
          toggleEffect('tie');
          return true;
        case !mod && !event.altKey && EFFECT_KEYS.has(event.key.toLowerCase()):
          toggleEffect(EFFECT_KEYS.get(event.key.toLowerCase())!);
          return true;
        case event.key.toLowerCase() === 't' && !mod:
          apply(s => toggleTriplet(s, cursor), 'Toggled triplet');
          return true;
        case event.key === 'Insert' || (event.key.toLowerCase() === 'i' && !mod):
          addBeat();
          return true;
        case mod && event.key.toLowerCase() === 'c' && !window.getSelection()?.toString():
          copy();
          return true;
        case mod && event.key.toLowerCase() === 'v':
          paste();
          return true;
        case event.key.toLowerCase() === 'r' && !mod:
          apply(s => setRest(s, cursor), 'Made a rest');
          return true;
        default:
          return false;
      }
    })();
    if (handled) event.preventDefault();
  };

  const save = async () => {
    setSaving(true);
    setStatus('');
    try {
      await api.saveEdit(slug, baseCommit, text, message);
      localStorage.removeItem(draftKey(baseCommit));
      setHistory({ texts: [text], index: 0 });
      navigate(`/${slug}`);
    } catch (error) {
      setStatus(
        error instanceof ApiError && error.status === 409
          ? `${error.message} Your edits are still here. Open the song in another tab to see what changed, then redo them on the newest version.`
          : error instanceof Error
            ? error.message
            : 'Could not save.'
      );
      setSaving(false);
    }
  };

  if (loadError) {
    return (
      <div className="container">
        <div className="error-banner">{loadError}</div>
        <Link to={`/${slug}`}>Back to the song</Link>
      </div>
    );
  }

  const tracks = score?.tracks ?? [];
  const here = noteHere();

  return (
    <div className="container container--wide editor" onKeyDown={onKeyDown}>
      <div className="page-header">
        <div>
          <div className="breadcrumb">
            <Link to={`/${owner}`}>{owner}</Link> / <Link to={`/${slug}`}>{score?.title || songName}</Link> / edit
          </div>
          <h1>Editing {score?.title || songName}</h1>
        </div>
        <div className="page-header__actions">
          <input
            aria-label="What did you change?"
            placeholder="What did you change?"
            value={message}
            maxLength={500}
            onChange={event => setMessage(event.target.value)}
          />
          <button type="button" className="btn btn--primary" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Saving…' : 'Save version'}
          </button>
          <Link
            className="btn"
            to={`/${slug}`}
            onClick={event => {
              if (dirty && !window.confirm('Discard your unsaved edits?')) event.preventDefault();
              else if (dirty) localStorage.removeItem(draftKey(baseCommit));
            }}
          >
            {dirty ? 'Discard' : 'Close'}
          </Link>
        </div>
      </div>

      {draft && (
        <div className="notice" role="status">
          You have unsaved edits from earlier.{' '}
          <button
            type="button"
            className="btn"
            onClick={() => {
              setHistory(h => ({ texts: [h.texts[0]!, draft], index: 1 }));
              setDraft(null);
            }}
          >
            Restore them
          </button>{' '}
          <button
            type="button"
            className="btn"
            onClick={() => {
              localStorage.removeItem(draftKey(baseCommit));
              setDraft(null);
            }}
          >
            Discard them
          </button>
        </div>
      )}

      {tracks.length > 1 && (
        <div className="tabs">
          {tracks.map(track => (
            <button
              key={track.index}
              className={`tab ${trackIndex === track.index ? 'tab--active' : ''}`}
              onClick={() => selectTrack(track.index)}
            >
              {track.name}
            </button>
          ))}
        </div>
      )}

      <div className="editor__toolbar" role="toolbar" aria-label="Edit">
        <button type="button" className="btn" onClick={undo} disabled={history.index === 0} title="Ctrl+Z">
          Undo
        </button>
        <button
          type="button"
          className="btn"
          onClick={redo}
          disabled={history.index >= history.texts.length - 1}
          title="Ctrl+Shift+Z"
        >
          Redo
        </button>
        <button type="button" className="btn" onClick={() => apply(s => deleteNote(s, cursor), 'Deleted note')} disabled={!here} title="Delete">
          Delete note
        </button>
        <button type="button" className="btn" onClick={() => apply(s => setRest(s, cursor), 'Made a rest')} title="R">
          Make rest
        </button>
        <label className="player-bar__field">
          Fret
          <input
            type="number"
            min={0}
            max={30}
            style={{ width: 64 }}
            value={here?.fret ?? ''}
            onChange={event => event.target.value !== '' && typeFret(Number(event.target.value))}
          />
        </label>
        <span className="editor__position" aria-live="polite">
          Bar {cursor.bar + 1} · beat {cursor.beat + 1} · string {shown(cursor.string)}
          {here ? ` · fret ${here.fret}` : ' · empty'}
          {fillWarning}
        </span>
      </div>
      <div className="editor__toolbar" role="toolbar" aria-label="Rhythm and bars">
        <label className="player-bar__field">
          Length
          <select
            value={beatHere?.duration ?? ''}
            onChange={event => changeDuration(Number(event.target.value))}
            disabled={!beatHere}
          >
            {DURATIONS.map((d, i) => (
              <option key={d} value={d}>
                {durationName(d)} (Alt+{i + 1})
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn"
          aria-pressed={(beatHere?.dots ?? 0) > 0}
          onClick={() => apply(s => toggleDot(s, cursor), 'Toggled dot')}
          title="."
        >
          Dotted
        </button>
        <button
          type="button"
          className="btn"
          aria-pressed={beatHere?.tupletNumerator === 3}
          onClick={() => apply(s => toggleTriplet(s, cursor), 'Toggled triplet')}
          title="T"
        >
          Triplet
        </button>
        <button type="button" className="btn" onClick={addBeat} title="I or Insert">
          Add beat
        </button>
        <button type="button" className="btn" onClick={removeBeat} title="Ctrl+Delete">
          Delete beat
        </button>
        <button type="button" className="btn" onClick={() => addBar(false)}>
          Insert bar before
        </button>
        <button type="button" className="btn" onClick={() => addBar(true)}>
          Insert bar after
        </button>
        <button type="button" className="btn" onClick={removeBar} disabled={barCount <= 1}>
          Delete bar
        </button>
        <button type="button" className="btn" onClick={copy} title="Ctrl+C">
          Copy bar
        </button>
        <button type="button" className="btn" onClick={paste} title="Ctrl+V">
          Paste bar
        </button>
      </div>
      <div className="editor__toolbar" role="toolbar" aria-label="Techniques">
        {NOTE_EFFECTS.map(effect => (
          <button
            key={effect}
            type="button"
            className="btn"
            disabled={!here}
            aria-pressed={effect === 'bend' ? bendHere > 0 : effectsHere.includes(effect)}
            onClick={() => toggleEffect(effect)}
            title={EFFECT_UI[effect].key}
          >
            {effect === 'bend' && bendHere > 0
              ? bendHere === 1
                ? 'Half bend'
                : 'Full bend'
              : EFFECT_UI[effect].label}
          </button>
        ))}
      </div>
      <div className="editor__toolbar" role="toolbar" aria-label={`Bar ${barNo}`}>
        <span className="editor__position">Bar {barNo}:</span>
        <CommitField
          label="Tempo"
          type="number"
          min={20}
          max={400}
          style={{ width: 72 }}
          title={cursor.bar > 0 ? "Clear it to drop this bar's own tempo change" : undefined}
          value={structure ? String(structure.tempo) : ''}
          onCommit={value =>
            apply(
              s => setTempo(s, cursor.bar, value.trim() === '' ? null : Number(value)),
              value.trim() === '' ? `Removed the tempo change at bar ${barNo}` : `Tempo ${value} from bar ${barNo}`
            )
          }
        />
        <CommitField
          label="Time"
          style={{ width: 56 }}
          value={structure ? `${structure.numerator}/${structure.denominator}` : ''}
          onCommit={changeTime}
        />
        <label className="player-bar__field">
          Key
          <select
            value={structure?.key ?? 0}
            disabled={!structure}
            onChange={event => {
              const key = Number(event.target.value);
              apply(s => setKey(s, cursor.bar, key), `Key of ${KEY_NAMES[key + 7]} major from bar ${barNo}`);
            }}
          >
            {KEY_NAMES.map((name, i) => (
              <option key={name} value={i - 7}>
                {name} major / {MINOR_NAMES[i]} minor
              </option>
            ))}
          </select>
        </label>
        <CommitField
          label="Section"
          placeholder="none"
          maxLength={MAX_SECTION_LENGTH}
          style={{ width: 120 }}
          value={structure?.section ?? ''}
          onCommit={value =>
            apply(
              s => setSection(s, cursor.bar, value.trim() || null),
              value.trim() ? `Section "${value.trim()}" at bar ${barNo}` : `Removed the section at bar ${barNo}`
            )
          }
        />
        <button
          type="button"
          className="btn"
          disabled={!structure}
          aria-pressed={structure?.repeatStart ?? false}
          onClick={() =>
            structure &&
            apply(
              s => setRepeat(s, cursor.bar, { start: !structure.repeatStart, end: structure.repeatEnd }),
              `Repeat start ${structure.repeatStart ? 'off' : 'on'} at bar ${barNo}`
            )
          }
        >
          Repeat start
        </button>
        <label className="player-bar__field">
          Repeat end
          <select
            value={structure?.repeatEnd ?? 0}
            disabled={!structure}
            onChange={event => {
              const end = Number(event.target.value);
              if (structure) {
                apply(
                  s => setRepeat(s, cursor.bar, { start: structure.repeatStart, end }),
                  end ? `Repeat end at bar ${barNo}, played ${end} times` : `Removed the repeat end at bar ${barNo}`
                );
              }
            }}
          >
            <option value={0}>none</option>
            {[...new Set([2, 3, 4, 5, 6, 7, 8, structure?.repeatEnd || 2])]
              .sort((a, b) => a - b)
              .map(n => (
                <option key={n} value={n}>
                  play {n}×
                </option>
              ))}
          </select>
        </label>
      </div>
      <div className="editor__toolbar" role="toolbar" aria-label="Track">
        <CommitField
          label="Track name"
          maxLength={MAX_TRACK_NAME_LENGTH}
          style={{ width: 140 }}
          value={trackHere?.name ?? ''}
          onCommit={value => apply(s => renameTrack(s, cursor.track, value), `Renamed the track to ${value.trim()}`)}
        />
        <label className="player-bar__field">
          Tuning
          <select
            value={tuningPreset}
            disabled={!trackHere || trackHere.isPercussion}
            onChange={event => {
              const preset = TUNINGS[Number(event.target.value)];
              if (preset) apply(s => setTuning(s, cursor.track, preset.notes), `Tuning: ${preset.name}`);
            }}
          >
            {tuningPreset < 0 && (
              <option value={-1}>{trackHere?.isPercussion ? 'drums' : tuningLabel(tuningHere)}</option>
            )}
            {TUNINGS.map((t, i) =>
              t.notes.length === tuningHere.length ? (
                <option key={t.name} value={i}>
                  {t.name} ({tuningLabel(t.notes)})
                </option>
              ) : null
            )}
          </select>
        </label>
        <button type="button" className="btn" onClick={deleteTrack} disabled={tracks.length <= 1}>
          Remove track
        </button>
        <span className="editor__position">New track:</span>
        <input
          aria-label="New track name"
          placeholder="Name"
          maxLength={MAX_TRACK_NAME_LENGTH}
          style={{ width: 120 }}
          value={newTrack.name}
          onChange={event => setNewTrack(t => ({ ...t, name: event.target.value }))}
          onKeyDown={event => {
            if (event.key === 'Enter' && newTrack.name.trim()) createTrack();
          }}
        />
        <select
          aria-label="New track tuning"
          value={newTrack.tuning}
          onChange={event => setNewTrack(t => ({ ...t, tuning: Number(event.target.value) }))}
        >
          {TUNINGS.map((t, i) => (
            <option key={t.name} value={i}>
              {t.name} ({tuningLabel(t.notes)})
            </option>
          ))}
        </select>
        <button type="button" className="btn" onClick={createTrack} disabled={!newTrack.name.trim()}>
          Add track
        </button>
      </div>
      <p className="editor__help">
        Click a note or beat. Type a fret number · ←/→ beat · ↑/↓ string · Alt+↑/↓ move the note to
        another string · Delete removes · R makes a rest · Alt+1–7 note length · . dot · T triplet ·
        I adds a beat · Ctrl+Delete deletes the beat · Ctrl+C / Ctrl+V copy and paste the bar ·
        Techniques: H hammer/pull · S slide · B bend (half, full, off) · V vibrato · P palm mute · L let
        ring · N harmonic · X dead · G ghost · A accent · C staccato · Shift+T tie ·
        Ctrl+Z / Ctrl+Shift+Z undo and redo. Bar and track fields apply on Enter or when you
        leave the field; tempo, time and key last until the next bar that changes them.
      </p>
      {status && <p className="editor__status" role="status">{status}</p>}

      <PlayerBar
        api={atApi}
        beforePlay={() => {
          // alphaTab regenerates MIDI only on load; after edits, rebuild it before playing.
          if (midiStale.current && atApi) {
            atApi.loadMidiForScore();
            midiStale.current = false;
          }
        }}
      />

      <div className="tab-viewer">
        {!score && <p className="tab-viewer__status">Loading…</p>}
        <div className="tab-viewer__surface" ref={surfaceRef} tabIndex={0} aria-label="Tab. Use the keyboard shortcuts above to edit.">
          <div ref={mountRef} className="tab-viewer__mount" />
          {box && (
            <div
              className="editor__cursor"
              style={{ left: box.x - 2, top: box.y - 2, width: box.w + 4, height: box.h + 4 }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
