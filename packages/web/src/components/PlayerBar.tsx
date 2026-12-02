import { useContext, useEffect, useRef, useState } from 'react';
import { Tool } from './Tool.js';
import { StickyOffsetContext } from './ScoreLayout.js';
import * as alphaTab from '@coderline/alphatab';

const SOUNDFONT_URL = `${import.meta.env.BASE_URL}soundfont/sonivox.sf2`;

/**
 * Player settings for an alphaTab instance. The soundfont (~2.3 MB) is not named here:
 * `PlayerBar` loads it on the first press of Play, so viewing a tab never downloads it.
 */
export const playerSettings = {
  enablePlayer: true,
  enableCursor: true,
  enableUserInteraction: false,
  // Off until something plays; PlayerBar's usePlaybackScroll turns it on while playing.
  scrollMode: alphaTab.ScrollMode.Off
} as const;

/**
 * How the page follows playback. PlayerBar calls this, not the pages: it sits in the
 * pinned bar, inside ScoreLayout's StickyOffsetContext, so it reads the bar's real height.
 * A page calling it from its own body is outside that provider and would read 0.
 *
 * alphaTab scrolls to its cursor whenever it moves, including when a score loads or the
 * editor re-renders after an edit, which would yank the page away from the reader, so
 * following is on only while playing. The offset keeps the playing row clear of the
 * pinned bar, whose height changes as it wraps. alphaTab scrolls with element.scrollTo,
 * which ignores scroll-padding, so the offset is the only thing keeping it clear.
 */
function usePlaybackScroll(api: alphaTab.AlphaTabApi | null): void {
  const pinned = useContext(StickyOffsetContext);

  useEffect(() => {
    if (!api) return;
    api.settings.player.scrollOffsetY = -(pinned + 16);
    api.updateSettings();
  }, [api, pinned]);

  useEffect(() => {
    if (!api) return;
    const follow = (on: boolean): void => {
      api.settings.player.scrollMode = on ? alphaTab.ScrollMode.Continuous : alphaTab.ScrollMode.Off;
      api.updateSettings();
    };
    follow(false);
    return api.playerStateChanged.on(e => follow(e.state === alphaTab.synth.PlayerState.Playing));
  }, [api]);
}

const SPEEDS = [0.5, 0.75, 1, 1.25] as const;

/**
 * Play/pause, stop, speed, metronome and loop for one alphaTab instance, plus the playback
 * behaviour every score page shares: Space plays/pauses, clicking a beat starts playback
 * there (or jumps to it while playing), and the page follows playback only while playing.
 * Put new playback behaviour here, not in a page, so the viewer and editor stay alike.
 * `beforePlay` runs right before each start of playback: the editor rebuilds MIDI after
 * edits there (alphaTab only does so on load) and moves the start to its cursor.
 */
