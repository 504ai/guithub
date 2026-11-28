import { useEffect, useState } from 'react';
import * as alphaTab from '@coderline/alphatab';

const SOUNDFONT_URL = `${import.meta.env.BASE_URL}soundfont/sonivox.sf2`;

/**
 * Player settings for an alphaTab instance. The soundfont (~2.3 MB) is not named here:
 * `PlayerBar` loads it on the first press of Play, so viewing a tab never downloads it.
 */
export const playerSettings = {
  enablePlayer: true,
  enableCursor: true,
  enableUserInteraction: false
} as const;

const SPEEDS = [0.5, 0.75, 1, 1.25] as const;

/**
 * Play/pause, stop, speed, metronome and loop for one alphaTab instance.
 * `beforePlay` lets an editor regenerate MIDI after edits; alphaTab only does so on load.
 */
export function PlayerBar({
  api,
  beforePlay
}: {
  api: alphaTab.AlphaTabApi | null;
  beforePlay?: () => void;
}) {
  const [soundFont, setSoundFont] = useState<'none' | 'loading' | 'ready' | 'failed'>('none');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [metronome, setMetronome] = useState(false);
  const [loop, setLoop] = useState(false);
  const [wantPlay, setWantPlay] = useState(false);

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
    api.play();
  }, [api, wantPlay, soundFont]);

  if (!api) return null;

  const playPause = (): void => {
    if (playing) {
      api.pause();
      return;
    }
    beforePlay?.();
    if (soundFont === 'ready') {
      api.play();
      return;
    }
    setWantPlay(true);
    if (soundFont !== 'loading') {
      setSoundFont('loading');
      api.loadSoundFont(SOUNDFONT_URL);
    }
  };

  return (
    <div className="player-bar" role="group" aria-label="Playback">
      <button type="button" className="btn btn--primary" onClick={playPause} disabled={soundFont === 'loading'}>
        {soundFont === 'loading' ? 'Loading sounds…' : playing ? 'Pause' : 'Play'}
      </button>
      <button type="button" className="btn" onClick={() => api.stop()}>
        Stop
      </button>
      <label className="player-bar__field">
        Speed
        <select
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
      </label>
      <label className="player-bar__field">
        <input
          type="checkbox"
          checked={metronome}
          onChange={e => {
            setMetronome(e.target.checked);
            api.metronomeVolume = e.target.checked ? 1 : 0;
          }}
        />
        Metronome
      </label>
      <label className="player-bar__field">
        <input
          type="checkbox"
          checked={loop}
          onChange={e => {
            setLoop(e.target.checked);
            api.isLooping = e.target.checked;
          }}
        />
        Loop
      </label>
      {soundFont === 'failed' && (
        <span className="player-bar__error">Could not load the sounds for playback.</span>
      )}
    </div>
  );
}
