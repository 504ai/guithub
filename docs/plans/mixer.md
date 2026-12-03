# Mixer: track volume, solo/mute and master volume (#24)

Status: done. All phases are in this branch.

## Goal

A mixing board at the bottom of the left rail.
- **Editor:** each track gets a volume fader with a number box for an exact value, and Solo above Mute directly under the fader. A master fader comes last.
- **Song page:** it shows the song as it is, so it gets the master volume and Solo/Mute per track (for playing along), but no track faders.

## Decisions (from the user)

| Question | Answer |
|---|---|
| Track volume | Saved with the song: an editor edit, undoable, saved with Save version. The song page plays at the saved levels |
| Solo / Mute | Temporary: playback only, reset on reload or a new version, never saved |
| Song page | Master volume plus temporary Solo/Mute per track, no track faders |
| Scale | 0–100 %. Song files store a track's volume in 16 steps, so a typed value snaps to the nearest one (33 → 31) |

## Design

**Core**
- `setTrackVolume(score, track, volume)`: 0–16, an integer.
- It sets `playbackInfo.volume`, which alphaTex stores as `volume N`. The canonical text is unchanged, so Compare and Blame don't show volume changes.

**`components/Mixer.tsx`**
- **`Mixer`:** the strips.
  - Track strip: number box, fader, S, M, the track's number and short name.
  - Master strip: number box, fader.
  - The faders are vertical `input[type=range]` (`writing-mode: vertical-lr`).
  - A drag plays as it moves (`onVolumeInput`) and is kept when let go (`onVolumeCommit`); a typed number is kept on Enter or blur.
- **`useMixer(api, trackKey)`:** solo, mute and master volume for one alphaTab instance.
  - The master volume is the listener's own, kept in localStorage `guithub_master_volume`.
  - Solo and mute reset when `trackKey` changes.
  - Each track's solo and mute go out in one call per track. Clearing all first and then setting some would let a muted track sound for a moment, since the player runs in a worker between messages. The master volume has its own effect, so dragging it sends nothing else.
  - Solo and mute are sent again on `api.midiLoad`. Subscribing to `midiLoaded` in alphaTab 1.8.4 reads a getter that calls itself, which overflows the stack. Channel states survive a MIDI load, so sending them as it starts is enough.

**Editor**
- **Two kinds of volume:**
  - The level saved in the score is baked into the MIDI when it is generated.
  - A fader moved since then plays through `changeTrackVolume(track, new / baked)`.
  - A `midiLoad` handler records the baked volumes and sets every factor back to 1.
- **Letting go of a fader** records a `setTrackVolume` edit. It is undoable and dirties the song.
- **A text change that only alters volumes** (that edit, or undo/redo of it) doesn't re-render.
  - `onlyVolumesDiffer` (in core, with a test) checks it: it gives the new score the drawn volumes for a moment and compares it with the drawn text as the editor writes it. The text a version was loaded with can be laid out differently.
  - If only volumes changed, the loaded score is updated in place and the factors are set. A re-render would load a new score, which reloads the MIDI and stops playback.
- **Edge case:** a track baked at 0 % can't be raised by a factor. It sounds at its new level from the next Play, which rebuilds the MIDI.

## Phases

1. **Core op and test:** done.
2. **Song page:** mixer, master volume and Solo/Mute. Done.
3. **Editor:** faders as edits, the volume-only path, live factors. Done.
4. **Docs:** done.

## Checked

In headless Chrome, with alphaTab's player calls recorded, since levels can't be heard there:
- **Song page:**
  - Solo/Mute and master volume reach the player during playback;
  - the master volume persists across a reload, and Solo/Mute reset;
  - the strips fit the 220px rail, and there is no sideways overflow at 1150px.
- **Editor, during playback:**
  - a typed 50 %, a drag, Ctrl+Z, and a typed 33 (stored as 31 %) never stop playback or re-render, and the factors are right (0.5, 0.313);
  - Stop then Play rebuilds the MIDI, after which the factors are 1 and Solo/Mute are sent again;
  - a saved version stores `volume 8` for 50 %.
