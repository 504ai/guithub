import { useEffect, useState } from 'react';
import type * as alphaTab from '@coderline/alphatab';
import { RailSection } from './ScoreLayout.js';

/** Song files store a track's volume in 16 steps; the mixer shows it as a percentage. */
export const VOLUME_STEPS = 16;
export const toPercent = (steps: number): number => Math.round((steps / VOLUME_STEPS) * 100);
export const toSteps = (percent: number): number =>
  Math.min(VOLUME_STEPS, Math.max(0, Math.round((percent / 100) * VOLUME_STEPS)));

const MASTER_KEY = 'guithub_master_volume';

function readMaster(): number {
  const stored = Number(localStorage.getItem(MASTER_KEY));
  return localStorage.getItem(MASTER_KEY) !== null && Number.isFinite(stored) ? Math.min(100, Math.max(0, stored)) : 100;
}

export interface MixerState {
  readonly solo: ReadonlySet<number>;
  readonly mute: ReadonlySet<number>;
  readonly master: number;
  toggleSolo(track: number): void;
  toggleMute(track: number): void;
  setMaster(percent: number): void;
}

/**
 * Solo, mute and master volume for one alphaTab instance. None of it is part of the song:
 * solo and mute last until the tracks change or the page reloads; the master volume is
 * the listener's own and is kept in localStorage. Everything is sent to the player again
 * whenever it loads MIDI, since the editor rebuilds MIDI after edits.
 */
export function useMixer(api: alphaTab.AlphaTabApi | null, trackKey: string): MixerState {
  const [solo, setSolo] = useState<ReadonlySet<number>>(new Set());
  const [mute, setMute] = useState<ReadonlySet<number>>(new Set());
  const [master, setMasterState] = useState(readMaster);

  // A different set of tracks (another version, a track added or removed): start clean.
  useEffect(() => {
    setSolo(new Set());
    setMute(new Set());
  }, [trackKey]);

  // Each track gets its own state in one call: clearing all and then setting some would let
  // a muted track sound for a moment, since the player runs in a worker between messages.
  useEffect(() => {
    if (!api) return;
    const send = (): void => {
      for (const track of api.score?.tracks ?? []) {
        api.changeTrackSolo([track], solo.has(track.index));
        api.changeTrackMute([track], mute.has(track.index));
      }
    };
    send();
    // midiLoad, not midiLoaded: subscribing to alphaTab 1.8.4's midiLoaded reads a getter
    // that calls itself, which overflows the stack. Channel states survive a MIDI load, so
    // sending them as it starts is enough.
    return api.midiLoad.on(send);
  }, [api, solo, mute]);

  // Apart from solo and mute, so dragging the master fader sends nothing else.
  useEffect(() => {
    if (api) api.masterVolume = master / 100;
  }, [api, master]);

  const flip = (set: ReadonlySet<number>, track: number): ReadonlySet<number> => {
    const next = new Set(set);
    if (!next.delete(track)) next.add(track);
    return next;
  };
  return {
    solo,
    mute,
    master,
    toggleSolo: track => setSolo(s => flip(s, track)),
    toggleMute: track => setMute(m => flip(m, track)),
    setMaster: percent => {
      const value = Math.min(100, Math.max(0, Math.round(percent)));
      setMasterState(value);
      localStorage.setItem(MASTER_KEY, String(value));
    }
  };
}