export function PlayerBar({
  api,
  beforePlay
}: {
  api: alphaTab.AlphaTabApi | null;
  beforePlay?: () => void;
}) {
  usePlaybackScroll(api);
  const [soundFont, setSoundFont] = useState<'none' | 'loading' | 'ready' | 'failed'>('none');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [metronome, setMetronome] = useState(false);
  const [loop, setLoop] = useState(false);
  const [wantPlay, setWantPlay] = useState(false);
  // The newest beforePlay, for a start that waits for the sounds to load.
  const beforePlayRef = useRef(beforePlay);
  beforePlayRef.current = beforePlay;
  // The beat last clicked, where the next start of playback begins.
  const startBeat = useRef<alphaTab.model.Beat | null>(null);
  const playPauseRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!api) return;
    const offState = api.playerStateChanged.on(e =>
      setPlaying(e.state === alphaTab.synth.PlayerState.Playing)
    );
    const offBeat = api.beatMouseDown.on(beat => {
      // While playing, a click only jumps; remembering it would undo a later pause on resume.
      if (api.playerState !== alphaTab.synth.PlayerState.Playing) startBeat.current = beat;
      seek(api, beat);
    });
    // playerReady, not soundFontLoaded: it fires once both the sounds and the MIDI are in.
    const offLoaded = api.playerReady.on(() => setSoundFont('ready'));
    // alphaTab has no soundfont-specific failure event on the API; an error mid-load is that.
    const offFailed = api.error.on(() => setSoundFont(s => (s === 'loading' ? 'failed' : s)));
    return () => {
      offState();
      offBeat();
      offLoaded();
      offFailed();
    };
  }, [api]);

  // Start playing once the soundfont requested by the first click has arrived.
  useEffect(() => {
    if (!api || !wantPlay || soundFont !== 'ready') return;
    setWantPlay(false);
    start(api);
  }, [api, wantPlay, soundFont]);

  // Space plays and pauses, except where it types or presses something.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== ' ' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if ((event.target as HTMLElement).closest?.('button, a, input, select, textarea, [contenteditable]')) return;
      event.preventDefault();
      if (!event.repeat) playPauseRef.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const start = (api: alphaTab.AlphaTabApi): void => {
    // Before the first Play the MIDI may not be in yet, so apply the clicked start now.
    if (startBeat.current) seek(api, startBeat.current);
    startBeat.current = null;
    beforePlayRef.current?.();
    api.play();
  };

  if (!api) {
    playPauseRef.current = null;
    return null;
  }

  const playPause = (): void => {
    if (playing) {
      api.pause();
      return;
    }
    if (soundFont === 'ready') {
      start(api);
      return;
    }
    setWantPlay(true);
    if (soundFont !== 'loading') {
      setSoundFont('loading');
      api.loadSoundFont(SOUNDFONT_URL);
    }
  };

  playPauseRef.current = soundFont === 'loading' ? null : playPause;

  return (
    <div className="player-bar" role="group" aria-label="Playback">
      <Tool
        name={soundFont === 'loading' ? 'Loading sounds' : playing ? 'Pause' : 'Play'}
        className="btn--primary"
        onClick={playPause}
        disabled={soundFont === 'loading'}
      >
        {soundFont === 'loading' ? '…' : playing ? '⏸︎' : '▶︎'}
      </Tool>
      <Tool
        name="Stop"
        onClick={() => {
          startBeat.current = null;
          api.stop();
        }}
      >
        ⏹{'︎'}
      </Tool>
      <select
        aria-label="Speed"
        title="Speed"
        value={speed}
        onChange={e => {
          const value = Number(e.target.value);
          setSpeed(value);
          api.playbackSpeed = value;
        }}
      >
        {SPEEDS.map(s => (
          <option key={s} value={s}>
            {Math.round(s * 100)}%
          </option>
        ))}
      </select>
      <Tool
        name="Metronome"
        aria-pressed={metronome}
        onClick={() => {
          setMetronome(!metronome);
          api.metronomeVolume = metronome ? 0 : 1;
        }}
      >
        ⏱{'︎'}
      </Tool>
      <Tool
        name="Loop"
        aria-pressed={loop}
        onClick={() => {
          setLoop(!loop);
          api.isLooping = !loop;
        }}
      >
        ⟳
      </Tool>
      {soundFont === 'failed' && (
        <span className="player-bar__error">Could not load the sounds for playback.</span>
      )}
    </div>
  );
}

/** Moves playback to the start of a beat. */
function seek(api: alphaTab.AlphaTabApi, beat: alphaTab.model.Beat): void {
  const tick = api.tickCache?.getBeatStart(beat);
  // alphaTab answers 0 for a beat its MIDI doesn't know (one drawn after an edit, before
  // the editor rebuilds the MIDI); only the song's first beat really starts at 0.
  if (tick === undefined || (tick === 0 && (beat.voice.bar.index > 0 || beat.index > 0))) return;
  api.tickPosition = tick;
}
