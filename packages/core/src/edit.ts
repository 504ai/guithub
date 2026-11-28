import * as alphaTab from '@coderline/alphatab';
import { exportAlphaTex, importAlphaTex } from './alphatex.js';

type Score = alphaTab.model.Score;
type Beat = alphaTab.model.Beat;
type Note = alphaTab.model.Note;

/**
 * Pure note edits on a Score. The editor imports the stored alphaTex, applies one op,
 * then exports and re-imports, so an op only has to leave the model exportable: no
 * `score.finish` is needed because ops never add or remove beats or bars.
 */

/** Zero-based indexes into the model arrays. */
export interface BeatPosition {
  track: number;
  staff: number;
  bar: number;
  voice: number;
  beat: number;
}

/**
 * `string` is alphaTab's `note.string`: 1 = the LOWEST-pitched string (low E on a
 * standard 6-string), up to `staff.tuning.length`. alphaTex text and tab readers number
 * the other way round (display = stringCount - string + 1).
 */
export interface NotePosition extends BeatPosition {
  string: number;
}

/** A refused edit; the message is meant for the user. */
export class EditError extends Error {
  override name = 'EditError';
}

export const MAX_FRET = 30;

function beatAt(score: Score, pos: BeatPosition): Beat {
  const staff = score.tracks[pos.track]?.staves[pos.staff];
  if (staff?.isPercussion) throw new EditError("Drum tracks can't be edited yet.");
  const beat = staff?.bars[pos.bar]?.voices[pos.voice]?.beats[pos.beat];
  if (!staff || !beat) throw new EditError('That beat no longer exists.');
  if (staff.tuning.length === 0) throw new EditError('This track has no tab strings to edit.');
  return beat;
}

function noteAt(score: Score, pos: NotePosition): Note {
  const note = beatAt(score, pos).getNoteOnString(pos.string);
  if (!note) throw new EditError(`String ${displayString(score, pos)} has no note on this beat.`);
  return note;
}

function displayString(score: Score, pos: BeatPosition, string = (pos as NotePosition).string): number {
  return score.tracks[pos.track]!.staves[pos.staff]!.tuning.length - string + 1;
}

function checkFret(fret: number): void {
  if (!Number.isInteger(fret) || fret < 0 || fret > MAX_FRET) {
    throw new EditError(`Fret must be a whole number from 0 to ${MAX_FRET}.`);
  }
}

/** The whole tie chain the note belongs to, origin first. */
function tieChain(note: Note): Note[] {
  let origin = note;
  while (origin.isTieDestination && origin.tieOrigin) origin = origin.tieOrigin;
  const chain = [origin];
  for (let n = origin.tieDestination; n; n = n.tieDestination) chain.push(n);
  return chain;
}

function reindex(beat: Beat): void {
  for (let i = 0; i < beat.notes.length; i++) beat.notes[i]!.index = i;
}

function notesOf(score: Score, pos: BeatPosition): Note[] {
  const out: Note[] = [];
  for (const bar of score.tracks[pos.track]!.staves[pos.staff]!.bars) {
    for (const voice of bar.voices) for (const beat of voice.beats) out.push(...beat.notes);
  }
  return out;
}

/**
 * Re-import re-derives ties, hammer-ons and legato slides from neighbouring notes, so an
 * edit can leave flags that the next import drops, and the stored text would then change
 * in an untouched bar on the next save. Settle them now so export is already a fixed point.
 */
function settle(score: Score, pos: BeatPosition): void {
  const notes = notesOf(score, pos);
  // A tie binds to the nearest earlier note on its string; break one that would rebind.
  for (const n of notes) {
    if (n.isTieDestination && (!n.tieOrigin || alphaTab.model.Note.findTieOrigin(n) !== n.tieOrigin)) {
      if (n.tieOrigin) n.tieOrigin.tieDestination = null;
      n.tieOrigin = null;
      n.isTieDestination = false;
    }
  }
  // Hammer-on and slide targets are found during import with only part of the score
  // linked yet, so copy the result of a real re-import rather than re-deriving it.
  const fresh = notesOf(importAlphaTex(exportAlphaTex(score)), pos);
  if (fresh.length !== notes.length) throw new Error('settle: note count changed on re-import');
  for (let i = 0; i < notes.length; i++) {
    notes[i]!.isHammerPullOrigin = fresh[i]!.isHammerPullOrigin;
    notes[i]!.slideOutType = fresh[i]!.slideOutType;
  }
}

/** Sets the fret of the note and of every note tied to it (tied notes share one fret). */
export function setFret(score: Score, pos: NotePosition, fret: number): void {
  const note = noteAt(score, pos);
  checkFret(fret);
  for (const n of tieChain(note)) n.fret = fret;
}

/**
 * Moves the note to another string of the same beat, keeping fret and effects. A tied
 * note moves together with its whole tie chain, or nothing moves.
 */
export function setString(score: Score, pos: NotePosition, toString: number): void {
  const note = noteAt(score, pos);
  const count = score.tracks[pos.track]!.staves[pos.staff]!.tuning.length;
  if (!Number.isInteger(toString) || toString < 1 || toString > count) {
    throw new EditError(`This track only has strings 1 to ${count}.`);
  }
  if (toString === pos.string) return;
  const chain = tieChain(note);
  for (const n of chain) {
    if (n.beat.hasNoteOnString(toString)) {
      throw new EditError(
        chain.length > 1
          ? `String ${displayString(score, pos, toString)} is taken on a beat this tied note spans.`
          : `String ${displayString(score, pos, toString)} already has a note on this beat.`
      );
    }
  }
  for (const n of chain) {
    n.beat.noteStringLookup.delete(n.string);
    n.string = toString;
    n.beat.noteStringLookup.set(toString, n);
  }
  settle(score, pos);
}

/** Adds a note on an empty string of the beat; a rest becomes a note beat. */
export function addNote(score: Score, pos: NotePosition, fret: number): void {
  const beat = beatAt(score, pos);
  const count = score.tracks[pos.track]!.staves[pos.staff]!.tuning.length;
  if (!Number.isInteger(pos.string) || pos.string < 1 || pos.string > count) {
    throw new EditError(`This track only has strings 1 to ${count}.`);
  }
  if (beat.hasNoteOnString(pos.string)) {
    throw new EditError(`String ${displayString(score, pos)} already has a note on this beat.`);
  }
  checkFret(fret);
  const note = new alphaTab.model.Note();
  note.string = pos.string;
  note.fret = fret;
  beat.isEmpty = false;
  beat.addNote(note);
  settle(score, pos);
}

/** Removes the note; ties to and from it are broken, and an emptied beat becomes a rest. */
export function deleteNote(score: Score, pos: NotePosition): void {
  removeNote(noteAt(score, pos));
  settle(score, pos);
}

/** Removes every note from the beat, leaving a rest of the same duration. */
export function setRest(score: Score, pos: BeatPosition): void {
  const beat = beatAt(score, pos);
  if (beat.notes.length === 0) return;
  for (const note of [...beat.notes]) removeNote(note);
  settle(score, pos);
}

function removeNote(note: Note): void {
  if (note.tieOrigin) note.tieOrigin.tieDestination = null;
  if (note.tieDestination) note.tieDestination.tieOrigin = null; // settle() unflags it
  const beat = note.beat;
  beat.removeNote(note);
  reindex(beat);
}
