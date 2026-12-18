import * as alphaTab from '@coderline/alphatab';
import { exportAlphaTex, importAlphaTex } from './alphatex.js';
import { drumArticulation, drumId, placeDrums } from './drums.js';

type Score = alphaTab.model.Score;
type Bar = alphaTab.model.Bar;
type Beat = alphaTab.model.Beat;
type Note = alphaTab.model.Note;
type Duration = alphaTab.model.Duration;

/**
 * Pure edits on a Score. The editor imports the stored alphaTex, applies one op, then
 * exports and re-imports, so an op only has to leave the model exportable. Note and
 * duration ops change fields in place; ops that add or remove beats or bars relink the
 * model and run `score.finish` (see `refinish`).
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

/** A bar of one staff. */
export interface BarPosition {
  track: number;
  staff: number;
  bar: number;
}

function barAt(score: Score, pos: BarPosition): Bar {
  const staff = score.tracks[pos.track]?.staves[pos.staff];
  const bar = staff?.bars[pos.bar];
  if (!staff || !bar) throw new EditError('That bar no longer exists.');
  if (staff.tuning.length === 0) throw new EditError('This track has no tab strings to edit.');
  return bar;
}

function beatAt(score: Score, pos: BeatPosition): Beat {
  const beat = barAt(score, pos).voices[pos.voice]?.beats[pos.beat];
  if (!beat) throw new EditError('That beat no longer exists.');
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

function notesOf(score: Score): Note[] {
  const out: Note[] = [];
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      for (const bar of staff.bars) {
        for (const voice of bar.voices) for (const beat of voice.beats) out.push(...beat.notes);
      }
    }
  }
  return out;
}

/**
 * Re-import re-derives ties, hammer-ons and legato slides from neighbouring notes, so an
 * edit can leave flags that the next import drops, and the stored text would then change
 * in an untouched bar on the next save. Settle them now so export is already a fixed point.
 */
function settle(score: Score): void {
  const notes = notesOf(score);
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
  const fresh = notesOf(importAlphaTex(exportAlphaTex(score)));
  if (fresh.length !== notes.length) throw new Error('settle: note count changed on re-import');
  for (let i = 0; i < notes.length; i++) {
    notes[i]!.isHammerPullOrigin = fresh[i]!.isHammerPullOrigin;
    notes[i]!.slideOutType = fresh[i]!.slideOutType;
  }
}

function isDrums(score: Score, pos: BarPosition): boolean {
  return score.tracks[pos.track]?.staves[pos.staff]?.isPercussion ?? false;
}

/** On a drum staff the number typed is the drum (Guitar Pro's drum numbers); its line follows from it. */
function drumIndex(score: Score, pos: BarPosition, id: number, beat: Beat, except?: Note): number {
  const drum = drumArticulation(id);
  if (!drum) throw new EditError(`${id} isn't a drum number. The drum map lists them.`);
  if (beat.notes.some(n => n !== except && drumId(n) === id)) throw new EditError(`This beat already has drum ${id}.`);
  return score.tracks[pos.track]!.getOrRegisterPercussionArticulation(drum);
}

function refuseOnDrums(score: Score, pos: BarPosition, what: string): void {
  if (isDrums(score, pos)) throw new EditError(`Drum hits don't have ${what}.`);
}

/**
 * Sets the fret of the note and of every note tied to it (tied notes share one fret).
 * On drums it changes which drum the hit is, which can move it to another line.
 */
export function setFret(score: Score, pos: NotePosition, fret: number): void {
  const note = noteAt(score, pos);
  if (isDrums(score, pos)) {
    note.percussionArticulation = drumIndex(score, pos, fret, note.beat, note);
    placeDrums(note.beat);
    return;
  }
  checkFret(fret);
  for (const n of tieChain(note)) n.fret = fret;
}

/**
 * Moves the note to another string of the same beat, keeping fret and effects. A tied
 * note moves together with its whole tie chain, or nothing moves.
 */
export function setString(score: Score, pos: NotePosition, toString: number): void {
  if (isDrums(score, pos)) throw new EditError("A drum hit's line follows from the drum: type another number to change it.");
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
  settle(score);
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
  const note = new alphaTab.model.Note();
  note.string = pos.string;
  if (isDrums(score, pos)) {
    note.fret = NaN;
    note.percussionArticulation = drumIndex(score, pos, fret, beat);
  } else {
    checkFret(fret);
    note.fret = fret;
  }
  beat.isEmpty = false;
  beat.addNote(note);
  if (isDrums(score, pos)) placeDrums(beat);
  settle(score);
}

/** Removes the note; ties to and from it are broken, and an emptied beat becomes a rest. */
export function deleteNote(score: Score, pos: NotePosition): void {
  removeNote(noteAt(score, pos));
  settle(score);
}

/** Removes every note from the beat, leaving a rest of the same duration. */
export function setRest(score: Score, pos: BeatPosition): void {
  const beat = beatAt(score, pos);
  if (beat.notes.length === 0) return;
  for (const note of [...beat.notes]) removeNote(note);
  settle(score);
}

function removeNote(note: Note): void {
  if (note.tieOrigin) note.tieOrigin.tieDestination = null;
  if (note.tieDestination) note.tieDestination.tieOrigin = null; // settle() unflags it
  const beat = note.beat;
  beat.removeNote(note);
  reindex(beat);
}

// ---- Phase 2: durations, beats and bars ----

const { Duration: D } = alphaTab.model;

/** The durations the editor offers, longest first. */
export const DURATIONS: readonly Duration[] = [
  D.Whole,
  D.Half,
  D.Quarter,
  D.Eighth,
  D.Sixteenth,
  D.ThirtySecond,
  D.SixtyFourth
];

const TICKS_PER_WHOLE = 3840; // alphaTab: 960 per quarter

export function setDuration(score: Score, pos: BeatPosition, duration: Duration): void {
  const beat = beatAt(score, pos);
  if (!DURATIONS.includes(duration)) throw new EditError('That note length is not available.');
  beat.duration = duration;
}

/** No dot -> dotted -> no dot. A double-dotted beat loses both dots. */
export function toggleDot(score: Score, pos: BeatPosition): void {
  const beat = beatAt(score, pos);
  beat.dots = beat.dots === 0 ? 1 : 0;
}