/** A vertical fader with a number box above it for an exact value. */
function Fader({
  label,
  value,
  max,
  step,
  shown,
  onInput,
  onCommit
}: {
  label: string;
  /** The fader's own units: 0–16 for a track, 0–100 for the master. */
  value: number;
  max: number;
  step: number;
  /** The percentage shown in the box. */
  shown: number;
  onInput: (value: number) => void;
  /** The value to keep, once a drag or a typed number is finished. */
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const current = dragging ?? value;
  const fromPercent = (percent: number) => (max === 100 ? Math.round(percent) : toSteps(percent));
  const percentOf = (v: number) => (max === 100 ? v : toPercent(v));

  const commitDraft = () => {
    if (draft === null) return;
    const typed = Number(draft);
    setDraft(null);
    if (draft.trim() === '' || !Number.isFinite(typed)) return;
    const next = fromPercent(Math.min(100, Math.max(0, typed)));
    onInput(next);
    onCommit(next);
  };
  const endDrag = () => {
    if (dragging === null) return;
    const next = dragging;
    setDragging(null);
    if (next !== value) onCommit(next);
  };

  return (
    <>
      <input
        className="mixer__number"
        type="number"
        inputMode="numeric"
        min={0}
        max={100}
        aria-label={`${label} (percent)`}
        value={draft ?? String(dragging === null ? shown : percentOf(dragging))}
        onChange={event => setDraft(event.target.value)}
        onBlur={commitDraft}
        onKeyDown={event => {
          if (event.key === 'Enter') commitDraft();
          if (event.key === 'Escape') setDraft(null);
        }}
      />
      <input
        className="mixer__fader"
        type="range"
        min={0}
        max={max}
        step={step}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuetext={`${percentOf(current)} %`}
        value={current}
        onChange={event => {
          const next = Number(event.target.value);
          setDragging(next);
          onInput(next);
        }}
        onPointerUp={endDrag}
        onKeyUp={endDrag}
        onBlur={endDrag}
      />
    </>
  );
}

export interface MixerTrack {
  readonly index: number;
  readonly name: string;
  /** The file's short name ("E-Gt"), which fits a strip better than the full one. */
  readonly shortName?: string;
}

/**
 * The left rail's mixing board: a strip per track (volume, then Solo above Mute) and a
 * master strip at the end. Without `volumes` (the song page) a track strip has only Solo
 * and Mute, since the song's own levels aren't changed there.
 */
export function Mixer({
  tracks,
  mixer,
  volumes,
  onVolumeInput,
  onVolumeCommit
}: {
  tracks: readonly MixerTrack[];
  mixer: MixerState;
  /** Each track's saved volume, 0–16. */
  volumes?: readonly number[];
  onVolumeInput?: (track: number, volume: number) => void;
  onVolumeCommit?: (track: number, volume: number) => void;
}) {
  if (tracks.length === 0) return null;
  return (
    <RailSection title="Mixer">
      <div className={`mixer ${volumes ? '' : 'mixer--no-faders'}`}>
        {tracks.map(track => {
          const volume = volumes?.[track.index];
          return (
            <div key={track.index} className="mixer__strip" role="group" aria-label={track.name}>
              {volume !== undefined && (
                <Fader
                  label={`${track.name} volume`}
                  value={volume}
                  max={VOLUME_STEPS}
                  step={1}
                  shown={toPercent(volume)}
                  onInput={v => onVolumeInput?.(track.index, v)}
                  onCommit={v => onVolumeCommit?.(track.index, v)}
                />
              )}
              <button
                type="button"
                className="mixer__toggle mixer__toggle--solo"
                aria-pressed={mixer.solo.has(track.index)}
                aria-label={`Solo ${track.name}`}
                title={`Solo ${track.name}`}
                onClick={() => mixer.toggleSolo(track.index)}
              >
                S
              </button>
              <button
                type="button"
                className="mixer__toggle mixer__toggle--mute"
                aria-pressed={mixer.mute.has(track.index)}
                aria-label={`Mute ${track.name}`}
                title={`Mute ${track.name}`}
                onClick={() => mixer.toggleMute(track.index)}
              >
                M
              </button>
              <span className="mixer__name" title={track.name}>
                <span className="mixer__number-label">{track.index + 1}</span>
                <span className="mixer__short">{track.shortName || track.name}</span>
              </span>
            </div>
          );
        })}
        <div className="mixer__strip mixer__strip--master" role="group" aria-label="Master">
          <Fader
            label="Master volume"
            value={mixer.master}
            max={100}
            step={1}
            shown={mixer.master}
            onInput={mixer.setMaster}
            onCommit={mixer.setMaster}
          />
          <span className="mixer__name">Master</span>
        </div>
      </div>
    </RailSection>
  );
}
