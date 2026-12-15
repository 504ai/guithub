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
  copyRange,
  beatsInRange,
  clearRange,
  deleteRange,
  pasteClip,
  setRangeDuration,
  shiftFrets,
  toggleRangeDot,
  toggleRangeEffect,
  toggleRangeTriplet,
  type BeatPosition,
  type BeatRange,
  deleteBar,
  deleteBeat,
  durationName,
  insertBar,
  insertBeat,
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
  onlyVolumesDiffer,
  setTrackVolume,
  setProgram,
  setTuning
} from '@guithub/core';
import { ApiError, api } from '../api.js';
import { GM_INSTRUMENTS } from '../gm.js';
import { PlayerBar, playerSettings } from '../components/PlayerBar.js';
import { RailSection, ScoreLayout } from '../components/ScoreLayout.js';
import { Tool } from '../components/Tool.js';
import { Fretboard } from '../components/Fretboard.js';
import { StavesToggle } from '../components/StavesToggle.js';
import { Mixer, toPercent, useMixer } from '../components/Mixer.js';
import { applyStaves, canShowTab, useStaves } from '../staves.js';
import { applyScoreTheme, useTheme } from '../theme.js';

type Cursor = NotePosition;
type Op = (score: alphaTab.model.Score) => void;

/** Lets a burst of edits (fast typing, held arrow keys) start one render, not several. */
const RENDER_DELAY_MS = 30;
const CLIP_KEY = 'guithub-bar-clip';
const FRETBOARD_KEY = 'guithub_fretboard';

/** Name, tab symbol and shortcut for each technique. Shift+T is tie because T is triplet. */
const EFFECT_UI: Record<NoteEffect, { label: string; symbol: string; key: string }> = {
  hammer: { label: 'Hammer/pull', symbol: 'H', key: 'H' },
  slide: { label: 'Slide', symbol: '/', key: 'S' },
  bend: { label: 'Bend', symbol: '↗', key: 'B' },
  vibrato: { label: 'Vibrato', symbol: '∿', key: 'V' },
  palmMute: { label: 'Palm mute', symbol: 'P.M.', key: 'P' },
  letRing: { label: 'Let ring', symbol: 'l.r.', key: 'L' },
  harmonic: { label: 'Harmonic', symbol: '◇', key: 'N' },
  dead: { label: 'Dead note', symbol: '✕', key: 'X' },
  ghost: { label: 'Ghost note', symbol: '( )', key: 'G' },
  accent: { label: 'Accent', symbol: '>', key: 'A' },
  staccato: { label: 'Staccato', symbol: '•', key: 'C' },
  tie: { label: 'Tie', symbol: '‿', key: 'Shift+T' }
};
/** Note symbols in DURATIONS order: whole to 64th. */
const DURATION_SYMBOLS = ['𝅝', '𝅗𝅥', '♩', '♪', '𝅘𝅥𝅯', '𝅘𝅥𝅰', '𝅘𝅥𝅱'];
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
}: { label: React.ReactNode; value: string; onCommit: (value: string) => boolean } & Omit<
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
 * The y of each tab line at a beat (index = alphaTab string number, 1 = lowest). A tab
 * bar's bounds run from its top line to its bottom line, so this works on empty bars too.
 */
function stringLines(beat: alphaTab.rendering.BeatBounds): number[] {
  const strings = beat.beat.voice.bar.staff.tuning.length;
  const { y, h } = beat.barBounds.visualBounds;
  return Array.from({ length: strings + 1 }, (_, s) => y + ((strings - s) * h) / Math.max(1, strings - 1));
}

/** "Bars 3–5 · 12 beats selected" for the rail. */
function selectionText(beats: alphaTab.model.Beat[]): string {
  const bars = beats.map(b => b.voice.bar.index + 1);
  const first = Math.min(...bars);
  const last = Math.max(...bars);
  const where = first === last ? `Bar ${first}` : `Bars ${first}–${last}`;
  return `${where} · ${beats.length} beat${beats.length === 1 ? '' : 's'} selected`;
}

/** The beat part of a cursor or note position. */
function beatOf(p: BeatPosition): BeatPosition {
  return { track: p.track, staff: p.staff, bar: p.bar, voice: p.voice, beat: p.beat };
}
const sameBeat = (a: BeatPosition, b: BeatPosition) =>
  a.track === b.track && a.staff === b.staff && a.voice === b.voice && a.bar === b.bar && a.beat === b.beat;

/**
 * A beat's bounds on its tablature stave. With notation shown too, alphaTab registers the
 * beat once per stave, notation first, so the tab stave's bounds are the last ones.
 */