/** Makes the beat a triplet (3:2), or a plain beat if it already is one. Other tuplets become 3:2. */
export function toggleTriplet(score: Score, pos: BeatPosition): void {
  const beat = beatAt(score, pos);
  const on = beat.tupletNumerator === 3 && beat.tupletDenominator === 2;
  beat.tupletNumerator = on ? -1 : 3;
  beat.tupletDenominator = on ? -1 : 2;
}

function restLike(ref: Beat | undefined, duration: Duration): Beat {
  const rest = new alphaTab.model.Beat();
  rest.isEmpty = false;
  rest.duration = duration;
  if (ref) rest.dynamics = ref.dynamics; // the exporter writes `dy` wherever dynamics change
  return rest;
}

/** The importer's placeholder for a voice with nothing in a bar; a voice must never have zero beats. */
function placeholder(): Beat {
  const beat = new alphaTab.model.Beat();
  beat.isEmpty = true;
  return beat;
}

/** Unties the note from both neighbours, unflagging the destination so `finish` can't re-tie it. */
function untie(note: Note): void {
  if (note.tieOrigin) note.tieOrigin.tieDestination = null;
  const dest = note.tieDestination;
  if (dest) {
    dest.tieOrigin = null;
    dest.isTieDestination = false;
  }
  note.tieDestination = null;
}

/** Breaks the ties into these beats' notes (used when rests are inserted just before them). */
function untieInto(beats: (Beat | null | undefined)[]): void {
  for (const beat of beats) {
    for (const n of beat?.notes ?? []) if (n.tieOrigin) untie(n.tieOrigin);
  }
}

/**
 * After beats or bars were spliced: fix indexes and links, re-run `finish` (the exporter
 * reads `bar.isEmpty` and voice flags that only `finish` sets; it is export-idempotent on
 * an already finished score), then settle.
 */
function refinish(score: Score): void {
  const mbs = score.masterBars;
  mbs.forEach((mb, i) => {
    mb.score = score;
    mb.index = i;
    mb.previousMasterBar = mbs[i - 1] ?? null;
    mb.nextMasterBar = mbs[i + 1] ?? null;
  });
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      staff.bars.forEach((bar, i) => {
        bar.staff = staff;
        bar.index = i;
        bar.previousBar = staff.bars[i - 1] ?? null;
        bar.nextBar = staff.bars[i + 1] ?? null;
        bar.voices.forEach((voice, v) => {
          voice.bar = bar;
          voice.index = v;
          if (voice.beats.length === 0) voice.addBeat(placeholder());
          for (const beat of voice.beats) {
            beat.voice = voice;
            beat.previousBeat = null; // finish re-chains; stale links would reach removed beats
            beat.nextBeat = null;
          }
        });
      });
    }
  }
  score.finish(new alphaTab.Settings());
  settle(score);
}

/** Inserts a rest after the beat, with the same length (dots and triplet included). */
export function insertBeat(score: Score, pos: BeatPosition): void {
  const beat = beatAt(score, pos);
  const rest = restLike(beat, beat.duration);
  rest.dots = beat.dots;
  rest.tupletNumerator = beat.tupletNumerator;
  rest.tupletDenominator = beat.tupletDenominator;
  untieInto([beat.nextBeat]); // a tie may not span the new rest
  beat.voice.beats.splice(beat.index + 1, 0, rest);
  refinish(score);
}

/** Removes the beat; ties into and out of its notes are broken. */
export function deleteBeat(score: Score, pos: BeatPosition): void {
  const beat = beatAt(score, pos);
  if (beat.voice.beats.length === 1) {
    throw new EditError('This is the only beat in the bar. Make it a rest instead.');
  }
  for (const n of beat.notes) untie(n);
  beat.voice.beats.splice(beat.index, 1);
  refinish(score);
}

/**
 * Inserts an empty bar before `barIndex` (`barIndex` = bar count appends) in every staff:
 * a whole rest (alphaTab's full-bar rest, whatever the meter) in voice 0, placeholders in
 * other voices. It continues the bar before it (time signature, triplet feel, clef, key);
 * repeats, sections, endings and tempo changes are not copied. At index 0 the new first bar
 * takes over the starting tempo.
 */
export function insertBar(score: Score, barIndex: number): void {
  const mbs = score.masterBars;
  if (!Number.isInteger(barIndex) || barIndex < 0 || barIndex > mbs.length) {
    throw new EditError('That bar no longer exists.');
  }
  const ref = Math.max(barIndex - 1, 0);
  const refMb = mbs[ref]!;
  const mb = new alphaTab.model.MasterBar();
  mb.timeSignatureNumerator = refMb.timeSignatureNumerator;
  mb.timeSignatureDenominator = refMb.timeSignatureDenominator;
  mb.timeSignatureCommon = refMb.timeSignatureCommon;
  mb.tripletFeel = refMb.tripletFeel;
  if (barIndex === 0) {
    mb.tempoAutomations = refMb.tempoAutomations.filter(a => a.ratioPosition === 0);
    refMb.tempoAutomations = refMb.tempoAutomations.filter(a => a.ratioPosition !== 0);
  }
  mbs.splice(barIndex, 0, mb);
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      const refBar = staff.bars[ref]!;
      const bar = new alphaTab.model.Bar();
      bar.clef = refBar.clef;
      bar.clefOttava = refBar.clefOttava;
      bar.keySignature = refBar.keySignature;
      bar.keySignatureType = refBar.keySignatureType;
      refBar.voices.forEach((refVoice, v) => {
        const voice = new alphaTab.model.Voice();
        bar.addVoice(voice);
        const refBeat = barIndex === 0 ? refVoice.beats[0] : refVoice.beats[refVoice.beats.length - 1];
        voice.addBeat(v === 0 ? restLike(refBeat, D.Whole) : placeholder());
      });
      untieInto(staff.bars[barIndex]?.voices.map(v => v.beats[0]) ?? []);
      staff.bars.splice(barIndex, 0, bar);
    }
  }
  refinish(score);
}

/**
 * Removes the bar in every staff. What it carried moves on rather than vanishing: a
 * section, a repeat start and the tempo in force go to the next bar (unless it has its
 * own), a repeat end to the previous bar. A repeat that both opens and closes on this bar,
 * alternate endings and jumps are dropped. Ties into and out of it are broken.
 */
