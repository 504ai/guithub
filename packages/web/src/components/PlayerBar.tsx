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
 * Play/pause, stop, speed, metronome and loop for one alphaTab instance.
 * `beforePlay` runs right before each start of playback: the editor rebuilds MIDI after
 * edits there (alphaTab only does so on load) and moves the start to its cursor.
 */
export function PlayerBar({
  api,
  beforePlay,
  toggleRef
}: {
  api: alphaTab.AlphaTabApi | null;
  beforePlay?: () => void;
  /** Receives the play/pause action, for a keyboard shortcut elsewhere on the page. */
  toggleRef?: React.MutableRefObject<(() => void) | null>;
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

  useEffect(() => {
    if (!api) return;
    const offState = api.playerStateChanged.on(e =>
      setPlaying(e.state === alphaTab.synth.PlayerState.Playing)
    );
    // playerReady, not soundFontLoaded: it fires once both the sounds and the MIDI are in.
    const offLoaded = api.playerReady.on(() => setSoundFont('ready'));
    // alphaTab has no soundfont-specific failure event on the API; an error mid-load is that.
    const offFailed = api.error.on(() => setSoundFont(s => (s === 'loading' ? 'failed' : s)));
    return () => {
      offState();
      offLoaded();
      offFailed();
    };
  }, [api]);

  // Start playing once the soundfont requested by the first click has arrived.
  useEffect(() => {
    if (!api || !wantPlay || soundFont !== 'ready') return;
    setWantPlay(false);
    beforePlayRef.current?.();
    api.play();
  }, [api, wantPlay, soundFont]);

  if (!api) return null;

  const playPause = (): void => {
    if (playing) {
      api.pause();
      return;
    }
    if (soundFont === 'ready') {
      beforePlay?.();
      api.play();
      return;
    }
    setWantPlay(true);
    if (soundFont !== 'loading') {
      setSoundFont('loading');
      api.loadSoundFont(SOUNDFONT_URL);
    }
  };

  if (toggleRef) toggleRef.current = soundFont === 'loading' ? null : playPause;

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
      <Tool name="Stop" onClick={() => api.stop()}>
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
