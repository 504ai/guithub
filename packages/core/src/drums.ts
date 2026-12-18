import * as alphaTab from '@coderline/alphatab';

type Beat = alphaTab.model.Beat;
type Note = alphaTab.model.Note;
type Score = alphaTab.model.Score;
type InstrumentArticulation = alphaTab.model.InstrumentArticulation;

const known = new Map<number, InstrumentArticulation | null>();

/**
 * alphaTab's drum for a drum number (Guitar Pro's ids, mostly the General MIDI note), or
 * null when alphaTab has none.
 */
export function drumArticulation(id: number): InstrumentArticulation | null {
  if (!Number.isInteger(id) || id < 0 || id > 127) return null;
  if (!known.has(id)) {
    // shortcut: alphaTab keeps its drum map internal, so read one note of it back; use its API if one is exported.
    const importer = new alphaTab.importer.AlphaTexImporter();
    importer.initFromString(`\\track "D"\n\\instrument percussion\n:4 ${id} |`, new alphaTab.Settings());
    let found: InstrumentArticulation | null = null;
    try {
      found = importer.readScore().tracks[0]?.percussionArticulations[0] ?? null;
    } catch {
      // not a drum alphaTab knows
    }
    known.set(id, found);
  }
  return known.get(id)!;
}

/** The drum number of a note on a drum staff (its articulation's id, not its index in the track). */
export function drumId(note: Note): number {
  const track = note.beat.voice.bar.staff.track;
  return track.percussionArticulations[note.percussionArticulation]?.id ?? note.percussionArticulation;
}

/**
 * The tab line (1 = top) a drum is drawn on, by where it sits on the notation staff:
 * cymbals on top, then toms high to low with the snare among them, kick at the bottom.
 */
function lineFor(note: Note): number {
  const staffLine = note.beat.voice.bar.staff.track.percussionArticulations[note.percussionArticulation]?.staffLine ?? 3;
  return 1 + [0, 2, 3, 4, 6].filter(t => staffLine > t).length;
}

/**
 * Puts each drum hit of the beat on its tab line. alphaTex keeps no line for drum notes,
 * so every import does this; two hits that want one line share out the nearest free lines.
 */
export function placeDrums(beat: Beat): void {
  const lines = beat.voice.bar.staff.tuning.length;
  if (lines === 0) return;
  const notes = [...beat.notes].sort((a, b) => lineFor(a) - lineFor(b) || drumId(a) - drumId(b));
  const used = new Set<number>();
  beat.noteStringLookup.clear();
  const all = [...Array(lines).keys()].map(i => i + 1);
  for (const note of notes) {
    const want = Math.min(lines, lineFor(note));
    // More hits than lines (rare) share the last one; the number still shows.
    const line = all.filter(l => !used.has(l)).sort((a, b) => Math.abs(a - want) - Math.abs(b - want) || a - b)[0] ?? want;
    used.add(line);
    // alphaTab counts strings from the bottom line up.
    note.string = lines + 1 - line;
    beat.noteStringLookup.set(note.string, note);
  }
}

/** Places the drum hits of every drum staff in the score. */
export function placeAllDrums(score: Score): void {
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      if (!staff.isPercussion) continue;
      for (const bar of staff.bars) for (const voice of bar.voices) for (const beat of voice.beats) placeDrums(beat);
    }
  }
}