export function deleteBar(score: Score, barIndex: number): void {
  const mbs = score.masterBars;
  if (!Number.isInteger(barIndex) || barIndex < 0 || barIndex >= mbs.length) {
    throw new EditError('That bar no longer exists.');
  }
  if (mbs.length === 1) throw new EditError('A song needs at least one bar.');
  const mb = mbs.splice(barIndex, 1)[0]!;
  const prev = mbs[barIndex - 1];
  const next = mbs[barIndex];
  const oneBarRepeat = mb.isRepeatStart && mb.isRepeatEnd;
  if (next) {
    if (mb.section && !next.section) next.section = mb.section;
    if (mb.isRepeatStart && !oneBarRepeat) next.isRepeatStart = true;
    const tempo = mb.tempoAutomations[mb.tempoAutomations.length - 1];
    if (tempo && !next.tempoAutomations.some(a => a.ratioPosition === 0)) {
      tempo.ratioPosition = 0;
      next.tempoAutomations.unshift(tempo);
    }
  }
  if (prev && mb.isRepeatEnd && !oneBarRepeat && !prev.isRepeatEnd) prev.repeatCount = mb.repeatCount;
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      const bar = staff.bars.splice(barIndex, 1)[0];
      for (const voice of bar?.voices ?? []) {
        for (const beat of voice.beats) for (const n of beat.notes) untie(n);
      }
    }
  }
  refinish(score);
}

/** A copied bar: JSON-serialisable; treat it as opaque. */
export interface BarClip {
  strings: number;
  /** A copy from a drum track, which pastes only into one. */
  drums?: boolean;
  /** alphaTex of a small score holding the copied bars. */
  tex: string;
  /**
   * True when the copy is part of a bar (or runs across part of several): its beats are
   * pasted by inserting them. Whole bars (and clips from before this existed) replace bars.
   */
  beats?: boolean;
}

/** Copies one staff's bar. Ties coming into or leaving the bar are not part of the copy. */
export function copyBar(score: Score, pos: BarPosition): BarClip {
  const bar = barAt(score, pos);
  const last = Math.max(0, (bar.voices[0]?.beats.length ?? 1) - 1);
  return copyRange(score, { from: { ...pos, voice: 0, beat: 0 }, to: { ...pos, voice: 0, beat: last } });
}

/**
 * Replaces the bar's voices in this one staff with the clip's (clef, key and other bar
 * settings stay). Ties into and out of the bar are broken.
 */
export function pasteBar(score: Score, pos: BarPosition, clip: BarClip): void {
  pasteClip(score, { ...pos, voice: 0, beat: 0 }, clip);
}

function beatTicks(beat: Beat): number {
  if (beat.graceType !== alphaTab.model.GraceType.None || beat.isEmpty) return 0;
  let ticks = TICKS_PER_WHOLE / beat.duration;
  if (beat.dots === 1) ticks *= 1.5;
  else if (beat.dots === 2) ticks *= 1.75;
  if (beat.tupletNumerator > 0 && beat.tupletDenominator > 0) {
    ticks = (ticks * beat.tupletDenominator) / beat.tupletNumerator;
  }
  return Math.floor(ticks);
}

/**
 * How long the bar's content is against its time signature, in alphaTab ticks (960 per
 * quarter). `actual` is the longest voice; a lone whole rest fills any bar, as in alphaTab.
 */
export function barLength(score: Score, pos: BarPosition): { actual: number; expected: number } {
  const bar = score.tracks[pos.track]?.staves[pos.staff]?.bars[pos.bar];
  if (!bar) throw new EditError('That bar no longer exists.');
  const mb = score.masterBars[pos.bar]!;
  const expected = (mb.timeSignatureNumerator * TICKS_PER_WHOLE) / mb.timeSignatureDenominator;
  let actual = 0;
  for (const voice of bar.voices) {
    const only = voice.beats.length === 1 ? voice.beats[0]! : null;
    const fullBarRest = only !== null && only.isRest && !only.isEmpty && only.duration === D.Whole;
    actual = Math.max(actual, fullBarRest ? expected : voice.beats.reduce((sum, b) => sum + beatTicks(b), 0));
  }
  return { actual, expected };
}

// ---- Phase 3: techniques ----

const M = alphaTab.model;

export type NoteEffect =
  | 'hammer'
  | 'slide'
  | 'bend'
  | 'vibrato'
  | 'palmMute'
  | 'letRing'
  | 'harmonic'
  | 'dead'
  | 'ghost'
  | 'accent'
  | 'staccato'
  | 'tie';

/** The techniques a drum hit can have. */
export const DRUM_EFFECTS: readonly NoteEffect[] = ['dead', 'ghost', 'accent', 'staccato'];

export const NOTE_EFFECTS: readonly NoteEffect[] = [
  'hammer',
  'slide',
  'bend',
  'vibrato',
  'palmMute',
  'letRing',
  'harmonic',
  'dead',
  'ghost',
  'accent',
  'staccato',
  'tie'
];

/**
 * An effect with variants means one variant: 'slide' = shift slide, 'vibrato' = slight,
 * 'accent' = normal accent, 'harmonic' = natural harmonic, 'bend' = any bend. Toggling one
 * on a note that has another variant switches it to this one.
 */
function hasEffect(note: Note, effect: NoteEffect): boolean {
  switch (effect) {
    case 'hammer':
      return note.isHammerPullOrigin;
    case 'slide':
      return note.slideOutType === M.SlideOutType.Shift;
    case 'bend':
      return note.bendType !== M.BendType.None;
    case 'vibrato':
      return note.vibrato === M.VibratoType.Slight;
    case 'palmMute':
      return note.isPalmMute;
    case 'letRing':
      return note.isLetRing;
    case 'harmonic':
      return note.harmonicType === M.HarmonicType.Natural;
    case 'dead':
      return note.isDead;
    case 'ghost':
      return note.isGhost;
    case 'accent':
      return note.accentuated === M.AccentuationType.Normal;
    case 'staccato':
      return note.isStaccato;
    case 'tie':
      return note.isTieDestination;
  }
}

/** Which effects are on for the note, in `NOTE_EFFECTS` order. */
export function noteEffects(score: Score, pos: NotePosition): NoteEffect[] {
  const note = noteAt(score, pos);
  return NOTE_EFFECTS.filter(e => hasEffect(note, e));
}