function tabBounds(api: alphaTab.AlphaTabApi, beat: alphaTab.model.Beat): alphaTab.rendering.BeatBounds | null {
  return api.renderer.boundsLookup?.findBeats(beat)?.at(-1) ?? null;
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
  const helpRef = useRef<HTMLDialogElement>(null);
  const [atApi, setAtApi] = useState<alphaTab.AlphaTabApi | null>(null);
  const [baseCommit, setBaseCommit] = useState('');
  const [history, setHistory] = useState<{ texts: string[]; index: number }>({ texts: [], index: 0 });
  const [score, setScore] = useState<alphaTab.model.Score | null>(null);
  const [trackIndex, setTrackIndex] = useState(0);
  const [staves, setStaves] = useStaves();
  // Each track's saved volume (0–16) as the mixer shows it. Kept apart from the score
  // object, which a volume-only change updates in place without a re-render.
  const [volumes, setVolumes] = useState<number[]>([]);
  // The volumes baked into the player's current MIDI. A fader moved since then plays
  // through alphaTab's per-track factor (new / baked) until the MIDI is rebuilt.
  const baked = useRef<number[]>([]);
  /** Plays the loaded score's volumes now, through the factors over the baked ones. */
  const playVolumes = (api: alphaTab.AlphaTabApi): void => {
    for (const track of api.score?.tracks ?? []) {
      const was = baked.current[track.index];
      if (was === undefined) continue;
      if (was > 0) api.changeTrackVolume([track], track.playbackInfo.volume / was);
      // A factor can't raise a track baked at 0; the next Play rebuilds the MIDI instead.
      else if (track.playbackInfo.volume > 0) midiStale.current = true;
    }
  };
  const [cursor, setCursor] = useState<Cursor>({ track: 0, staff: 0, bar: 0, voice: 0, beat: 0, string: 1 });
  // The fixed end of a selection; the cursor is the end that moves. Null: no selection.
  const [anchor, setAnchor] = useState<BeatPosition | null>(null);
  // The newest cursor, for alphaTab's mouse handlers, which are set up once per instance.
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState('');
  const [trackDialog, setTrackDialog] = useState(false);
  const [fretboard, setFretboard] = useState(() => localStorage.getItem(FRETBOARD_KEY) === '1');
  const toggleFretboard = () => {
    localStorage.setItem(FRETBOARD_KEY, fretboard ? '0' : '1');
    setFretboard(!fretboard);
  };
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [newTrack, setNewTrack] = useState({ name: '', tuning: 0 });
  const midiStale = useRef(false);
  // A new MIDI has the current volumes baked in, so every factor goes back to 1.
  useEffect(() => {
    if (!atApi) return;
    return atApi.midiLoad.on(() => {
      const tracks = atApi.score?.tracks ?? [];
      baked.current = tracks.map(t => t.playbackInfo.volume);
      atApi.changeTrackVolume(tracks, 1);
    });
  }, [atApi]);
  // Solo, mute and master volume; solo and mute start clean when the tracks change.
  const mixer = useMixer(atApi, score?.tracks.map(t => t.name).join('\n') ?? '');
  // `queued`: frets committed but not yet applied (they wait a frame for their overlay).
  const digits = useRef<{ text: string; timer: number; queued: number; flush: (() => void) | null }>({
    text: '',
    timer: 0,
    queued: 0,
    flush: null
  });

  const text = history.texts[history.index] ?? '';
  const dirty = history.index > 0;
  const textRef = useRef(text);
  textRef.current = text;
  const parsed = useRef<{ text: string; score: alphaTab.model.Score } | null>(null);
  const renderedText = useRef('');
  /** Frets typed but not yet rendered, drawn over the score where they will appear. */
  const [pending, setPending] = useState<{ x: number; y: number; w: number; h: number; label: string; bar: number }[]>([]);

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
      // Default follows each staff's own flags, which applyStaves sets from the Show choice.
      display: { layoutMode: alphaTab.LayoutMode.Page, staveProfile: alphaTab.StaveProfile.Default, scale: 1 },
      // Scrolling follows playback only while playing (PlayerBar's usePlaybackScroll).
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

  // A theme change only alters colours, so re-engrave the score already laid out, as
  // TabViewer does. Without this the notation keeps the old theme's colours.
  useEffect(() => {
    if (!atApi) return;
    applyScoreTheme(atApi.settings, theme);
    atApi.updateSettings();
    if (atApi.score) atApi.render();
  }, [theme, atApi]);

  // Render the current text. A long song takes ~1 s to lay out, so typed frets are drawn
  // straight away as `pending` overlays and the render replaces them.
  useEffect(() => {
    if (!text || !atApi) return;
    const timer = window.setTimeout(() => {
      // Only the track (or the Show choice) changed: draw from the score alphaTab already
      // has, as the song page does. renderScore with a new score object would reload the
      // MIDI and so stop playback.
      const current = atApi.score?.tracks[trackIndex];
      if (text === renderedText.current && current) {
        applyStaves(current.score, staves);
        atApi.renderTracks([current], { reuseViewport: true });
        return;
      }
      // apply already parsed this text to check it; reuse that instead of parsing again.
      const fresh = parsed.current?.text === text ? parsed.current.score : importAlphaTex(text);
      parsed.current = null;
      // Only track volumes changed (a fader, or undo/redo of one): nothing to draw, and a
      // new score would reload the MIDI and stop playback. Update the loaded score instead.
      if (atApi.score && onlyVolumesDiffer(atApi.score, fresh, renderedText.current)) {
        renderedText.current = text;
        fresh.tracks.forEach((t, i) => (atApi.score!.tracks[i]!.playbackInfo.volume = t.playbackInfo.volume));
        setVolumes(fresh.tracks.map(t => t.playbackInfo.volume));
        playVolumes(atApi);
        return;
      }
      renderedText.current = text;
      const last = fresh.tracks.length - 1;
      if (trackIndex > last) {
        // A track was removed (or an added one undone): show the last one instead.
        setTrackIndex(last);
        setCursor({ track: last, staff: 0, bar: 0, voice: 0, beat: 0, string: 1 });
        return;
      }
      setScore(fresh);
      setVolumes(fresh.tracks.map(t => t.playbackInfo.volume));
      // Undo can take away the bar or beat the cursor is on: move it to the nearest one left.
      setCursor(c => {
        const bars = fresh.tracks[c.track]?.staves[c.staff]?.bars ?? [];
        const bar = Math.max(0, Math.min(c.bar, bars.length - 1));
        const beats = bars[bar]?.voices[c.voice]?.beats.length ?? 1;
        const beat = bar < c.bar ? beats - 1 : Math.min(c.beat, beats - 1);
        return bar === c.bar && beat === c.beat ? c : { ...c, bar, beat };
      });
      // Only the drawn copy changes: edits re-read the text, so nothing here is saved.
      applyStaves(fresh, staves);
      atApi.renderScore(fresh, [trackIndex], { reuseViewport: true });
    }, history.index === 0 && !score ? 0 : RENDER_DELAY_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, atApi, trackIndex, staves]);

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

  // Draw the cursor on the selected string of the selected beat, as Guitar Pro does, once
  // alphaTab has laid it out.
  const drawCursor = useCallback(() => {
    if (!atApi?.score) return setBox(null);
    const beat = beatAt(atApi.score, cursor);
    const bounds = beat ? tabBounds(atApi, beat) : null;
    if (!bounds) return setBox(null);
    const note = bounds.notes?.find(n => n.note.string === cursor.string)?.noteHeadBounds;
    if (note) return setBox({ x: note.x, y: note.y, w: note.w, h: note.h });
    if (!beat!.voice.bar.staff.showTablature) {
      // Notation only, and nothing on this string yet: a narrow column over the beat.
      const { y, h } = bounds.barBounds.visualBounds;
      return setBox({ x: bounds.onNotesX - 5, y, w: 10, h });
    }
    const lines = stringLines(bounds);
    const y = lines[cursor.string];
    // The size of a one-digit fret, which is about a line gap tall and 0.6 of that wide.
    const h = Math.abs(lines[0]! - lines[1]!) + 1;
    const w = Math.round(h * 0.6);
    setBox(y === undefined ? null : { x: bounds.onNotesX - w / 2, y: y - h / 2, w, h });
  }, [atApi, cursor]);
  useEffect(() => {
    if (!atApi) return;
    // postRenderFinished, not renderFinished: the bounds lookup is only complete then.
    return atApi.postRenderFinished.on(drawCursor);
  }, [atApi, drawCursor]);
  // alphaTab swaps in each part of the new drawing later than postRenderFinished (when it
  // is on screen), and its own handler for this event does the swap; ours runs after it.
  // Dropping an overlay only then avoids flashing the old fret.
  useEffect(
    () =>
      atApi?.renderer.partialRenderFinished.on(part => {
        if (renderedText.current !== textRef.current) return;
        setPending(p => p.filter(o => o.bar < part.firstMasterBarIndex || o.bar > part.lastMasterBarIndex));
      }),
    [atApi]
  );
  useEffect(drawCursor, [drawCursor]);
  // Moving on ends a fret waiting for its second digit, so 2 → 2 types two 2s, not a 22.
  useEffect(() => digits.current.flush?.(), [cursor.track, cursor.staff, cursor.bar, cursor.beat, cursor.string]);

  // The playback line shows only while playing; the edit cursor only while not.
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!atApi) return;
    let played: alphaTab.model.Beat | null = null;
    const offBeat = atApi.playedBeatChanged.on(beat => {
      played = beat;
    });
    const offState = atApi.playerStateChanged.on(e => {
      const on = e.state === alphaTab.synth.PlayerState.Playing;
      setPlaying(on);
      // Pausing leaves the cursor on the beat that was playing, so Play resumes there.
      // Stop leaves the cursor where it was.
      const beat = played;
      if (!on && !e.stopped && beat) {
        setCursor(c =>
          beat.voice.bar.staff.track.index !== c.track
            ? c
            : { ...c, staff: beat.voice.bar.staff.index, bar: beat.voice.bar.index, voice: beat.voice.index, beat: beat.index }
        );
      }
    });
    return () => {
      offBeat();
      offState();
    };
  }, [atApi]);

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
    // Clicking between notes picks the string line nearest the mouse.
    let mouseY = NaN;
    const mount = mountRef.current;
    // Shift+click extends the selection from the cursor; a drag selects from where it began.
    let shift = false;
    let dragFrom: BeatPosition | null = null;
    const track = (event: MouseEvent) => {
      if (mount) mouseY = event.clientY - mount.getBoundingClientRect().top;
      shift = event.shiftKey;
    };
    mount?.addEventListener('mousedown', track, true);
    const offBeat = atApi.beatMouseDown.on(beat => {
      // Only a click on the tab stave says which string; on the notation keep the string.
      const bounds = beat.voice.bar.staff.showTablature ? tabBounds(atApi, beat) : null;
      const bar = bounds?.barBounds.visualBounds;
      const onTab = bar && mouseY >= bar.y - bar.h / 4 && mouseY <= bar.y + bar.h * 1.25;
      const lines = bounds && onTab ? stringLines(bounds) : null;
      let string: number | undefined;
      lines?.forEach((y, s) => {
        if (s > 0 && (string === undefined || Math.abs(y - mouseY) < Math.abs(lines[string]! - mouseY))) string = s;
      });
      const at = position(beat);
      // Read now: the cursor is about to move to the clicked beat.
      const from = beatOf(cursorRef.current);
      if (shift) setAnchor(a => a ?? from);
      else setAnchor(null);
      dragFrom = shift ? null : at;
      setCursor(c => ({ ...c, ...at, ...(string !== undefined && { string }) }));
      focus();
    });
    // alphaTab sends beatMouseMove only while the button is down.
    const offMove = atApi.beatMouseMove.on(beat => {
      const start = dragFrom;
      const at = position(beat);
      if (!start || sameBeat(start, at) || at.track !== start.track || at.voice !== start.voice) return;
      setAnchor(start);
      setCursor(c => ({ ...c, ...at }));
    });
    const offUp = atApi.beatMouseUp.on(() => {
      dragFrom = null;
    });
    return () => {
      mount?.removeEventListener('mousedown', track, true);
      offNote();
      offBeat();
      offMove();
      offUp();
    };
  }, [atApi]);

  // The selection, if the cursor has moved away from the anchor on the same voice.
  const range: BeatRange | null =
    anchor && anchor.track === cursor.track && anchor.staff === cursor.staff && anchor.voice === cursor.voice && !sameBeat(anchor, cursor)
      ? { from: anchor, to: beatOf(cursor) }
      : null;
  const rangeKey = range ? JSON.stringify(range) : '';
  // alphaTab draws it as its playback-range highlight (without setting a playback range),
  // again after each render, which clears it.
  useEffect(() => {
    if (!atApi) return;
    const draw = () => {
      const at = (p: BeatPosition) => atApi.score?.tracks[p.track]?.staves[p.staff]?.bars[p.bar]?.voices[p.voice]?.beats[p.beat];
      const ends = range ? [at(range.from), at(range.to)] : [];
      if (ends[0] && ends[1]) atApi.highlightPlaybackRange(ends[0], ends[1]);
      else atApi.clearPlaybackRangeHighlight();
    };
    draw();
    return atApi.postRenderFinished.on(draw);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atApi, rangeKey]);

  // Reads the newest text through a ref: a typed fret is applied a frame after the key
  // press (so its overlay paints first), possibly before React has re-rendered.
  const apply = useCallback(
    (op: Op, describe: string): boolean => {
      const text = textRef.current;
      if (!text) return false;
      try {
        const copy = importAlphaTex(text);
        op(copy);
        const next = exportAlphaTex(copy);
        if (next === text) return true;
        // The server refuses text that reads back differently; say so now, not on save.
        const reread = importAlphaTex(next);
        if (exportAlphaTex(reread) !== next) {
          throw new EditError("alphaTab can't store that change without altering other parts of the song, so it wasn't made.");
        }
        parsed.current = { text: next, score: reread };
        textRef.current = next;
        setHistory(h => ({ texts: [...h.texts.slice(0, h.index + 1), next], index: h.index + 1 }));
        midiStale.current = true;
        setStatus(describe);
        return true;
      } catch (error) {
        setStatus(error instanceof EditError ? error.message : `Could not make that change: ${String(error)}`);
        return false;
      }
    },
    []
  );

  // alphaTab counts strings from the lowest; tab readers count from the top line.
  const shown = (string: number) => (score ? stringCount(score, cursor) : 6) - string + 1;

  const noteHere = (): alphaTab.model.Note | null =>
    (score && beatAt(score, cursor)?.notes.find(n => n.string === cursor.string)) ?? null;

  // Decided on the fresh copy, not the rendered score, which lags an edit by the render delay.
  const typeFret = (fret: number, at: Cursor = cursor) =>
    apply(
      s => (beatAt(s, at)?.notes.some(n => n.string === at.string) ? setFret(s, at, fret) : addNote(s, at, fret)),
      `Fret ${fret} on string ${shown(at.string)}`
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

  // The selection's beats (null if there is none, or it no longer fits the song).
  const selected = (() => {
    if (!score || !range) return null;
    try {
      return beatsInRange(score, range);
    } catch {
      return null;
    }
  })();
  const sel = selected ? range : null;
  const beatsWord = (n: number) => `${n} beat${n === 1 ? '' : 's'}`;
  const selectionStart = (r: BeatRange): BeatPosition =>
    r.from.bar < r.to.bar || (r.from.bar === r.to.bar && r.from.beat <= r.to.beat) ? r.from : r.to;

  const changeDuration = (duration: number) =>
    sel
      ? apply(s => setRangeDuration(s, sel, duration), `Made ${beatsWord(selected!.length)} ${durationName(duration)}s`)
      : apply(s => setDuration(s, cursor, duration), `Made it a ${durationName(duration)}`);
  const clearNotes = (single: () => void) =>
    sel ? apply(s => clearRange(s, sel), `Cleared ${beatsWord(selected!.length)}`) : single();
  const toggleDotted = () =>
    sel ? apply(s => toggleRangeDot(s, sel), 'Toggled dots') : apply(s => toggleDot(s, cursor), 'Toggled dot');
  const toggleTriplets = () =>
    sel
      ? apply(s => toggleRangeTriplet(s, sel), 'Toggled triplets')
      : apply(s => toggleTriplet(s, cursor), 'Toggled triplet');
  /** Ctrl+↑/↓: every fret in the selection, or the note under the cursor, up or down one. */
  const nudgeFrets = (delta: 1 | -1) => {
    const word = delta > 0 ? 'up' : 'down';
    if (sel) apply(s => shiftFrets(s, sel, delta), `Moved the frets ${word}`);
    else {
      const note = noteHere();
      if (note) apply(s => setFret(s, cursor, note.fret + delta), `Fret ${note.fret + delta} on string ${shown(cursor.string)}`);
    }
  };
  const addBeat = () => {
    if (apply(s => insertBeat(s, cursor), 'Added a rest after this beat')) {
      setCursor(c => ({ ...c, beat: c.beat + 1 }));
    }
  };
  const removeBeat = () => {
    if (sel) {
      const start = selectionStart(sel);
      if (apply(s => deleteRange(s, sel), `Deleted ${beatsWord(selected!.length)}`)) {
        setAnchor(null);
        setCursor(c => ({ ...c, ...start, beat: Math.max(0, start.beat - 1) }));
      }
      return;
    }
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
  // With a selection, copies it; without one, the cursor's bar.
  const copy = () => {
    if (!score) return;
    try {
      const clip = sel ? copyRange(score, sel) : copyBar(score, barPos);
      sessionStorage.setItem(CLIP_KEY, JSON.stringify(clip));
      const bars = new Set(selected?.map(b => b.voice.bar.index)).size;
      setStatus(
        !sel ? `Copied bar ${cursor.bar + 1}` : clip.beats ? `Copied ${beatsWord(selected!.length)}` : `Copied ${bars} bar${bars === 1 ? '' : 's'}`
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not copy that.');
    }
  };
  // Bars paste over bars from the cursor's bar; beats are inserted before the cursor.
  const paste = () => {
    const raw = sessionStorage.getItem(CLIP_KEY);
    if (!raw) return setStatus('Copy a bar or a selection first.');
    const clip = JSON.parse(raw) as BarClip;
    const at = beatOf(cursor);
    if (apply(s => pasteClip(s, clip.beats ? at : { ...at, voice: 0, beat: 0 }, clip), clip.beats ? `Pasted before beat ${cursor.beat + 1}` : `Pasted into bar ${cursor.bar + 1}`)) {
      setAnchor(null);
    }
  };

  const noteAtCursor = noteHere();
  const effectsHere: NoteEffect[] = score && noteAtCursor ? noteEffects(score, cursor) : [];
  // alphaTab bend values are quarter tones: 2 = half bend (1 semitone), 4 = full (2).
  const bendHere = Math.round((noteAtCursor?.maxBendPoint?.value ?? 0) / 2);
  const toggleEffect = (effect: NoteEffect) => {
    // A selection takes the effect on or off as a whole (a bend is a full bend or none).
    if (sel) apply(s => toggleRangeEffect(s, sel, effect), `${EFFECT_UI[effect].label} on the selection`);
    else if (effect === 'bend') {
      const next = ((bendHere + 1) % 3) as 0 | 1 | 2;
      apply(s => setBend(s, cursor, next), ['Removed bend', 'Half bend', 'Full bend'][next]!);
    } else {
      const on = effectsHere.includes(effect);
      apply(s => toggleNoteEffect(s, cursor, effect), `${EFFECT_UI[effect].label} ${on ? 'off' : 'on'}`);
    }
  };

  const selectTrack = (index: number) => {
    setAnchor(null);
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
  const saveTrack = (draft: TrackDraft): boolean => {
    if (!trackHere) return false;
    const before = trackHere.staves[0]!.tuning;
    const retuned = draft.tuning.join() !== before.join();
    const saved = apply(s => {
      renameTrack(s, cursor.track, draft.name);
      if (trackHere.isPercussion) return;
      setProgram(s, cursor.track, draft.program);
      if (retuned) setTuning(s, cursor.track, draft.tuning);
    }, `Track settings: ${draft.name.trim()}`);
    // Notes keep their string counted from the top, so the cursor shifts with them.
    const shift = draft.tuning.length - before.length;
    if (saved && shift) setCursor(c => ({ ...c, string: Math.min(draft.tuning.length, Math.max(1, c.string + shift)) }));
    return saved;
  };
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

  const cursorStaff = score?.tracks[cursor.track]?.staves[cursor.staff];
  const tabPossible = !cursorStaff || canShowTab(cursorStaff);
  const tabShown = staves.tab && tabPossible;

  const stepRight = () => {
    // Past the song's last beat, as in Guitar Pro: after a note, a new beat of its
    // length (a new bar once this one is full); after an empty beat, a new bar.
    // Decided on the newest text (the drawn score lags), counting a fret still being typed.
    const fresh = cursor.bar >= barCount - 1 && textRef.current ? importAlphaTex(textRef.current) : null;
    const last = fresh && cursor.bar === fresh.masterBars.length - 1 ? beatAt(fresh, cursor) : null;
    if (last && last.index === last.voice.beats.length - 1) {
      const { actual, expected } = barLength(fresh!, barPos);
      if ((last.notes.length > 0 || digits.current.text || digits.current.queued) && actual < expected) addBeat();
      else {
        // The new bar's beat takes the last beat's length, as a new beat does.
        const at = cursor.bar + 1;
        const pos = { ...cursor, bar: at, beat: 0 };
        const op: Op = s => {
          insertBar(s, at);
          setDuration(s, pos, last.duration);
        };
        if (apply(op, `Inserted bar ${at + 1}`)) setCursor(c => ({ ...c, bar: at, beat: 0 }));
      }
    } else move(1);
  };
  /** A fretboard click: that note on the cursor's beat; a right-click also moves on. */
  const enterFromFretboard = (string: number, fret: number, advance: boolean) => {
    setAnchor(null);
    setCursor(c => ({ ...c, string }));
    if (typeFret(fret, { ...cursor, string }) && advance) stepRight();
    surfaceRef.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if ((event.target as HTMLElement).closest('input, textarea, select, dialog')) return;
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
      // Show the fret now; the real render takes about a second on a long song.
      // The overlay is a fret number on the tab line; with tab hidden the render alone shows it.
      const at = tabShown ? box : null;
      const label = d.text;
      if (at) setPending(p => [...p.filter(o => o.x !== at.x || o.y !== at.y), { ...at, label, bar: cursor.bar }]);
      const commit = () => {
        window.clearTimeout(d.timer);
        d.flush = null;
        const fret = Number(d.text);
        d.text = '';
        d.queued += 1;
        // A frame later, so the overlay paints before the edit's ~0.2 s of work.
        requestAnimationFrame(() =>
          window.setTimeout(() => {
            d.queued -= 1;
            typeFret(fret);
            // Refused (or no change): nothing will render, so drop the overlay now.
            if (renderedText.current === textRef.current) setPending([]);
          })
        );
      };
      // Two digits within half a second make 10-24; one digit commits after the pause.
      if (d.text.length === 2 || Number(d.text) > 2) commit();
      else {
        d.timer = window.setTimeout(commit, SECOND_DIGIT_MS);
        d.flush = commit;
      }
      return;
    }
    const handled = (() => {
      switch (true) {
        case event.key === '?':
          helpRef.current?.showModal();
          return true;
        case mod && event.key.toLowerCase() === 'z' && event.shiftKey:
        case mod && event.key.toLowerCase() === 'y':
          redo();
          return true;
        case mod && event.key.toLowerCase() === 'z':
          undo();
          return true;
        case event.key === 'Escape' && anchor !== null:
          setAnchor(null);
          return true;
        // Shift+arrows grow or shrink the selection from where it started.
        case (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.shiftKey: {
          const from = beatOf(cursor);
          setAnchor(a => a ?? from);
          move(event.key === 'ArrowLeft' ? -1 : 1);
          return true;
        }
        case event.key === 'ArrowLeft':
          setAnchor(null);
          move(-1);
          return true;
        case event.key === 'ArrowRight':
          setAnchor(null);
          stepRight();
          return true;
        case (event.key === 'ArrowUp' || event.key === 'ArrowDown') && mod:
          nudgeFrets(event.key === 'ArrowUp' ? 1 : -1);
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
          clearNotes(() => apply(s => deleteNote(s, cursor), 'Deleted note'));
          return true;
        case event.key === '.':
          toggleDotted();
          return true;
        case event.key === 'T' && event.shiftKey && !mod:
          toggleEffect('tie');
          return true;
        case !mod && !event.altKey && EFFECT_KEYS.has(event.key.toLowerCase()):
          toggleEffect(EFFECT_KEYS.get(event.key.toLowerCase())!);
          return true;
        case event.key.toLowerCase() === 't' && !mod:
          toggleTriplets();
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
          clearNotes(() => apply(s => setRest(s, cursor), 'Made a rest'));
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
    <div className={`editor ${playing ? 'editor--playing' : ''}`} onKeyDown={onKeyDown}>
      <ScoreLayout
        crumbs={
          <>
            <Link to={`/${owner}`}>{owner}</Link> / <Link to={`/${slug}`}>{score?.title || songName}</Link> / edit
          </>
        }
        title={`Editing ${score?.title || songName}`}
        controls={
          <PlayerBar
            api={atApi}
            beforePlay={() => {
              // alphaTab regenerates MIDI only on load; after edits, rebuild it before playing.
              if (midiStale.current && atApi) {
                atApi.loadMidiForScore();
                midiStale.current = false;
              }
              // Play from the cursor, as Guitar Pro does.
              const beat = atApi?.score ? beatAt(atApi.score, cursor) : null;
              const start = beat ? atApi?.tickCache?.getBeatStart(beat) : undefined;
              if (atApi && start !== undefined) atApi.tickPosition = start;
            }}
          />
        }
        actions={
          <>
            <input
              className="editor__message"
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
          </>
        }
        toolbar={
          <div className="editor__tools">
            <div className="editor__toolbar" role="toolbar" aria-label="Notes and rhythm">
              <Tool name="Undo" keys="Ctrl+Z" onClick={undo} disabled={history.index === 0}>↶</Tool>
              <Tool name="Redo" keys="Ctrl+Shift+Z" onClick={redo} disabled={history.index >= history.texts.length - 1}>↷</Tool>
              <span className="editor__sep" />
              <input
                className="editor__fret"
                aria-label="Fret"
                title="Fret (type a number)"
                placeholder="fret"
                type="number"
                min={0}
                max={30}
                value={here?.fret ?? ''}
                onChange={event => event.target.value !== '' && typeFret(Number(event.target.value))}
              />
              <Tool name={sel ? 'Clear the selected notes' : 'Delete note'} keys="Delete" onClick={() => clearNotes(() => apply(s => deleteNote(s, cursor), 'Deleted note'))} disabled={!here && !sel}>⌫</Tool>
              <Tool name={sel ? 'Make the selection rests' : 'Make rest'} keys="R" className="music" onClick={() => clearNotes(() => apply(s => setRest(s, cursor), 'Made a rest'))}>𝄽</Tool>
              <span className="editor__sep" />
              {DURATIONS.map((d, i) => (
                <Tool
                  key={d}
                  name={durationName(d)[0]!.toUpperCase() + durationName(d).slice(1)}
                  keys={`Alt+${i + 1}`}
                  className="music"
                  aria-pressed={beatHere?.duration === d}
                  disabled={!beatHere}
                  onClick={() => changeDuration(d)}
                >
                  {DURATION_SYMBOLS[i]}
                </Tool>
              ))}
              <Tool name="Dotted" keys="." className="music" aria-pressed={(beatHere?.dots ?? 0) > 0} onClick={toggleDotted}>♩.</Tool>
              <Tool name="Triplet" keys="T" className="music" aria-pressed={beatHere?.tupletNumerator === 3} onClick={toggleTriplets}>♪³</Tool>
              <span className="editor__sep" />
              <Tool name="Add beat after this one" keys="I or Insert" className="music" onClick={addBeat}>+♩</Tool>
              <Tool name={sel ? 'Delete the selected beats' : 'Delete beat'} keys="Ctrl+Delete" className="music" onClick={removeBeat}>−♩</Tool>
              <Tool name="Insert bar before" onClick={() => addBar(false)}>+▯</Tool>
              <Tool name="Insert bar after" onClick={() => addBar(true)}>▯+</Tool>
              <Tool name="Delete bar" onClick={removeBar} disabled={barCount <= 1}>−▯</Tool>
              <Tool name={sel ? 'Copy the selection' : 'Copy bar'} keys="Ctrl+C" onClick={copy}>⧉</Tool>
              <Tool name="Paste" keys="Ctrl+V" onClick={paste}>⎘</Tool>
              <span className="editor__sep" />
            </div>
            <div className="editor__toolbar" role="toolbar" aria-label="Techniques">
              {NOTE_EFFECTS.map(effect => (
                <Tool
                  key={effect}
                  name={
                    effect === 'bend' && bendHere > 0
                      ? `${bendHere === 1 ? 'Half' : 'Full'} bend (press again for ${bendHere === 1 ? 'full' : 'none'})`
                      : EFFECT_UI[effect].label
                  }
                  keys={EFFECT_UI[effect].key}
                  disabled={!here && !sel}
                  aria-pressed={!sel && (effect === 'bend' ? bendHere > 0 : effectsHere.includes(effect))}
                  onClick={() => toggleEffect(effect)}
                >
                  {EFFECT_UI[effect].symbol}
                  {effect === 'bend' && bendHere > 0 && (bendHere === 1 ? '½' : '1')}
                </Tool>
              ))}
            </div>
            <Tool name="Fretboard" className="editor__help-button" aria-pressed={fretboard} onClick={toggleFretboard}>
              ╫
            </Tool>
            <Tool name="Keyboard shortcuts" keys="?" onClick={() => helpRef.current?.showModal()}>
              ?
            </Tool>
            {fretboard && cursorStaff && !trackHere?.isPercussion && (
              <Fretboard
                tuning={cursorStaff.tuning}
                notes={beatHere?.notes ?? []}
                cursorString={cursor.string}
                onEnter={enterFromFretboard}
              />
            )}
          </div>
        }
        left={
          <>
            <StavesToggle staves={staves} onChange={setStaves} tabUnavailable={!tabPossible} />
            <Mixer
              tracks={tracks}
              mixer={mixer}
              volumes={volumes}
              onVolumeInput={(index, volume) => {
                const track = atApi?.score?.tracks[index];
                const was = baked.current[index];
                if (atApi && track && was) atApi.changeTrackVolume([track], volume / was);
              }}
              onVolumeCommit={(index, volume) => {
                const name = tracks[index]?.name ?? `Track ${index + 1}`;
                setVolumes(v => v.map((old, i) => (i === index ? volume : old)));
                if (!apply(s => setTrackVolume(s, index, volume), `Set ${name} volume to ${toPercent(volume)} %`)) {
                  setVolumes(score?.tracks.map(t => t.playbackInfo.volume) ?? []);
                  if (atApi) playVolumes(atApi);
                }
              }}
            />
          </>
        }
        right={
          <div className="inspector">
            <p className="inspector__position" aria-live="polite">
              {selected ? (
                selectionText(selected)
              ) : (
                <>
                  Bar {cursor.bar + 1} · beat {cursor.beat + 1} · string {shown(cursor.string)}
                  {here ? ` · fret ${here.fret}` : ' · empty'}
                  {fillWarning}
                </>
              )}
            </p>
            {status && <p className="inspector__status" role="status">{status}</p>}

            <RailSection title={`Bar ${barNo}`}>
              <div role="group" aria-label={`Bar ${barNo}`} className="inspector__fields">
                <CommitField
                  label={<span className="inspector__label">Tempo</span>}
                  aria-label={`Tempo from bar ${barNo}`}
                  type="number"
                  min={20}
                  max={400}
                  title={cursor.bar > 0 ? "Tempo. Clear it to drop this bar's own tempo change" : 'Tempo'}
                  value={structure ? String(structure.tempo) : ''}
                  onCommit={value =>
                    apply(
                      s => setTempo(s, cursor.bar, value.trim() === '' ? null : Number(value)),
                      value.trim() === '' ? `Removed the tempo change at bar ${barNo}` : `Tempo ${value} from bar ${barNo}`
                    )
                  }
                />
                <CommitField
                  label={<span className="inspector__label">Time</span>}
                  aria-label={`Time signature from bar ${barNo}`}
                  title="Time signature, like 4/4 or 7/8"
                  value={structure ? `${structure.numerator}/${structure.denominator}` : ''}
                  onCommit={changeTime}
                />
                <label className="player-bar__field">
                  <span className="inspector__label">Key</span>
                  <select
                    aria-label={`Key from bar ${barNo}`}
                    title="Key signature"
                    value={structure?.key ?? 0}
                    disabled={!structure}
                    onChange={event => {
                      const key = Number(event.target.value);
                      apply(s => setKey(s, cursor.bar, key), `Key of ${KEY_NAMES[key + 7]} major from bar ${barNo}`);
                    }}
                  >
                    {KEY_NAMES.map((name, i) => (
                      <option key={name} value={i - 7}>
                        {i === 7 ? '♮' : i < 7 ? `${7 - i}♭` : `${i - 7}♯`} {name} / {MINOR_NAMES[i]}m
                      </option>
                    ))}
                  </select>
                </label>
                <CommitField
                  label={<span className="inspector__label">Section</span>}
                  aria-label={`Section name at bar ${barNo}`}
                  title="Section name (empty for none)"
                  placeholder="none"
                  maxLength={MAX_SECTION_LENGTH}
                  value={structure?.section ?? ''}
                  onCommit={value =>
                    apply(
                      s => setSection(s, cursor.bar, value.trim() || null),
                      value.trim() ? `Section "${value.trim()}" at bar ${barNo}` : `Removed the section at bar ${barNo}`
                    )
                  }
                />
                <div className="player-bar__field">
                  <span className="inspector__label">Repeat</span>
                  <span className="inspector__inline">
                    <Tool
                      name="Repeat start"
                      className="music"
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
                      𝄆
                    </Tool>
                    <label className="inspector__inline" title="Repeat end: how many times the section plays">
                      <span className="music" aria-hidden>𝄇</span>
                      <select
                        aria-label={`Repeat end at bar ${barNo}`}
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
                        <option value={0}>–</option>
                        {[...new Set([2, 3, 4, 5, 6, 7, 8, structure?.repeatEnd || 2])]
                          .sort((a, b) => a - b)
                          .map(n => (
                            <option key={n} value={n}>
                              ×{n}
                            </option>
                          ))}
                      </select>
                    </label>
                  </span>
                </div>
              </div>
            </RailSection>

            <RailSection title="Track">
              {tracks.length > 1 && (
                <div className="rail-list inspector__tracks">
                  {tracks.map(track => (
                    <button
                      key={track.index}
                      className={`rail-item ${trackIndex === track.index ? 'rail-item--active' : ''}`}
                      aria-pressed={trackIndex === track.index}
                      onClick={() => selectTrack(track.index)}
                    >
                      <span className="rail-item__name">{track.name}</span>
                    </button>
                  ))}
                </div>
              )}
              <div role="group" aria-label="Track" className="inspector__fields">
                <button type="button" className="btn btn--small" onClick={() => setTrackDialog(true)} disabled={!trackHere}>
                  Track settings…
                </button>
                <button type="button" className="btn btn--small inspector__remove" onClick={deleteTrack} disabled={tracks.length <= 1}>
                  Remove this track
                </button>
              </div>
            </RailSection>

            <RailSection title="Add a track">
              <div role="group" aria-label="Add a track" className="inspector__fields">
                <label className="player-bar__field">
                  <span className="inspector__label">Name</span>
                  <input
                    aria-label="New track name"
                    placeholder="new track"
                    maxLength={MAX_TRACK_NAME_LENGTH}
                    value={newTrack.name}
                    onChange={event => setNewTrack(t => ({ ...t, name: event.target.value }))}
                    onKeyDown={event => {
                      if (event.key === 'Enter' && newTrack.name.trim()) createTrack();
                    }}
                  />
                </label>
                <label className="player-bar__field">
                  <span className="inspector__label">Tuning</span>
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
                </label>
                <button type="button" className="btn btn--small" onClick={createTrack} disabled={!newTrack.name.trim()}>
                  Add track
                </button>
              </div>
            </RailSection>
          </div>
        }
      >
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

        <div className="tab-viewer">
          {!score && <p className="tab-viewer__status">Loading…</p>}
          <div className="tab-viewer__surface" ref={surfaceRef} tabIndex={0} aria-label="Tab. Press ? for the keyboard shortcuts.">
            <div ref={mountRef} className="tab-viewer__mount" />
            <div className="tab-viewer__overlays">
              {pending.map(o => (
                <div key={`${o.x},${o.y}`} className="editor__pending" style={{ left: o.x + o.w / 2, top: o.y + o.h / 2, minWidth: o.w, minHeight: o.h }}>
                  {o.label}
                </div>
              ))}
              {box && (
                <div
                  className="editor__cursor"
                  style={{ left: box.x - 2, top: box.y - 2, width: box.w + 4, height: box.h + 4 }}
                />
              )}
            </div>
          </div>
        </div>
      </ScoreLayout>

      <ShortcutsDialog dialogRef={helpRef} onClose={() => surfaceRef.current?.focus()} />
      {trackDialog && trackHere && (
        <TrackDialog
          key={cursor.track}
          track={trackHere}
          status={status}
          onSave={saveTrack}
          onClose={() => {
            setTrackDialog(false);
            surfaceRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

const SHORTCUTS: readonly { title: string; keys: readonly [string, string][] }[] = [
  {
    title: 'Notes',
    keys: [
      ['0–24', 'Type a fret on the string under the cursor'],
      ['← →', 'Previous or next beat; → at the end adds a beat, then a bar'],
      ['Shift+← Shift+→', 'Select beats (or Shift+click, or drag)'],
      ['Esc', 'Clear the selection'],
      ['Ctrl+↑ Ctrl+↓', 'Fret up or down (every note in the selection)'],
      ['↑ ↓', 'String above or below'],
      ['Alt+↑ Alt+↓', 'Move the note to another string'],
      ['Delete', 'Remove the note'],
      ['R', 'Make the beat a rest'],
      ['Click', 'On the fretboard: add that note to the beat (click more for a chord)'],
      ['Right-click', 'On the fretboard: add that note and move to the next beat']
    ]
  },
  {
    title: 'Rhythm and bars',
    keys: [
      ['Alt+1 – Alt+7', 'Whole note down to 64th'],
      ['.', 'Dotted'],
      ['T', 'Triplet'],
      ['I or Insert', 'Add a beat after this one'],
      ['Ctrl+Delete', 'Delete the beat'],
      ['Ctrl+C Ctrl+V', 'Copy the selection or the bar, and paste']
    ]
  },
  {
    title: 'Techniques',
    keys: [
      ['H', 'Hammer-on or pull-off'],
      ['S', 'Slide'],
      ['B', 'Bend: half, full, off'],
      ['V', 'Vibrato'],
      ['P', 'Palm mute'],
      ['L', 'Let ring'],
      ['N', 'Harmonic'],
      ['X', 'Dead note'],
      ['G', 'Ghost note'],
      ['A', 'Accent'],
      ['C', 'Staccato'],
      ['Shift+T', 'Tie']
    ]
  },
  {
    title: 'Everything else',
    keys: [
      ['Space', 'Play or pause from the cursor'],
      ['Ctrl+Z', 'Undo'],
      ['Ctrl+Shift+Z', 'Redo'],
      ['?', 'Show these shortcuts']
    ]
  }
];

/**
 * The editor's keyboard shortcuts. A native <dialog>, so Escape, focus trapping and the
 * backdrop come from the browser. Bar fields apply on Enter or when you leave them; tempo, time and key last until the next bar that changes them.
 */
function ShortcutsDialog({
  dialogRef,
  onClose
}: {
  dialogRef: React.RefObject<HTMLDialogElement>;
  onClose: () => void;
}) {
  return (
    <dialog
      ref={dialogRef}
      className="shortcuts"
      aria-labelledby="shortcuts-title"
      onClose={onClose}
      // A click on the backdrop lands on the dialog element itself.
      onClick={event => event.target === event.currentTarget && dialogRef.current?.close()}
    >
      <div className="shortcuts__head">
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <button type="button" className="btn btn--small" onClick={() => dialogRef.current?.close()}>
          Close
        </button>
      </div>
      <p className="shortcuts__intro">
        Click a note or beat in the tab, then type. Bar fields apply on Enter or when you leave
        the field; tempo, time and key last until the next bar that changes them.
      </p>
      <div className="shortcuts__groups">
        {SHORTCUTS.map(group => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.keys.map(([keys, what]) => (
                <div key={keys} className="shortcuts__row">
                  <dt>
                    {keys.split(' ').map(k =>
                      // "or" and "–" join keys; they aren't keys themselves.
                      k === 'or' || k === '–' ? <span key={k}>{k}</span> : <kbd key={k}>{k}</kbd>
                    )}
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}

interface TrackDraft {
  name: string;
  program: number;
  /** MIDI notes, highest string first. */
  tuning: number[];
}

/** "E4" for MIDI 64, the octave numbering alphaTex writes. */
const noteName = (midi: number) => `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
const MIDI_NOTES = [...Array(128).keys()];
const STRING_COUNTS = [4, 5, 6, 7, 8];

/**
 * Name, instrument, string count and tuning of a track, saved together as one edit (one
 * undo step). A native <dialog> like the shortcuts one; it mounts open and unmounts on close.
 */
function TrackDialog({
  track,
  status,
  onSave,
  onClose
}: {
  track: alphaTab.model.Track;
  status: string;
  onSave: (draft: TrackDraft) => boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<TrackDraft>({
    name: track.name,
    program: track.playbackInfo.program,
    tuning: [...(track.staves[0]?.tuning ?? [])]
  });
  const [failed, setFailed] = useState(false);
  useEffect(() => ref.current?.showModal(), []);
  const drums = track.isPercussion;
  const preset = TUNINGS.findIndex(t => t.notes.join() === draft.tuning.join());
  const counts = STRING_COUNTS.includes(draft.tuning.length) ? STRING_COUNTS : [draft.tuning.length, ...STRING_COUNTS];
  // Strings come and go at the low end; a new one sits a fourth below the lowest.
  const setCount = (n: number) =>
    setDraft(d => {
      const tuning = d.tuning.slice(0, n);
      while (tuning.length < n) tuning.push(Math.max(0, tuning[tuning.length - 1]! - 5));
      return { ...d, tuning };
    });
  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (onSave(draft)) ref.current?.close();
    else setFailed(true);
  };

  return (
    <dialog
      ref={ref}
      className="shortcuts track-dialog"
      aria-labelledby="track-dialog-title"
      onClose={onClose}
      onClick={event => event.target === event.currentTarget && ref.current?.close()}
    >
      <form onSubmit={save}>
        <div className="shortcuts__head">
          <h2 id="track-dialog-title">Track settings</h2>
        </div>
        <div className="track-dialog__fields">
          <label className="player-bar__field">
            <span className="inspector__label">Name</span>
            <input
              required
              maxLength={MAX_TRACK_NAME_LENGTH}
              value={draft.name}
              onChange={event => setDraft(d => ({ ...d, name: event.target.value }))}
            />
          </label>
          <label className="player-bar__field">
            <span className="inspector__label">Instrument</span>
            <select
              value={draft.program}
              disabled={drums}
              onChange={event => setDraft(d => ({ ...d, program: Number(event.target.value) }))}
            >
              {drums ? (
                <option>Drums</option>
              ) : (
                GM_INSTRUMENTS.map((name, i) => (
                  <option key={i} value={i}>
                    {name}
                  </option>
                ))
              )}
            </select>
          </label>
          {!drums && (
            <>
              <label className="player-bar__field">
                <span className="inspector__label">Strings</span>
                <select value={draft.tuning.length} onChange={event => setCount(Number(event.target.value))}>
                  {counts.map(n => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <label className="player-bar__field">
                <span className="inspector__label">Tuning</span>
                <select
                  value={preset}
                  onChange={event => {
                    const chosen = TUNINGS[Number(event.target.value)];
                    if (chosen) setDraft(d => ({ ...d, tuning: [...chosen.notes] }));
                  }}
                >
                  {preset < 0 && <option value={-1}>Custom ({tuningLabel(draft.tuning)})</option>}
                  {TUNINGS.map((t, i) =>
                    t.notes.length === draft.tuning.length ? (
                      <option key={t.name} value={i}>
                        {t.name} ({tuningLabel(t.notes)})
                      </option>
                    ) : null
                  )}
                </select>
              </label>
              <fieldset className="track-dialog__strings">
                <legend className="inspector__label">Strings, highest first (frets stay, so the pitch changes)</legend>
                {draft.tuning.map((note, i) => (
                  <label key={i} className="player-bar__field">
                    <span className="inspector__label">{i + 1}</span>
                    <select
                      aria-label={`String ${i + 1}`}
                      value={note}
                      onChange={event => {
                        const value = Number(event.target.value);
                        setDraft(d => ({ ...d, tuning: d.tuning.map((n, j) => (j === i ? value : n)) }));
                      }}
                    >
                      {MIDI_NOTES.map(n => (
                        <option key={n} value={n}>
                          {noteName(n)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </fieldset>
            </>
          )}
        </div>
        {failed && status && (
          <p className="track-dialog__error" role="alert">
            {status}
          </p>
        )}
        <div className="track-dialog__actions">
          <button type="button" className="btn btn--small" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="btn btn--small btn--primary">
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}