function clearHammer(note: Note): void {
  note.isHammerPullOrigin = false;
  if (note.hammerPullDestination) note.hammerPullDestination.hammerPullOrigin = null;
  note.hammerPullDestination = null;
}

/** Clears a slide into the next note (shift or legato); slides out to nowhere are kept. */
function clearSlideToNext(note: Note): void {
  if (note.slideOutType !== M.SlideOutType.Shift && note.slideOutType !== M.SlideOutType.Legato) return;
  note.slideOutType = M.SlideOutType.None;
  if (note.slideTarget) note.slideTarget.slideOrigin = null;
  note.slideTarget = null;
}

/**
 * Turns one effect on or off. Exclusive pairs switch instead of stacking: hammer/slide
 * (both say how the note moves to the next one) and dead/harmonic (a dead note has no pitch).
 * alphaTab round-trips both pairs; the exclusivity is a musical choice. Turning an effect
 * off touches only that effect; other effects on the note are kept.
 */
export function toggleNoteEffect(score: Score, pos: NotePosition, effect: NoteEffect): void {
  const note = noteAt(score, pos);
  if (!NOTE_EFFECTS.includes(effect)) throw new EditError('That technique is not available.');
  if (!DRUM_EFFECTS.includes(effect)) refuseOnDrums(score, pos, 'that technique');
  const on = !hasEffect(note, effect);
  setEffect(score, note, pos, effect, on);
  settle(score);
  // settle copies hammer/slide flags from a real re-import; refuse if it found no target
  if (on && !hasEffect(note, effect)) {
    throw new EditError(
      effect === 'hammer' || effect === 'slide'
        ? "alphaTab can't connect this note to the next note on its string, so it would drop the technique on save."
        : "That technique can't be added to this note."
    );
  }
}

/** Turns one effect on or off on the note, without settling (callers settle once). */
function setEffect(score: Score, note: Note, pos: NotePosition, effect: NoteEffect, on: boolean): void {
  switch (effect) {
    case 'hammer':
      if (on && !M.Note.findHammerPullDestination(note)) {
        throw new EditError('A hammer-on or pull-off needs a next note on this string.');
      }
      clearHammer(note);
      if (on) {
        clearSlideToNext(note);
        note.isHammerPullOrigin = true;
      }
      break;
    case 'slide':
      if (on && !M.Note.nextNoteOnSameLine(note)) throw new EditError('A slide needs a next note on this string.');
      clearSlideToNext(note);
      if (on) {
        clearHammer(note);
        note.slideOutType = M.SlideOutType.Shift;
      }
      break;
    case 'bend':
      setBendOn(note, on ? 2 : 0);
      break;
    case 'vibrato':
      note.vibrato = on ? M.VibratoType.Slight : M.VibratoType.None;
      break;
    case 'palmMute':
      note.isPalmMute = on;
      break;
    case 'letRing':
      note.isLetRing = on;
      break;
    case 'harmonic':
      note.harmonicType = on ? M.HarmonicType.Natural : M.HarmonicType.None;
      note.harmonicValue = 0; // the importer derives it from the fret
      if (on) note.isDead = false;
      break;
    case 'dead':
      note.isDead = on;
      if (on) {
        note.harmonicType = M.HarmonicType.None;
        note.harmonicValue = 0;
      }
      break;
    case 'ghost':
      note.isGhost = on;
      break;
    case 'accent':
      note.accentuated = on ? M.AccentuationType.Normal : M.AccentuationType.None;
      break;
    case 'staccato':
      note.isStaccato = on;
      break;
    case 'tie':
      if (on) tieToPrevious(note, pos, score);
      else {
        // only the tie into this note; a tie out of it stays
        if (note.tieOrigin) note.tieOrigin.tieDestination = null;
        note.tieOrigin = null;
        note.isTieDestination = false;
      }
      break;
  }
}

/** Ties the note to the previous note on its string; the tied chain takes the origin's fret. */
function tieToPrevious(note: Note, pos: NotePosition, score: Score): void {
  const origin = M.Note.findTieOrigin(note);
  if (!origin) throw new EditError(`String ${displayString(score, pos)} has no earlier note to tie from.`);
  if (origin.tieDestination && origin.tieDestination !== note) untie(origin);
  origin.tieDestination = note;
  note.tieOrigin = origin;
  note.isTieDestination = true;
  for (const n of tieChain(note)) n.fret = origin.fret;
}

/** Plain bend up and hold; alphaTab bend values are quarter tones. */
function setBendOn(note: Note, semitones: number): void {
  note.bendPoints = null;
  note.maxBendPoint = null;
  note.bendType = M.BendType.None;
  note.bendStyle = M.BendStyle.Default;
  if (semitones === 0) return;
  note.addBendPoint(new M.BendPoint(0, 0));
  note.addBendPoint(new M.BendPoint(60, semitones * 2));
  note.bendType = M.BendType.Bend;
}

/** 0 removes the bend, 1 = half bend, 2 = full bend (bend up, hold). */
export function setBend(score: Score, pos: NotePosition, semitones: 0 | 1 | 2): void {
  refuseOnDrums(score, pos, 'bends');
  const note = noteAt(score, pos);
  if (semitones !== 0 && semitones !== 1 && semitones !== 2) throw new EditError('A bend is 0, 1 or 2 semitones.');
  setBendOn(note, semitones);
  settle(score);
}

// ---- Phase 4: song structure and tracks ----
// Structure ops take a master bar index and apply to every track.

function masterBarAt(score: Score, barIndex: number): alphaTab.model.MasterBar {
  const mb = Number.isInteger(barIndex) ? score.masterBars[barIndex] : undefined;
  if (!mb) throw new EditError('That bar no longer exists.');
  return mb;
}

function trackAt(score: Score, trackIndex: number): alphaTab.model.Track {
  const track = Number.isInteger(trackIndex) ? score.tracks[trackIndex] : undefined;
  if (!track) throw new EditError('That track no longer exists.');
  return track;
}

/** The staff whose bars say what key the song is in: the first non-drum one. */
function keyStaff(score: Score): alphaTab.model.Staff {
  for (const track of score.tracks) for (const staff of track.staves) if (!staff.isPercussion) return staff;
  return score.tracks[0]!.staves[0]!;
}

/** The ratio-0 tempo change on the bar, which is what alphaTex writes as the bar's `\tempo`. */
function ownTempo(mb: alphaTab.model.MasterBar): alphaTab.model.Automation | undefined {
  return mb.tempoAutomations.find(a => a.ratioPosition === 0);
}

/**
 * Sets the tempo the bar starts at; `null` removes the bar's own tempo so the previous one
 * carries on. Tempo changes later in the bar are left alone. The first bar always keeps one:
 * that is the song's tempo (`score.tempo` reads it).
 */
export function setTempo(score: Score, barIndex: number, bpm: number | null): void {
  const mb = masterBarAt(score, barIndex);
  if (bpm === null) {
    if (barIndex === 0) throw new EditError('The first bar needs a tempo.');
    mb.tempoAutomations = mb.tempoAutomations.filter(a => a.ratioPosition !== 0);
    return;
  }
  if (!Number.isInteger(bpm) || bpm < 20 || bpm > 400) {
    throw new EditError('Tempo must be a whole number from 20 to 400.');
  }
  const own = ownTempo(mb);
  if (own) own.value = bpm;
  else mb.tempoAutomations.unshift(M.Automation.buildTempoAutomation(false, 0, bpm, 2));
}

/**
 * Bars from `barIndex` on that match it by `same`, up to the first one that differs:
 * a change applies "until the next change", as in Guitar Pro.
 */
function runFrom(score: Score, barIndex: number, same: (i: number) => boolean): number[] {
  const out: number[] = [];
  for (let i = barIndex; i < score.masterBars.length && same(i); i++) out.push(i);
  return out;
}

const DENOMINATORS = [1, 2, 4, 8, 16, 32];

/**
 * Changes the time signature from this bar up to the next bar that had a different one.
 * Notes are not moved, so bars can end up too long or short (`barLength` shows that).
 */
export function setTimeSignature(score: Score, barIndex: number, numerator: number, denominator: number): void {
  const mb = masterBarAt(score, barIndex);
  if (!Number.isInteger(numerator) || numerator < 1 || numerator > 32) {
    throw new EditError('The top number of a time signature must be from 1 to 32.');
  }
  if (!DENOMINATORS.includes(denominator)) {
    throw new EditError('The bottom number of a time signature must be 1, 2, 4, 8, 16 or 32.');
  }
  const num = mb.timeSignatureNumerator;
  const den = mb.timeSignatureDenominator;
  if (num === numerator && den === denominator) return;
  const mbs = score.masterBars;
  const run = runFrom(score, barIndex, i => mbs[i]!.timeSignatureNumerator === num && mbs[i]!.timeSignatureDenominator === den);
  for (const i of run) {
    mbs[i]!.timeSignatureNumerator = numerator;
    mbs[i]!.timeSignatureDenominator = denominator;
    mbs[i]!.timeSignatureCommon = false; // the C symbol only fits 4/4
  }
}

/**
 * Changes the key (-7 = 7 flats .. 7 = 7 sharps) from this bar up to the next key change.
 * The key lives on each staff's bar (`masterBar.keySignature` only reaches the first
 * track), so every staff of every track is set.
 */
export function setKey(score: Score, barIndex: number, key: number): void {
  masterBarAt(score, barIndex);
  if (!Number.isInteger(key) || key < -7 || key > 7) {
    throw new EditError('A key has from 7 flats to 7 sharps.');
  }
  const ref = keyStaff(score);
  const was = ref.bars[barIndex]!.keySignature;
  for (const i of runFrom(score, barIndex, i => ref.bars[i]!.keySignature === was)) {
    for (const track of score.tracks) {
      for (const staff of track.staves) {
        const bar = staff.bars[i];
        if (bar) bar.keySignature = key as alphaTab.model.KeySignature;
      }
    }
  }
}

export const MAX_SECTION_LENGTH = 60;

/** Names the section starting at this bar; empty text or `null` removes it. */
export function setSection(score: Score, barIndex: number, text: string | null): void {
  const mb = masterBarAt(score, barIndex);
  const name = (text ?? '').trim();
  if (name.length > MAX_SECTION_LENGTH) {
    throw new EditError(`A section name can be at most ${MAX_SECTION_LENGTH} characters.`);
  }
  if (!name) {
    mb.section = null;
    return;
  }
  if (!mb.section) {
    mb.section = new M.Section();
    mb.section.marker = '';
  }
  mb.section.text = name;
}

/**
 * Repeat signs on the bar. `end` is how many times the repeated part plays: 0 = no repeat
 * end, otherwise 2 to 16 (alphaTab's `repeatCount`; `isRepeatEnd` is `repeatCount > 0`).
 */
export function setRepeat(score: Score, barIndex: number, repeat: { start: boolean; end: number }): void {
  const mb = masterBarAt(score, barIndex);
  const end = repeat.end;
  if (end !== 0 && (!Number.isInteger(end) || end < 2 || end > 16)) {
    throw new EditError('A repeat plays from 2 to 16 times.');
  }
  mb.isRepeatStart = repeat.start === true;
  mb.repeatCount = end;
}

export interface BarStructure {
  /** The tempo the bar starts at, its own or carried over. */
  tempo: number;
  /** Whether the bar sets that tempo itself. */
  ownTempo: boolean;
  numerator: number;
  denominator: number;
  key: number;
  section: string | null;
  repeatStart: boolean;
  /** 0 = no repeat end, else how many times the repeated part plays. */
  repeatEnd: number;
}

/** The bar's current values, as the structure ops take them. */
export function barStructure(score: Score, barIndex: number): BarStructure {
  const mb = masterBarAt(score, barIndex);
  let tempo = 120; // alphaTab's default for a song without any tempo
  // A change later in an earlier bar is still in force at the start of this one.
  for (let i = 0; i < barIndex; i++) {
    const autos = score.masterBars[i]!.tempoAutomations;
    if (autos.length > 0) tempo = autos[autos.length - 1]!.value;
  }
  const own = ownTempo(mb);
  if (own) tempo = own.value;
  return {
    tempo,
    ownTempo: own !== undefined,
    numerator: mb.timeSignatureNumerator,
    denominator: mb.timeSignatureDenominator,
    key: keyStaff(score).bars[barIndex]!.keySignature,
    section: mb.section ? mb.section.text : null,
    repeatStart: mb.isRepeatStart,
    repeatEnd: mb.repeatCount
  };
}

export const MAX_TRACK_NAME_LENGTH = 40;

/** Diff matches tracks by name first, so names must be unique (ignoring case). */
function checkTrackName(score: Score, name: string, except?: alphaTab.model.Track): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed.length < 1 || trimmed.length > MAX_TRACK_NAME_LENGTH) {
    throw new EditError(`A track name must be 1 to ${MAX_TRACK_NAME_LENGTH} characters.`);
  }
  const lower = trimmed.toLowerCase();
  if (score.tracks.some(t => t !== except && t.name.trim().toLowerCase() === lower)) {
    throw new EditError(`There is already a track called "${trimmed}".`);
  }
  return trimmed;
}

function checkMidi(value: number, what: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 127) throw new EditError(`${what} must be from 0 to 127.`);
}

/** MIDI notes, highest string first (as in `staff.stringTuning.tunings`). */
function checkTuning(tuning: number[]): void {
  if (!Array.isArray(tuning) || tuning.length === 0) throw new EditError('A tuning needs at least one string.');
  for (const note of tuning) checkMidi(note, 'Each string note');
}

/** `finish` names a known tuning ("Guitar Dropped D Tuning"), as import does; export writes the name. */
function tuningOf(notes: number[]): alphaTab.model.Tuning {
  const tuning = new M.Tuning('', [...notes], false);
  tuning.finish();
  return tuning;
}

const DRUM_CHANNEL = 9;

/**
 * Appends a tab track of whole-rest bars. Only appending: canonical track files are named
 * by position, so inserting would rename every later track's file. It plays on the two
 * lowest MIDI channels no other track uses (never the drum channel).
 */
export function addTrack(score: Score, spec: { name: string; tuning: number[]; program: number }): void {
  const name = checkTrackName(score, spec.name);
  checkTuning(spec.tuning);
  checkMidi(spec.program, 'The instrument');
  const used = new Set(score.tracks.flatMap(t => [t.playbackInfo.primaryChannel, t.playbackInfo.secondaryChannel]));
  const free = [...Array(16).keys()].filter(c => c !== DRUM_CHANNEL && !used.has(c));
  if (free.length < 2) throw new EditError('This song has no playback channels left for another track.');

  const track = new M.Track();
  track.name = name;
  track.shortName = name;
  track.playbackInfo.program = spec.program;
  track.playbackInfo.primaryChannel = free[0]!;
  track.playbackInfo.secondaryChannel = free[1]!;
  const staff = new M.Staff();
  staff.showTablature = true;
  staff.showStandardNotation = true;
  staff.stringTuning = tuningOf(spec.tuning);
  track.addStaff(staff);
  const ref = keyStaff(score);
  score.masterBars.forEach((_, i) => {
    const bar = new M.Bar();
    bar.keySignature = ref.bars[i]!.keySignature;
    bar.keySignatureType = ref.bars[i]!.keySignatureType;
    const voice = new M.Voice();
    bar.addVoice(voice);
    voice.addBeat(restLike(undefined, D.Whole));
    staff.addBar(bar);
  });
  score.addTrack(track);
  refinish(score);
}

/**
 * Removes the track. The first track left may not be drums: alphaTex then reads a bar's
 * `\tempo 140` followed by a quoted drum note as a tempo with a label, so the song would
 * change on every save.
 */
export function removeTrack(score: Score, trackIndex: number): void {
  trackAt(score, trackIndex);
  if (score.tracks.length === 1) throw new EditError('A song needs at least one track.');
  if (score.tracks[trackIndex === 0 ? 1 : 0]!.isPercussion) {
    throw new EditError("The drum track can't become the first track. Remove the drums first, or keep this track.");
  }
  score.tracks.splice(trackIndex, 1);
  score.tracks.forEach((t, i) => (t.index = i));
  refinish(score);
}

/**
 * Retunes the track. Frets stay, so the sounding notes change (as in Guitar Pro). A new
 * string count adds or drops strings at the low end (6 to 7-string, 4 to 5-string bass),
 * so every note keeps its string counted from the top; notes on a dropped string refuse.
 */
export function setTuning(score: Score, trackIndex: number, tuning: number[]): void {
  const track = trackAt(score, trackIndex);
  if (track.isPercussion) throw new EditError("Drum tracks don't have a tuning.");
  checkTuning(tuning);
  const count = track.staves[0]!.tuning.length;
  const shift = tuning.length - count;
  const staves = track.staves.filter(staff => staff.tuning.length === count);
  const notes = notesOf(score).filter(n => staves.includes(n.beat.voice.bar.staff));
  if (shift < 0 && notes.some(n => n.string + shift < 1)) {
    throw new EditError('Move or delete the notes on the strings being removed first.');
  }
  for (const staff of staves) staff.stringTuning = tuningOf(tuning);
  if (shift === 0) return;
  for (const n of notes) n.beat.noteStringLookup.delete(n.string);
  for (const n of notes) {
    n.string += shift;
    n.beat.noteStringLookup.set(n.string, n);
  }
  refinish(score);
}

/** Sets the track's General MIDI instrument (zero-based program). Only playback changes. */
export function setProgram(score: Score, trackIndex: number, program: number): void {
  const track = trackAt(score, trackIndex);
  if (track.isPercussion) throw new EditError("Drum tracks don't have an instrument to choose.");
  checkMidi(program, 'The instrument');
  track.playbackInfo.program = program;
}

/** Renames the track. alphaTex also stores a short name; it follows the name. */
export function renameTrack(score: Score, trackIndex: number, name: string): void {
  const track = trackAt(score, trackIndex);
  const trimmed = checkTrackName(score, name, track);
  track.name = trimmed;
  track.shortName = trimmed;
}

/** The highest track volume a song file stores; 16 is full volume. */
export const MAX_TRACK_VOLUME = 16;

/** Sets the track's mixer volume, 0 to 16 as song files store it. Only playback changes. */
export function setTrackVolume(score: Score, trackIndex: number, volume: number): void {
  const track = trackAt(score, trackIndex);
  if (!Number.isInteger(volume) || volume < 0 || volume > MAX_TRACK_VOLUME) {
    throw new EditError(`A track's volume runs from 0 to ${MAX_TRACK_VOLUME}.`);
  }
  track.playbackInfo.volume = volume;
}

/**
 * Whether `next` differs from `shown` (a score read from `shownText`) only in track
 * volumes, so the editor can update the loaded score instead of drawing a new one (which
 * would stop playback). Checked by giving `next` the shown volumes for a moment and
 * comparing it with `shownText` as exportAlphaTex writes it: the text a version was
 * loaded with can be laid out differently. `next` is left as it was.
 */
export function onlyVolumesDiffer(shown: Score, next: Score, shownText: string): boolean {
  if (shown.tracks.length !== next.tracks.length) return false;
  const wanted = next.tracks.map(t => t.playbackInfo.volume);
  if (wanted.every((v, i) => v === shown.tracks[i]!.playbackInfo.volume)) return false;
  next.tracks.forEach((t, i) => (t.playbackInfo.volume = shown.tracks[i]!.playbackInfo.volume));
  const same = exportAlphaTex(next) === exportAlphaTex(importAlphaTex(shownText));
  next.tracks.forEach((t, i) => (t.playbackInfo.volume = wanted[i]!));
  return same;
}

// ---- Ranges: several beats at once (#34) ----

/**
 * A run of beats in one staff's voice: everything from `from` to `to` (either way round),
 * across bars. The editor's selection: the cursor is one end.
 */
export interface BeatRange {
  from: BeatPosition;
  to: BeatPosition;
}

function rangeEnds(range: BeatRange): [BeatPosition, BeatPosition] {
  const { from, to } = range;
  if (from.track !== to.track || from.staff !== to.staff || from.voice !== to.voice) {
    throw new EditError('A selection has to stay on one track.');
  }
  const forward = from.bar < to.bar || (from.bar === to.bar && from.beat <= to.beat);
  return forward ? [from, to] : [to, from];
}

/** The range's beats in order. A voice's placeholder (an empty bar's stand-in) is left out. */
export function beatsInRange(score: Score, range: BeatRange): Beat[] {
  const [start, end] = rangeEnds(range);
  const first = beatAt(score, start);
  beatAt(score, end);
  const bars = first.voice.bar.staff.bars;
  const out: Beat[] = [];
  for (let b = start.bar; b <= end.bar; b++) {
    const beats = bars[b]!.voices[start.voice]?.beats ?? [];
    const last = b === end.bar ? end.beat : beats.length - 1;
    for (let i = b === start.bar ? start.beat : 0; i <= last; i++) {
      if (!beats[i]!.isEmpty) out.push(beats[i]!);
    }
  }
  return out;
}

function notesInRange(score: Score, range: BeatRange): Note[] {
  const notes = beatsInRange(score, range).flatMap(b => b.notes);
  if (notes.length === 0) throw new EditError('There are no notes in the selection.');
  return notes;
}

function positionOf(note: Note): NotePosition {
  const beat = note.beat;
  return {
    track: beat.voice.bar.staff.track.index,
    staff: beat.voice.bar.staff.index,
    bar: beat.voice.bar.index,
    voice: beat.voice.index,
    beat: beat.index,
    string: note.string
  };
}

/** Removes every note in the range, leaving rests of the same lengths. */
export function clearRange(score: Score, range: BeatRange): void {
  const notes = beatsInRange(score, range).flatMap(b => [...b.notes]);
  if (notes.length === 0) return;
  for (const note of notes) removeNote(note);
  settle(score);
}

/**
 * Removes the range's beats; later beats in each bar move up. A bar left with no beats
 * gets a whole rest (alphaTab's full-bar rest; a second voice gets its empty stand-in),
 * since a bar can't be empty.
 */
export function deleteRange(score: Score, range: BeatRange): void {
  const doomed = new Set(beatsInRange(score, range));
  for (const beat of doomed) for (const n of beat.notes) untie(n);
  for (const voice of new Set([...doomed].map(b => b.voice))) {
    const left = voice.beats.filter(b => !doomed.has(b));
    voice.beats = left.length > 0 ? left : [voice.index === 0 ? restLike(voice.beats[0], D.Whole) : placeholder()];
  }
  refinish(score);
}

export function setRangeDuration(score: Score, range: BeatRange, duration: Duration): void {
  if (!DURATIONS.includes(duration)) throw new EditError('That note length is not available.');
  for (const beat of beatsInRange(score, range)) beat.duration = duration;
}

/** Dots every beat, or undots them all if every one is already dotted. */
export function toggleRangeDot(score: Score, range: BeatRange): void {
  const beats = beatsInRange(score, range);
  const on = !beats.every(b => b.dots > 0);
  for (const beat of beats) beat.dots = on ? 1 : 0;
}

/** Makes every beat a triplet, or a plain beat if every one already is one. */
export function toggleRangeTriplet(score: Score, range: BeatRange): void {
  const beats = beatsInRange(score, range);
  const on = !beats.every(b => b.tupletNumerator === 3 && b.tupletDenominator === 2);
  for (const beat of beats) {
    beat.tupletNumerator = on ? 3 : -1;
    beat.tupletDenominator = on ? 2 : -1;
  }
}

/**
 * Turns the effect on for every note in the range, or off if every one already has it
 * (Guitar Pro's rule for a mixed selection). Notes that can't take it, such as a slide
 * with no next note, are skipped; it is refused only if none can.
 */
export function toggleRangeEffect(score: Score, range: BeatRange, effect: NoteEffect): void {
  if (!NOTE_EFFECTS.includes(effect)) throw new EditError('That technique is not available.');
  const notes = notesInRange(score, range);
  const on = !notes.every(n => hasEffect(n, effect));
  for (const note of notes) {
    try {
      setEffect(score, note, positionOf(note), effect, on);
    } catch (error) {
      if (!(error instanceof EditError)) throw error;
    }
  }
  settle(score);
  if (on && !notes.some(n => hasEffect(n, effect))) {
    throw new EditError("None of the selected notes can take that technique.");
  }
}

/** Moves every fret in the range up or down by `delta`; refused if any would leave the neck. */
export function shiftFrets(score: Score, range: BeatRange, delta: number): void {
  if (isDrums(score, range.from)) throw new EditError("Drum hits don't have frets to shift.");
  const seen = new Set<Note>();
  const notes: Note[] = [];
  // Tied notes share one fret, so a chain moves together, even past the range.
  for (const note of notesInRange(score, range)) {
    const chain = tieChain(note);
    if (seen.has(chain[0]!)) continue;
    seen.add(chain[0]!);
    notes.push(...chain);
  }
  if (notes.some(n => n.fret + delta < 0 || n.fret + delta > MAX_FRET)) {
    throw new EditError(`That would take a note past fret ${delta > 0 ? MAX_FRET : 0}.`);
  }
  for (const note of notes) note.fret += delta;
  settle(score);
}

/**
 * Copies the range. Whole bars (every beat of the first and last bar) copy all their voices
 * and paste over bars; anything less copies the beats, which paste by insertion. Ties
 * reaching outside the copy are not part of it.
 */
export function copyRange(score: Score, range: BeatRange): BarClip {
  const [start, end] = rangeEnds(range);
  beatsInRange(score, range);
  // Work on a copy so moving beats into the clip leaves `score` untouched.
  const copy = importAlphaTex(exportAlphaTex(score));
  const staff = copy.tracks[start.track]!.staves[start.staff]!;
  const lastBeat = (staff.bars[end.bar]!.voices[end.voice]?.beats.length ?? 1) - 1;
  const whole = start.beat === 0 && end.beat === lastBeat;
  const taken = new Set(whole ? [] : beatsInRange(copy, { from: start, to: end }));
  const mini = new alphaTab.model.Score();
  const track = new alphaTab.model.Track();
  mini.addTrack(track);
  const miniStaff = new alphaTab.model.Staff();
  track.addStaff(miniStaff);
  miniStaff.stringTuning.tunings = [...staff.tuning];
  miniStaff.isPercussion = staff.isPercussion;
  // Drum notes point into their track's drum list, so the clip carries that list.
  track.percussionArticulations = [...staff.track.percussionArticulations];
  const moved: Beat[] = [];
  for (let b = start.bar; b <= end.bar; b++) {
    const bar = staff.bars[b]!;
    const mb = new alphaTab.model.MasterBar();
    mb.timeSignatureNumerator = bar.masterBar.timeSignatureNumerator;
    mb.timeSignatureDenominator = bar.masterBar.timeSignatureDenominator;
    mini.addMasterBar(mb);
    const miniBar = new alphaTab.model.Bar();
    miniStaff.addBar(miniBar);
    const voices = whole ? bar.voices : [bar.voices[start.voice]!];
    for (const voice of voices) {
      const miniVoice = new alphaTab.model.Voice();
      miniBar.addVoice(miniVoice);
      const beats = whole ? voice.beats : voice.beats.filter(beat => taken.has(beat));
      for (const beat of beats) moved.push(beat);
      if (beats.length === 0) miniVoice.addBeat(placeholder());
      for (const beat of beats) {
        beat.previousBeat = null;
        beat.nextBeat = null;
        miniVoice.addBeat(beat);
      }
    }
  }
  const inside = new Set(moved);
  for (const beat of moved) {
    for (const n of beat.notes) {
      if (n.tieOrigin && !inside.has(n.tieOrigin.beat)) untie(n.tieOrigin);
      if (n.tieDestination && !inside.has(n.tieDestination.beat)) untie(n);
    }
  }
  mini.finish(new alphaTab.Settings());
  return {
    strings: staff.tuning.length,
    tex: exportAlphaTex(mini),
    ...(whole ? {} : { beats: true }),
    ...(staff.isPercussion ? { drums: true } : {})
  };
}

/**
 * Pastes the clip at the position. Whole bars replace that many bars from the position's
 * bar, in this one staff (clef, key and other bar settings stay); beats are inserted before
 * the position's beat, so nothing is overwritten. Ties across the pasted edges are broken.
 */
export function pasteClip(score: Score, pos: BeatPosition, clip: BarClip): void {
  const bar = barAt(score, pos);
  const staff = bar.staff;
  const strings = staff.tuning.length;
  if (!!clip?.drums !== staff.isPercussion) {
    throw new EditError(staff.isPercussion ? 'Only drums paste into a drum track.' : "Drums don't paste into this track.");
  }
  if (clip?.strings !== strings) {
    throw new EditError(`The copy is from a ${clip?.strings}-string track; this one has ${strings} strings.`);
  }
  let bars: Bar[] | undefined;
  try {
    bars = importAlphaTex(clip.tex).tracks[0]?.staves[0]?.bars;
  } catch {
    // fall through
  }
  if (!bars?.length) throw new EditError("The copy can't be read.");
  if (staff.isPercussion) {
    // Re-point each hit from the clip's drum list into this track's.
    const from = bars[0]!.staff.track.percussionArticulations;
    for (const b of bars) {
      for (const v of b.voices) {
        for (const beat of v.beats) {
          for (const n of beat.notes) {
            n.percussionArticulation = staff.track.getOrRegisterPercussionArticulation(from[n.percussionArticulation]!);
          }
        }
      }
    }
  }
  // The clip's small score starts with the default instrument; keep the track's own.
  for (const from of bars) {
    for (const voice of from.voices) {
      for (const beat of voice.beats) {
        beat.automations = beat.automations.filter(a => a.type !== alphaTab.model.AutomationType.Instrument);
      }
    }
  }
  if (clip.beats) {
    const target = beatAt(score, pos);
    const voice = target.voice;
    const beats = bars.flatMap(b => (b.voices[0]?.beats ?? []).filter(beat => !beat.isEmpty));
    untieInto([target]);
    if (voice.beats.every(b => b.isEmpty)) voice.beats = beats;
    else voice.beats.splice(target.index, 0, ...beats);
  } else {
    if (pos.bar + bars.length > staff.bars.length) {
      throw new EditError(
        `Pasting ${bars.length} bars needs ${bars.length} bars from here; add bars first.`
      );
    }
    bars.forEach((from, i) => {
      const into = staff.bars[pos.bar + i]!;
      if (from.voices.slice(into.voices.length).some(v => v.beats.some(b => !b.isEmpty))) {
        throw new EditError('The copied bar has more voices than this track.');
      }
    });
    bars.forEach((from, i) => {
      const into = staff.bars[pos.bar + i]!;
      for (const voice of into.voices) {
        for (const beat of voice.beats) for (const n of beat.notes) untie(n);
      }
      into.voices.forEach((voice, v) => {
        voice.beats = from.voices[v]?.beats ?? [];
      });
    });
  }
  refinish(score);
}
