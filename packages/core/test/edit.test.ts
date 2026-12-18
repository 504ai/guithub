import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as alphaTab from '@coderline/alphatab';
import {
  DURATIONS,
  EditError,
  MAX_FRET,
  NOTE_EFFECTS,
  addNote,
  addTrack,
  beatsInRange,
  clearRange,
  copyRange,
  deleteRange,
  pasteClip,
  setRangeDuration,
  shiftFrets,
  toggleRangeDot,
  toggleRangeEffect,
  toggleRangeTriplet,
  barLength,
  barStructure,
  canonicalizeScore,
  copyBar,
  deleteBar,
  deleteBeat,
  deleteNote,
  diffSongs,
  drumId,
  exportAlphaTex,
  importAlphaTex,
  insertBar,
  insertBeat,
  noteEffects,
  pasteBar,
  removeTrack,
  renameTrack,
  setDuration,
  setFret,
  setBend,
  setKey,
  setRepeat,
  setRest,
  setSection,
  setString,
  setTempo,
  setTimeSignature,
  onlyVolumesDiffer,
  setTrackVolume,
  setProgram,
  setTuning,
  toggleDot,
  toggleNoteEffect,
  toggleTriplet
} from '../src/index.js';
import { FIXTURES } from './helpers.js';

type Score = alphaTab.model.Score;

const atex = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

/** Canonical lines after the editor's export -> import step. */
function lines(score: Score): string[][] {
  return canonicalizeScore(importAlphaTex(exportAlphaTex(score))).tracks.map(t => t.lines);
}

/** Applies the edit and returns the changed bar lines as [track, bar, newLine]. */
function changed(text: string, edit: (score: Score) => void): [number, number, string][] {
  const before = lines(importAlphaTex(text));
  const score = importAlphaTex(text);
  edit(score);
  const after = lines(score);
  const out: [number, number, string][] = [];
  after.forEach((track, t) =>
    track.forEach((line, b) => {
      if (line !== before[t]![b]) out.push([t, b, line]);
    })
  );
  return out;
}

const at = (bar: number, beat: number, string = 1, track = 0) => ({ track, staff: 0, bar, voice: 0, beat, string });

// Model string 1 is the lowest string; canonical lines show it as the 6th ("6/fret").
const SONG_A = atex('song-a.atex');

describe('note edits on song-a', () => {
  it('setFret changes only that bar', () => {
    const c = changed(SONG_A, s => setFret(s, at(0, 0), 9));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toMatch(/^v0: 8\[6\/9\]/);
  });

  it('setString moves the note and keeps its fret', () => {
    const c = changed(SONG_A, s => setString(s, at(0, 0), 2));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toMatch(/^v0: 8\[5\/3\]/);
  });

  it('addNote turns a rest into a note beat', () => {
    // bar 2 ends with a quarter rest (beat 4)
    const c = changed(SONG_A, s => addNote(s, at(2, 4), 0));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 2]]);
    expect(c[0]![2]).toMatch(/4\[6\/0\]$/);
  });

  it('addNote adds to a chord', () => {
    const c = changed(SONG_A, s => addNote(s, at(2, 0, 1), 3));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 2]]);
    expect(c[0]![2]).toContain('v0: 4[6/3 5/3 4/3] ');
  });

  it('deleteNote leaves a rest of the same duration', () => {
    const c = changed(SONG_A, s => deleteNote(s, at(0, 0)));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toMatch(/^v0: 8r /);
  });

  it('setRest clears a chord', () => {
    const c = changed(SONG_A, s => setRest(s, { track: 0, staff: 0, bar: 2, voice: 0, beat: 0 }));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 2]]);
    expect(c[0]![2]).toMatch(/^v0: 4r /);
  });

  it('setRest on a rest is a no-op', () => {
    expect(changed(SONG_A, s => setRest(s, at(2, 4)))).toEqual([]);
  });

  it('edits the second track', () => {
    const c = changed(SONG_A, s => setFret(s, at(2, 0, 1, 1), 0));
    expect(c.map(([t, b]) => [t, b])).toEqual([[1, 2]]);
    expect(c[0]![2]).toMatch(/^v0: 8\[4\/0\]/);
  });
});

describe('effects survive edits', () => {
  const SONG_B = atex('song-b-complex.atex');
  it('setFret keeps palm mute', () => {
    const c = changed(SONG_B, s => setFret(s, at(0, 0), 7));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toContain('[6/7P]');
  });
  it('setString keeps palm mute', () => {
    const c = changed(SONG_B, s => setString(s, at(0, 0), 3));
    expect(c[0]![2]).toContain('[4/3P]');
  });
});

describe('ties', () => {
  // string 5 (model 2): fret 5 on bar 0 beat 3, tied into bar 1 beat 0
  const TIED = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 3.6 3.6 5.5 5.5{t} | 5.5{t} r 2.1 2.1 |`;

  it('setFret on a destination changes the whole chain', () => {
    const c = changed(TIED, s => setFret(s, at(1, 0, 2), 7));
    expect(c.map(([t, b]) => [t, b])).toEqual([
      [0, 0],
      [0, 1]
    ]);
    expect(c[0]![2]).toContain('4[5/7] 4[5/7T]');
    expect(c[1]![2]).toMatch(/^v0: 4\[5\/7T\]/);
  });

  it('setFret on the origin propagates forward', () => {
    const c = changed(TIED, s => setFret(s, at(0, 2, 2), 0));
    expect(c.map(([t, b]) => [t, b])).toEqual([
      [0, 0],
      [0, 1]
    ]);
    expect(c[1]![2]).toMatch(/^v0: 4\[5\/0T\]/);
  });

  it('setString moves the chain together', () => {
    const c = changed(TIED, s => setString(s, at(0, 3, 2), 3));
    expect(c[0]![2]).toContain('4[4/5] 4[4/5T]');
    expect(c[1]![2]).toMatch(/^v0: 4\[4\/5T\]/);
  });

  it('setString refuses when the chain cannot move', () => {
    const blocked = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 3.6 3.6 5.5 5.5{t} | (5.5{t} 2.4) r 2.1 2.1 |`;
    const score = importAlphaTex(blocked);
    expect(() => setString(score, at(0, 3, 2), 3)).toThrow(EditError);
  });

  it('deleteNote breaks the tie and leaves the next note plain', () => {
    const c = changed(TIED, s => deleteNote(s, at(0, 3, 2)));
    expect(c[0]![2]).toMatch(/4\[5\/5\] 4r$/);
    expect(c[1]![2]).toMatch(/^v0: 4\[5\/5\] /);
  });

  it('deleting the middle of a chain does not re-tie to an older note', () => {
    const c = changed(TIED, s => deleteNote(s, at(0, 3, 2)));
    expect(c[1]![2]).not.toContain('T');
  });

  it('addNote inside a tie span breaks the spanned tie', () => {
    const spanned = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 5.5 r 5.5{t} r |`;
    const c = changed(spanned, s => addNote(s, at(0, 1, 2), 9));
    expect(c[0]![2]).toMatch(/^v0: 4\[5\/5\] 4\[5\/9\] 4\[5\/5\] 4r/);
  });
});

describe('refusals', () => {
  const refuse = (text: string, edit: (s: Score) => void) => {
    const score = importAlphaTex(text);
    expect(() => edit(score)).toThrow(EditError);
  };
  it('refuses missing positions', () => {
    refuse(SONG_A, s => setFret(s, at(99, 0), 1));
    refuse(SONG_A, s => setFret(s, { ...at(0, 0), track: 9 }, 1));
    refuse(SONG_A, s => setFret(s, at(0, 99), 1));
    refuse(SONG_A, s => deleteNote(s, at(0, 0, 4)));
    refuse(SONG_A, s => setRest(s, { ...at(0, 0), voice: 5 }));
  });
  it('refuses bad frets', () => {
    refuse(SONG_A, s => setFret(s, at(0, 0), MAX_FRET + 1));
    refuse(SONG_A, s => setFret(s, at(0, 0), -1));
    refuse(SONG_A, s => addNote(s, at(0, 0, 3), 1.5));
  });
  it('refuses occupied strings', () => {
    refuse(SONG_A, s => addNote(s, at(2, 0, 2), 1));
    refuse(SONG_A, s => setString(s, at(2, 0, 2), 3));
    expect(() => addNote(importAlphaTex(SONG_A), at(2, 0, 2), 1)).toThrow(
      'String 5 already has a note on this beat.'
    );
  });
  it('refuses strings outside the tuning', () => {
    refuse(SONG_A, s => setString(s, at(0, 0), 7));
    refuse(SONG_A, s => setString(s, at(0, 0), 0));
    refuse(SONG_A, s => addNote(s, at(0, 0, 5, 1), 0)); // bass has 4 strings
  });
});

const SONG_B = atex('song-b-complex.atex');
const beatAt = (bar: number, beat: number, track = 0, voice = 0) => ({ track, staff: 0, bar, voice, beat });

interface Canon {
  structure: string[];
  tracks: string[][];
}
const canon = (score: Score): Canon => {
  const c = canonicalizeScore(importAlphaTex(exportAlphaTex(score)));
  return { structure: [...c.structure], tracks: c.tracks.map(t => [...t.lines]) };
};
const stable = (score: Score) => {
  const text = exportAlphaTex(score);
  expect(exportAlphaTex(importAlphaTex(text))).toBe(text);
};
const spliced = (lines: string[], at: number, remove: number, ...add: string[]) => {
  const out = [...lines];
  out.splice(at, remove, ...add);
  return out;
};
const TIED_ACROSS = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 3.6 3.6 5.5 5.5{t} | 5.5{t} r 2.1 2.1 |`;

describe('durations', () => {
  it('setDuration changes only that bar', () => {
    const c = changed(SONG_A, s => setDuration(s, beatAt(0, 0), DURATIONS[2]!));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toMatch(/^v0: 4\[6\/3\] 8\[6\/5\]/);
  });

  it('toggleDot adds and removes a dot', () => {
    const c = changed(SONG_A, s => toggleDot(s, beatAt(0, 0)));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toMatch(/^v0: 8\.\[6\/3\] 8\[6\/5\]/);
    expect(
      changed(SONG_A, s => {
        toggleDot(s, beatAt(0, 0));
        toggleDot(s, beatAt(0, 0));
      })
    ).toEqual([]);
  });

  it('toggleDot clears a double dot', () => {
    const text = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 3.6{dd} 3.6 :16 3.6 |`;
    const c = changed(text, s => toggleDot(s, beatAt(0, 0)));
    expect(c[0]![2]).toMatch(/^v0: 4\[6\/3\] /);
  });

  it('toggleTriplet adds and removes 3:2', () => {
    const c = changed(SONG_A, s => toggleTriplet(s, beatAt(0, 1)));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toMatch(/^v0: 8\[6\/3\] 8t3:2\[6\/5\] 8\[5\/3h\]/);
    // song-b bar 4 opens with a 3:2 quarter triplet
    const off = changed(SONG_B, s => toggleTriplet(s, beatAt(4, 0)));
    expect(off.map(([t, b]) => [t, b])).toEqual([[0, 4]]);
    expect(off[0]![2]).toMatch(/^v0: 4\[6\/3\] 4t3:2\[6\/5\]/);
  });

  it('refuses durations the editor does not offer', () => {
    const score = importAlphaTex(SONG_B);
    expect(() => setDuration(score, beatAt(0, 0), 128 as alphaTab.model.Duration)).toThrow(EditError);
  });
});

describe('beats', () => {
  it('insertBeat adds a rest of the same length after the beat', () => {
    const c = changed(SONG_A, s => insertBeat(s, beatAt(0, 0)));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toBe('v0: 8[6/3] 8r 8[6/5] 8[5/3h] 8[5/5]');
  });

  it('insertBeat copies dots and triplets', () => {
    const c = changed(SONG_B, s => insertBeat(s, beatAt(4, 2)));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 4]]);
    expect(c[0]![2]).toBe('v0: 4t3:2[6/3] 4t3:2[6/5] 4t3:2[6/7] 4t3:2r 4r');
  });

  it('insertBeat after the last beat of a bar stays in that bar', () => {
    const c = changed(SONG_A, s => insertBeat(s, beatAt(0, 3)));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toMatch(/8\[5\/5\] 8r$/);
  });

  it('deleteBeat removes the beat', () => {
    const c = changed(SONG_A, s => deleteBeat(s, beatAt(0, 1)));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toBe('v0: 8[6/3] 8[5/3h] 8[5/5]');
  });

  it('deleteBeat breaks ties out of it', () => {
    const c = changed(TIED_ACROSS, s => deleteBeat(s, beatAt(0, 3)));
    expect(c[0]![2]).toBe('v0: 4[6/3] 4[6/3] 4[5/5]');
    expect(c[1]![2]).toMatch(/^v0: 4\[5\/5\] /);
  });

  it('a rest inserted between tied notes breaks the tie', () => {
    const c = changed(TIED_ACROSS, s => insertBeat(s, beatAt(0, 2)));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toBe('v0: 4[6/3] 4[6/3] 4[5/5] 4r 4[5/5]');
  });

  it('refuses deleting the only beat', () => {
    const score = importAlphaTex(String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:1 3.6 | 3.6 |`);
    expect(() => deleteBeat(score, beatAt(0, 0))).toThrow('Make it a rest instead');
  });
});

describe('bars', () => {
  it('insertBar in the middle adds one rest bar to every track and to structure', () => {
    const before = canon(importAlphaTex(SONG_B));
    const score = importAlphaTex(SONG_B);
    insertBar(score, 2); // before the 6/8 -> 4/4 change: the new bar continues 6/8
    const after = canon(score);
    expect(after.tracks).toEqual(before.tracks.map(t => spliced(t, 2, 0, 'v0: 1r')));
    expect(after.structure).toEqual(spliced(before.structure, 2, 0, '-'));
    expect(barLength(score, { track: 0, staff: 0, bar: 2 })).toEqual({ actual: 2880, expected: 2880 });
    stable(score);
  });

  it('insertBar after a repeat start does not copy it', () => {
    const before = canon(importAlphaTex(SONG_B));
    const score = importAlphaTex(SONG_B);
    insertBar(score, 1);
    expect(canon(score).structure).toEqual(spliced(before.structure, 1, 0, '-'));
  });

  it('insertBar appends', () => {
    const before = canon(importAlphaTex(SONG_A));
    const score = importAlphaTex(SONG_A);
    insertBar(score, 4);
    const after = canon(score);
    expect(after.tracks).toEqual(before.tracks.map(t => [...t, 'v0: 1r']));
    expect(after.structure).toEqual([...before.structure, '-']);
    stable(score);
  });

  it('insertBar at the start keeps the music and the starting tempo', () => {
    const before = canon(importAlphaTex(SONG_B));
    const score = importAlphaTex(SONG_B);
    insertBar(score, 0);
    const after = canon(score);
    expect(after.tracks).toEqual(before.tracks.map(t => ['v0: 1r', ...t]));
    expect(after.structure).toEqual(['ts=6/8 tempo=90 key=0', 'repeat-start', ...before.structure.slice(1)]);
    stable(score);
  });

  it('deleteBar removes one bar from every track and from structure', () => {
    const before = canon(importAlphaTex(SONG_A));
    const score = importAlphaTex(SONG_A);
    deleteBar(score, 1);
    const after = canon(score);
    expect(after.tracks).toEqual(before.tracks.map(t => spliced(t, 1, 1)));
    expect(after.structure).toEqual(spliced(before.structure, 1, 1));
    stable(score);
  });

  it('deleteBar moves a tempo change and a repeat start to the next bar', () => {
    const before = canon(importAlphaTex(SONG_B));
    const score = importAlphaTex(SONG_B);
    deleteBar(score, 3); // tempo 140
    deleteBar(score, 0); // repeat start; bar 1 closes the repeat
    const after = canon(score);
    expect(after.structure).toEqual(['ts=6/8 tempo=90 key=0 repeat-start repeat-end=2', 'ts=4/4', 'tempo=140']);
    expect(after.tracks).toEqual(before.tracks.map(t => [t[1], t[2], t[4]]));
    stable(score);
  });

  it('deleteBar breaks ties across it', () => {
    const tied = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 5.5 r r r | :1 5.5{t} | :4 5.5{t} r r r |`;
    const score = importAlphaTex(tied);
    deleteBar(score, 1);
    expect(canon(score).tracks[0]![1]).toBe('v0: 4[5/5] 4r 4r 4r');
    stable(score);
  });

  it('refuses deleting the only bar and bars that do not exist', () => {
    const score = importAlphaTex(String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:1 3.6 |`);
    expect(() => deleteBar(score, 0)).toThrow(EditError);
    expect(() => insertBar(score, 2)).toThrow(EditError);
    expect(() => deleteBar(score, 1)).toThrow(EditError);
  });

  it('handles a second voice', () => {
    const text = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
\voice
:4 3.6 3.6 3.6 3.6 | 3.6 3.6 3.6 3.6 |
\voice
:2 5.1 5.1 | 5.1 5.1 |`;
    const score = importAlphaTex(text);
    insertBar(score, 2);
    insertBar(score, 0);
    deleteBeat(score, beatAt(1, 0, 0, 1));
    stable(score);
    const lines = canon(score).tracks[0]!;
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(lines[3]);
    expect(lines[1]).not.toBe(lines[2]);
    const clip = copyBar(score, { track: 0, staff: 0, bar: 2 });
    pasteBar(score, { track: 0, staff: 0, bar: 1 }, clip);
    stable(score);
    expect(canon(score).tracks[0]![1]).toBe(lines[2]);
  });
});

describe('copy and paste', () => {
  it('pasting makes the bar equal to the source and changes nothing else', () => {
    const score = importAlphaTex(SONG_A);
    const clip = JSON.parse(JSON.stringify(copyBar(score, { track: 0, staff: 0, bar: 0 })));
    const c = changed(SONG_A, s => pasteBar(s, { track: 0, staff: 0, bar: 2 }, clip));
    const source = canon(importAlphaTex(SONG_A)).tracks[0]![0];
    expect(c).toEqual([[0, 2, source]]);
  });

  it("pasting keeps the track's instrument", () => {
    for (const source of [0, 1]) {
      const score = importAlphaTex(SONG_A);
      pasteBar(score, { track: 0, staff: 0, bar: 2 }, copyBar(score, { track: 0, staff: 0, bar: source }));
      pasteBar(score, { track: 0, staff: 0, bar: 0 }, copyBar(score, { track: 0, staff: 0, bar: 3 }));
      const again = importAlphaTex(exportAlphaTex(score));
      const pasted = again.tracks[0]!.staves[0]!.bars[2]!.voices[0]!.beats;
      expect(pasted.flatMap(b => b.automations)).toEqual([]);
      expect(again.tracks.map(t => t.playbackInfo.program)).toEqual([30, 33]);
    }
  });

  it('copying leaves the score untouched', () => {
    const score = importAlphaTex(SONG_B);
    const text = exportAlphaTex(score);
    copyBar(score, { track: 0, staff: 0, bar: 1 });
    expect(exportAlphaTex(score)).toBe(text);
  });

  it('a tie into the copied bar becomes a plain note', () => {
    const tied = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 5.5 r r r | 5.5{t} r r r | 7.5 r r r |`;
    const score = importAlphaTex(tied);
    pasteBar(score, { track: 0, staff: 0, bar: 2 }, copyBar(score, { track: 0, staff: 0, bar: 1 }));
    expect(canon(score).tracks[0]![2]).toBe('v0: 4[5/5] 4r 4r 4r');
    stable(score);
  });

  it('refuses another string count, drums into guitar and back, and unreadable clips', () => {
    const score = importAlphaTex(SONG_B);
    const clip = copyBar(score, { track: 0, staff: 0, bar: 0 });
    expect(() => pasteBar(score, { track: 1, staff: 0, bar: 0 }, clip)).toThrow('Only drums paste into a drum track.');
    const drums = copyBar(score, { track: 1, staff: 0, bar: 0 });
    expect(() => pasteBar(score, { track: 0, staff: 0, bar: 1 }, drums)).toThrow("Drums don't paste into this track.");
    const a = importAlphaTex(SONG_A);
    const guitar = copyBar(a, { track: 0, staff: 0, bar: 0 });
    expect(() => pasteBar(a, { track: 1, staff: 0, bar: 0 }, guitar)).toThrow(EditError);
    expect(() => pasteBar(a, { track: 0, staff: 0, bar: 0 }, { strings: 6, tex: '\\nonsense {' })).toThrow(EditError);
  });
});

describe('barLength', () => {
  it('reports a full bar, then an overfull one after lengthening a beat', () => {
    const score = importAlphaTex(SONG_A);
    const pos = { track: 0, staff: 0, bar: 0 };
    expect(barLength(score, pos)).toEqual({ actual: 1920, expected: 3840 }); // song-a bar 0 is four eighths
    setDuration(score, beatAt(0, 0), DURATIONS[0]!);
    expect(barLength(score, pos)).toEqual({ actual: 5280, expected: 3840 });
    // the overfull bar round-trips as written
    expect(barLength(importAlphaTex(exportAlphaTex(score)), pos)).toEqual({ actual: 5280, expected: 3840 });
    stable(score);
  });

  it('counts dots, triplets and underfull bars', () => {
    const score = importAlphaTex(SONG_B);
    expect(barLength(score, { track: 0, staff: 0, bar: 0 })).toEqual({ actual: 1440, expected: 2880 });
    expect(barLength(score, { track: 0, staff: 0, bar: 4 })).toEqual({ actual: 2880, expected: 3840 });
    toggleDot(score, beatAt(4, 3));
    expect(barLength(score, { track: 0, staff: 0, bar: 4 }).actual).toBe(3360);
  });
});

describe('random edit sequences', () => {
  it.each([
    ['song-a', SONG_A],
    ['song-b', SONG_B]
  ])('keep export -> import -> export a fixed point (%s)', (_name, start) => {
    const op = fc.record({
      kind: fc.integer({ min: 0, max: 15 }),
      track: fc.nat(),
      bar: fc.nat(),
      beat: fc.nat(),
      target: fc.nat(),
      string: fc.integer({ min: 1, max: 6 }),
      to: fc.integer({ min: 1, max: 6 }),
      fret: fc.integer({ min: 0, max: MAX_FRET })
    });
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 12 }), ops => {
        let text = start;
        for (const o of ops) {
          const score = importAlphaTex(text);
          const track = o.track % score.tracks.length;
          const bars = score.tracks[track]!.staves[0]!.bars;
          const bar = o.bar % bars.length;
          const beats = bars[bar]!.voices[0]!.beats;
          const beat = beats[o.beat % beats.length]!;
          // technique ops need an existing note, so mostly pick one on the beat
          const string = o.kind >= 13 && beat.notes.length > 0 ? beat.notes[o.string % beat.notes.length]!.string : o.string;
          const pos = { track, staff: 0, bar, voice: 0, beat: beat.index, string };
          const barPos = { track, staff: 0, bar };
          try {
            if (o.kind === 0) setFret(score, pos, o.fret);
            else if (o.kind === 1) setString(score, pos, o.to);
            else if (o.kind === 2) addNote(score, pos, o.fret);
            else if (o.kind === 3) deleteNote(score, pos);
            else if (o.kind === 4) setRest(score, pos);
            else if (o.kind === 5) setDuration(score, pos, DURATIONS[o.fret % DURATIONS.length]!);
            else if (o.kind === 6) toggleDot(score, pos);
            else if (o.kind === 7) toggleTriplet(score, pos);
            else if (o.kind === 8) insertBeat(score, pos);
            else if (o.kind === 9) deleteBeat(score, pos);
            else if (o.kind === 10) insertBar(score, o.bar % (bars.length + 1));
            else if (o.kind === 11) deleteBar(score, bar);
            else if (o.kind === 12) pasteBar(score, { ...barPos, bar: o.target % bars.length }, copyBar(score, barPos));
            else if (o.kind === 13) toggleNoteEffect(score, pos, NOTE_EFFECTS[o.fret % NOTE_EFFECTS.length]!);
            else if (o.kind === 14) setBend(score, pos, (o.fret % 3) as 0 | 1 | 2);
            else barLength(score, barPos);
          } catch (e) {
            if (!(e instanceof EditError)) throw e;
          }
          text = exportAlphaTex(score);
          expect(exportAlphaTex(importAlphaTex(text))).toBe(text);
        }
      }),
      { numRuns: 100 }
    );
  }, 120_000);
});

describe('techniques', () => {
  /** The editor's loop: each edit runs on a fresh import of the previous export. */
  const loop = (text: string, ...edits: ((s: Score) => void)[]): string => {
    for (const edit of edits) {
      const score = importAlphaTex(text);
      edit(score);
      text = exportAlphaTex(score);
      expect(exportAlphaTex(importAlphaTex(text))).toBe(text);
    }
    return text;
  };
  const canonOf = (text: string) => canon(importAlphaTex(text)).tracks;

  // song-a bar 0: 8[6/3] 8[6/5] 8[5/3h] 8[5/5]; bar 3 opens 8[6/3] 8[6/3]
  it.each([
    ['hammer', at(0, 0), '8[6/3h]'],
    ['slide', at(0, 0), '8[6/3o1]'],
    ['bend', at(0, 0), '8[6/3b2(0,0;60,4)]'],
    ['vibrato', at(0, 0), '8[6/3v1]'],
    ['palmMute', at(0, 0), '8[6/3P]'],
    ['letRing', at(0, 0), '8[6/3L]'],
    ['harmonic', at(0, 0), '8[6/3H1'],
    ['dead', at(0, 0), '8[6/3x]'],
    ['ghost', at(0, 0), '8[6/3G]'],
    ['accent', at(0, 0), '8[6/3a1]'],
    ['staccato', at(0, 0), '8[6/3.]'],
    ['tie', at(3, 1), '8[6/3] 8[6/3T]']
  ] as const)('%s toggles on in one bar and off again exactly', (effect, pos, token) => {
    const c = changed(SONG_A, s => toggleNoteEffect(s, pos, effect));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, pos.bar]]);
    expect(c[0]![2]).toContain(token);
    const on = loop(SONG_A, s => toggleNoteEffect(s, pos, effect));
    expect(noteEffects(importAlphaTex(on), pos)).toEqual([effect]);
    const off = loop(on, s => toggleNoteEffect(s, pos, effect));
    expect(canonOf(off)).toEqual(canonOf(SONG_A));
  });

  it('hammer, slide and tie work across a bar line', () => {
    // bar 0 beat 3 is 5/5 on model string 2; the next note on it is bar 1 beat 0 (5/7)
    for (const [effect, token] of [
      ['hammer', '8[5/5h]'],
      ['slide', '8[5/5o1]']
    ] as const) {
      const c = changed(SONG_A, s => toggleNoteEffect(s, at(0, 3, 2), effect));
      expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
      expect(c[0]![2].endsWith(token)).toBe(true);
    }
    const tie = changed(SONG_A, s => toggleNoteEffect(s, at(1, 0, 2), 'tie'));
    expect(tie.map(([t, b]) => [t, b])).toEqual([[0, 1]]);
    expect(tie[0]![2]).toMatch(/^v0: 4\[5\/5T\] /); // fret copied from the origin
    const off = loop(SONG_A, s => toggleNoteEffect(s, at(1, 0, 2), 'tie'), s => toggleNoteEffect(s, at(1, 0, 2), 'tie'));
    expect(canonOf(off)[0]![1]).toMatch(/^v0: 4\[5\/5\] /); // the fret stays
  });

  it('toggling tie off keeps the tie out of the note', () => {
    const chain = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 5.5 5.5{t} 5.5{t} r |`;
    const c = changed(chain, s => toggleNoteEffect(s, at(0, 1, 2), 'tie'));
    expect(c[0]![2]).toBe('v0: 4[5/5] 4[5/5] 4[5/5T] 4r');
  });

  it('turns off effects already in the fixtures', () => {
    expect(changed(SONG_A, s => toggleNoteEffect(s, at(0, 2, 2), 'hammer'))[0]![2]).toBe(
      'v0: 8[6/3] 8[6/5] 8[5/3] 8[5/5]'
    );
    expect(changed(SONG_B, s => toggleNoteEffect(s, at(0, 0), 'palmMute'))[0]![2]).toMatch(/^v0: 8\[6\/3\] 8\[6\/3P\]P/);
  });

  it('turning hammer or slide off keeps the other', () => {
    const both = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 5.5{h ss} 7.5 r r |`;
    expect(changed(both, s => toggleNoteEffect(s, at(0, 0, 2), 'hammer'))[0]![2]).toBe('v0: 4[5/5o1] 4[5/7] 4r 4r');
    expect(changed(both, s => toggleNoteEffect(s, at(0, 0, 2), 'slide'))[0]![2]).toBe('v0: 4[5/5h] 4[5/7] 4r 4r');
  });

  it('keeps effects it does not touch', () => {
    const c = changed(SONG_B, s => toggleNoteEffect(s, at(0, 0), 'vibrato'));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 0]]);
    expect(c[0]![2]).toMatch(/^v0: 8\[6\/3Pv1\]/);
  });

  it('switches exclusive pairs and variants', () => {
    const score = importAlphaTex(SONG_A);
    toggleNoteEffect(score, at(0, 0), 'dead');
    toggleNoteEffect(score, at(0, 0), 'harmonic');
    expect(noteEffects(score, at(0, 0))).toEqual(['harmonic']);
    toggleNoteEffect(score, at(0, 0), 'dead');
    expect(noteEffects(score, at(0, 0))).toEqual(['dead']);
    toggleNoteEffect(score, at(0, 2, 2), 'slide'); // was a hammer-on
    expect(noteEffects(score, at(0, 2, 2))).toEqual(['slide']);
    toggleNoteEffect(score, at(0, 0), 'ghost'); // ghost and dead stack
    expect(noteEffects(importAlphaTex(exportAlphaTex(score)), at(0, 0))).toEqual(['dead', 'ghost']);
    // song-b bar 2 beat 1 is a legato slide (o2): 'slide' switches it to a shift slide
    const c = changed(SONG_B, s => toggleNoteEffect(s, at(2, 1, 2), 'slide'));
    expect(c[0]![2]).toContain('[5/7o1]');
  });

  it('setBend sets half, full and no bend', () => {
    expect(changed(SONG_A, s => setBend(s, at(0, 0), 1))[0]![2]).toMatch(/^v0: 8\[6\/3b2\(0,0;60,2\)\] /);
    expect(changed(SONG_A, s => setBend(s, at(0, 0), 2))[0]![2]).toMatch(/^v0: 8\[6\/3b2\(0,0;60,4\)\] /);
    // song-a bar 2 beat 2 is 7.5{b(0 4)}: already a plain full bend
    expect(changed(SONG_A, s => setBend(s, at(2, 2, 2), 2))).toEqual([]);
    const c = changed(SONG_A, s => setBend(s, at(2, 2, 2), 0));
    expect(c.map(([t, b]) => [t, b])).toEqual([[0, 2]]);
    expect(c[0]![2]).toContain('8[5/7] 8[5/7] 4r');
    const back = loop(SONG_A, s => setBend(s, at(0, 0), 1), s => setBend(s, at(0, 0), 0));
    expect(canonOf(back)).toEqual(canonOf(SONG_A));
  });

  it('refuses what it cannot do', () => {
    const refuse = (edit: (s: Score) => void) => expect(() => edit(importAlphaTex(SONG_A))).toThrow(EditError);
    refuse(s => toggleNoteEffect(s, at(3, 7, 2), 'hammer')); // last note on the string
    refuse(s => toggleNoteEffect(s, at(3, 7, 2), 'slide'));
    refuse(s => toggleNoteEffect(s, at(0, 0), 'tie')); // first note on the string
    refuse(s => toggleNoteEffect(s, at(0, 0, 4), 'vibrato')); // no note there
    refuse(s => toggleNoteEffect(s, at(99, 0), 'vibrato'));
    refuse(s => toggleNoteEffect(s, at(0, 0), 'wah' as 'tie'));
    refuse(s => setBend(s, at(0, 0), 3 as 2));
    refuse(s => noteEffects(s, at(0, 0, 4)));
    expect(() => toggleNoteEffect(importAlphaTex(SONG_B), at(0, 0, 1, 1), 'vibrato')).toThrow(
      "Drum hits don't have that technique."
    );
  });
});

/** Applies the edit, checks export -> import -> export is a fixed point, and returns the re-import. */
const applied = (text: string, edit: (s: Score) => void): Score => {
  const score = importAlphaTex(text);
  edit(score);
  stable(score);
  return importAlphaTex(exportAlphaTex(score));
};
const refused = (text: string, edit: (s: Score) => void) =>
  expect(() => edit(importAlphaTex(text))).toThrow(EditError);

describe('song structure', () => {
  it('barStructure reads the current values', () => {
    const score = importAlphaTex(SONG_B);
    expect(barStructure(score, 0)).toEqual({
      tempo: 90,
      ownTempo: true,
      numerator: 6,
      denominator: 8,
      key: 0,
      section: null,
      repeatStart: true,
      repeatEnd: 0
    });
    expect(barStructure(score, 1)).toMatchObject({ tempo: 90, ownTempo: false, repeatStart: false, repeatEnd: 2 });
    expect(barStructure(score, 4)).toMatchObject({ tempo: 140, ownTempo: false, numerator: 4, denominator: 4 });
    expect(() => barStructure(score, 5)).toThrow(EditError);
  });

  it('setTempo changes structure only', () => {
    const before = canonicalizeScore(importAlphaTex(SONG_B));
    const score = applied(SONG_B, s => setTempo(s, 2, 100));
    const diff = diffSongs(before, canonicalizeScore(score));
    expect(diff.structure.length).toBeGreaterThan(0);
    expect(diff.tracks.every(t => t.status === 'unchanged')).toBe(true);
    expect(barStructure(score, 2)).toMatchObject({ tempo: 100, ownTempo: true });
    expect(barStructure(score, 3)).toMatchObject({ tempo: 140, ownTempo: true });
  });

  it('setTempo replaces and removes a bar tempo', () => {
    let score = applied(SONG_B, s => setTempo(s, 0, 72));
    expect(score.tempo).toBe(72);
    expect(canon(score).structure[0]).toBe('ts=6/8 tempo=72 key=0 repeat-start');
    score = applied(SONG_B, s => setTempo(s, 3, null));
    expect(barStructure(score, 3)).toMatchObject({ tempo: 90, ownTempo: false });
    expect(canon(score).structure[3]).toBe('-');
  });

  it('setTempo refusals', () => {
    expect(() => setTempo(importAlphaTex(SONG_B), 0, null)).toThrow('The first bar needs a tempo.');
    refused(SONG_B, s => setTempo(s, 1, 19));
    refused(SONG_B, s => setTempo(s, 1, 401));
    refused(SONG_B, s => setTempo(s, 1, 100.5));
    refused(SONG_B, s => setTempo(s, 9, 100));
  });

  it('setTimeSignature applies until the next change', () => {
    let score = applied(SONG_B, s => setTimeSignature(s, 0, 2, 4));
    expect([0, 1, 2].map(b => barStructure(score, b).numerator)).toEqual([2, 2, 4]);
    expect(canon(score).tracks).toEqual(canon(importAlphaTex(SONG_B)).tracks);
    score = applied(SONG_B, s => setTimeSignature(s, 3, 3, 4));
    expect([1, 2, 3, 4].map(b => barStructure(score, b).numerator)).toEqual([6, 4, 3, 3]);
    expect(barStructure(score, 4).denominator).toBe(4);
  });

  it('setTimeSignature refusals', () => {
    refused(SONG_B, s => setTimeSignature(s, 0, 0, 4));
    refused(SONG_B, s => setTimeSignature(s, 0, 33, 4));
    refused(SONG_B, s => setTimeSignature(s, 0, 3, 3));
    refused(SONG_B, s => setTimeSignature(s, 9, 3, 4));
  });

  it('setKey sets every staff until the next change', () => {
    let score = applied(SONG_A, s => setKey(s, 1, 2));
    expect(canon(score).structure).toEqual(['ts=4/4 tempo=132 key=0', 'key=2', '-', '-']);
    expect(canon(score).tracks).toEqual(canon(importAlphaTex(SONG_A)).tracks); // no per-track key markers
    for (const track of score.tracks) expect(track.staves[0]!.bars.map(b => b.keySignature)).toEqual([0, 2, 2, 2]);
    score = applied(exportAlphaTex(score), s => setKey(s, 2, -3));
    expect(score.tracks[1]!.staves[0]!.bars.map(b => b.keySignature)).toEqual([0, 2, -3, -3]);
    score = applied(exportAlphaTex(score), s => setKey(s, 1, 0));
    expect(score.tracks[0]!.staves[0]!.bars.map(b => b.keySignature)).toEqual([0, 0, -3, -3]);
    // drum staves follow too
    score = applied(SONG_B, s => setKey(s, 0, -1));
    expect(score.tracks[1]!.staves[0]!.bars.map(b => b.keySignature)).toEqual([-1, -1, -1, -1, -1]);
  });

  it('setKey refusals', () => {
    refused(SONG_A, s => setKey(s, 0, 8));
    refused(SONG_A, s => setKey(s, 0, -8));
    refused(SONG_A, s => setKey(s, 0, 1.5));
    refused(SONG_A, s => setKey(s, 4, 1));
  });

  it('setSection adds, renames and removes a section', () => {
    let score = applied(SONG_A, s => setSection(s, 1, '  Verse "1"  '));
    expect(barStructure(score, 1).section).toBe('Verse "1"');
    score = applied(exportAlphaTex(score), s => setSection(s, 1, 'Chorus'));
    expect(barStructure(score, 1).section).toBe('Chorus');
    expect(barStructure(applied(exportAlphaTex(score), s => setSection(s, 1, null)), 1).section).toBeNull();
    expect(barStructure(applied(exportAlphaTex(score), s => setSection(s, 1, '   ')), 1).section).toBeNull();
    refused(SONG_A, s => setSection(s, 1, 'x'.repeat(61)));
  });

  it('setRepeat sets and clears repeat signs', () => {
    let score = applied(SONG_A, s => {
      setRepeat(s, 1, { start: true, end: 0 });
      setRepeat(s, 2, { start: false, end: 3 });
    });
    expect(canon(score).structure).toEqual(['ts=4/4 tempo=132 key=0', 'repeat-start', 'repeat-end=3', '-']);
    score = applied(SONG_B, s => {
      setRepeat(s, 0, { start: false, end: 0 });
      setRepeat(s, 1, { start: false, end: 0 });
    });
    expect(canon(score).structure.slice(0, 2)).toEqual(['ts=6/8 tempo=90 key=0', '-']);
    refused(SONG_A, s => setRepeat(s, 1, { start: false, end: 1 }));
    refused(SONG_A, s => setRepeat(s, 1, { start: false, end: 17 }));
    refused(SONG_A, s => setRepeat(s, 9, { start: true, end: 0 }));
  });
});

describe('tracks', () => {
  const STANDARD = [64, 59, 55, 50, 45, 40];
  const lead = { name: ' Lead ', tuning: STANDARD, program: 27 };

  it('addTrack appends one rest track and changes nothing else', () => {
    const before = canonicalizeScore(importAlphaTex(SONG_A));
    const score = applied(SONG_A, s => addTrack(s, lead));
    const diff = diffSongs(before, canonicalizeScore(score));
    expect(diff.tracks.map(t => [t.name, t.status])).toEqual([
      ['Guitar 1', 'unchanged'],
      ['Bass', 'unchanged'],
      ['Lead', 'added']
    ]);
    expect(diff.structure).toEqual([]);
    const track = score.tracks[2]!;
    expect(track.staves[0]!.tuning).toEqual(STANDARD);
    expect(track.playbackInfo.program).toBe(27);
    expect(canon(score).tracks[2]).toEqual(['v0: 1r', 'v0: 1r', 'v0: 1r', 'v0: 1r']);
  });

  it('addTrack takes the lowest free channels and the song key', () => {
    const score = importAlphaTex(SONG_A);
    setKey(score, 2, 3);
    addTrack(score, lead);
    const info = score.tracks[2]!.playbackInfo;
    expect([info.primaryChannel, info.secondaryChannel]).toEqual([4, 5]);
    expect(score.tracks[2]!.staves[0]!.bars.map(b => b.keySignature)).toEqual([0, 0, 3, 3]);
    stable(score);
    // 16 channels, minus the drum channel and the 4 song-a uses: room for 5 new tracks
    for (let i = 1; i < 5; i++) addTrack(score, { ...lead, name: `Lead ${i}` });
    expect(() => addTrack(score, { ...lead, name: 'One too many' })).toThrow(EditError);
  });

  it('addTrack refusals', () => {
    expect(() => addTrack(importAlphaTex(SONG_A), { ...lead, name: 'guitar 1' })).toThrow(
      'There is already a track called "guitar 1".'
    );
    refused(SONG_A, s => addTrack(s, { ...lead, name: '  ' }));
    refused(SONG_A, s => addTrack(s, { ...lead, name: 'x'.repeat(41) }));
    refused(SONG_A, s => addTrack(s, { ...lead, tuning: [] }));
    refused(SONG_A, s => addTrack(s, { ...lead, tuning: [128, 60] }));
    refused(SONG_A, s => addTrack(s, { ...lead, program: 128 }));
  });

  it('removeTrack removes a track, drums included', () => {
    let score = applied(SONG_A, s => removeTrack(s, 0));
    expect(score.tracks.map(t => t.name)).toEqual(['Bass']);
    expect(canon(score).tracks[0]).toEqual(canon(importAlphaTex(SONG_A)).tracks[1]);
    score = applied(SONG_B, s => removeTrack(s, 1));
    expect(score.tracks.map(t => t.name)).toEqual(['Rhythm']);
  });

  it('removeTrack refuses the last track and leaving drums first', () => {
    expect(() => removeTrack(importAlphaTex(SONG_B), 0)).toThrow("The drum track can't become the first track.");
    const one = importAlphaTex(SONG_A);
    removeTrack(one, 1);
    expect(() => removeTrack(one, 0)).toThrow('A song needs at least one track.');
    refused(SONG_A, s => removeTrack(s, 2));
  });

  it('setTuning retunes and keeps frets', () => {
    const dropD = [64, 59, 55, 50, 45, 38];
    const score = applied(SONG_A, s => setTuning(s, 0, dropD));
    expect(score.tracks[0]!.staves[0]!.tuning).toEqual(dropD);
    expect(canon(score).tracks).toEqual(canon(importAlphaTex(SONG_A)).tracks);
  });

  it('setTuning adds and drops low strings, notes keep their strings from the top', () => {
    const six = [...importAlphaTex(SONG_A).tracks[0]!.staves[0]!.tuning];
    const seven = [...six, six[5]! - 5];
    const score = applied(SONG_A, s => setTuning(s, 0, seven));
    expect(score.tracks[0]!.staves[0]!.tuning).toEqual(seven);
    expect(canon(score).tracks).toEqual(canon(importAlphaTex(SONG_A)).tracks);
    const back = applied(exportAlphaTex(score), s => setTuning(s, 0, six));
    expect(exportAlphaTex(back)).toBe(exportAlphaTex(importAlphaTex(SONG_A)));
  });

  it('setTuning refusals', () => {
    expect(() => setTuning(importAlphaTex(SONG_A), 0, [64, 59, 55, 50, 45])).toThrow(
      'Move or delete the notes on the strings being removed first.'
    );
    refused(SONG_A, s => setTuning(s, 1, [43, 38, 33, 200]));
    refused(SONG_A, s => setTuning(s, 5, STANDARD));
    expect(() => setTuning(importAlphaTex(SONG_B), 1, STANDARD)).toThrow("Drum tracks don't have a tuning.");
  });

  it('setProgram changes the instrument and survives a save', () => {
    const score = applied(SONG_A, s => setProgram(s, 0, 30));
    expect(score.tracks[0]!.playbackInfo.program).toBe(30);
    refused(SONG_A, s => setProgram(s, 0, 128));
    expect(() => setProgram(importAlphaTex(SONG_B), 1, 0)).toThrow("Drum tracks don't have an instrument to choose.");
  });

  it('renameTrack renames and keeps names unique', () => {
    let score = applied(SONG_A, s => renameTrack(s, 0, ' Lead '));
    expect([score.tracks[0]!.name, score.tracks[0]!.shortName]).toEqual(['Lead', 'Lead']);
    score = applied(SONG_A, s => renameTrack(s, 0, 'GUITAR 1'));
    expect(score.tracks[0]!.name).toBe('GUITAR 1');
    refused(SONG_A, s => renameTrack(s, 0, 'bass'));
    refused(SONG_A, s => renameTrack(s, 0, ''));
    refused(SONG_A, s => renameTrack(s, 3, 'Lead'));
  });

  it('setTrackVolume stores the volume and leaves the music alone', () => {
    const score = applied(SONG_B, s => setTrackVolume(s, 1, 5));
    expect(score.tracks.map(t => t.playbackInfo.volume)).toEqual([importAlphaTex(SONG_B).tracks[0]!.playbackInfo.volume, 5]);
    expect(changed(SONG_B, s => setTrackVolume(s, 0, 0))).toEqual([]);
    expect(applied(SONG_A, s => setTrackVolume(s, 0, 0)).tracks[0]!.playbackInfo.volume).toBe(0);
    refused(SONG_A, s => setTrackVolume(s, 0, 17));
    refused(SONG_A, s => setTrackVolume(s, 0, -1));
    refused(SONG_A, s => setTrackVolume(s, 0, 2.5));
    refused(SONG_A, s => setTrackVolume(s, 5, 8));
  });

  it('onlyVolumesDiffer spots a volume-only change against the text as loaded', () => {
    // The fixture is laid out differently from what the editor writes, as a stored version can be.
    expect(exportAlphaTex(importAlphaTex(SONG_B))).not.toBe(SONG_B);
    const shown = importAlphaTex(SONG_B);
    const after = (edit: (s: Score) => void): Score => {
      const s = importAlphaTex(SONG_B);
      edit(s);
      return importAlphaTex(exportAlphaTex(s));
    };
    const quieter = after(s => setTrackVolume(s, 1, 5));
    expect(onlyVolumesDiffer(shown, quieter, SONG_B)).toBe(true);
    expect(quieter.tracks[1]!.playbackInfo.volume).toBe(5);
    expect(onlyVolumesDiffer(shown, after(() => {}), SONG_B)).toBe(false);
    expect(onlyVolumesDiffer(shown, after(s => setFret(s, at(0, 0), 7)), SONG_B)).toBe(false);
    const both = after(s => {
      setFret(s, at(0, 0), 7);
      setTrackVolume(s, 1, 5);
    });
    expect(onlyVolumesDiffer(shown, both, SONG_B)).toBe(false);
  });
});

describe('ranges', () => {
  /** Beats (bar a, beat b) to (bar c, beat d) of track 0. */
  const R = (a: number, b: number, c: number, d: number, track = 0) => ({
    from: { track, staff: 0, bar: a, voice: 0, beat: b },
    to: { track, staff: 0, bar: c, voice: 0, beat: d }
  });

  it('beatsInRange runs across bars, either way round', () => {
    const score = importAlphaTex(SONG_A);
    expect(beatsInRange(score, R(0, 2, 1, 1)).map(b => `${b.voice.bar.index}:${b.index}`)).toEqual(['0:2', '0:3', '1:0', '1:1']);
    expect(beatsInRange(score, R(1, 1, 0, 2))).toHaveLength(4);
    expect(() => beatsInRange(score, { from: R(0, 0, 0, 0).from, to: R(0, 0, 0, 0, 1).to })).toThrow(EditError);
  });

  it('clearRange leaves rests of the same lengths', () => {
    expect(changed(SONG_A, s => clearRange(s, R(0, 2, 1, 1)))).toEqual([
      [0, 0, 'v0: 8[6/3] 8[6/5] 8r 8r'],
      [0, 1, 'v0: 4r 4r 8[6/3] 8[6/5] 8[5/3] 8[5/5]']
    ]);
  });

  it('deleteRange removes the beats, and a bar emptied of them keeps a whole rest', () => {
    expect(changed(SONG_A, s => deleteRange(s, R(0, 2, 1, 1)))).toEqual([
      [0, 0, 'v0: 8[6/3] 8[6/5]'],
      [0, 1, 'v0: 8[6/3] 8[6/5] 8[5/3] 8[5/5]']
    ]);
    expect(changed(SONG_A, s => deleteRange(s, R(2, 0, 2, 4)))).toEqual([[0, 2, 'v0: 1r']]);
    applied(SONG_A, s => deleteRange(s, R(1, 3, 3, 2)));
  });

  it('rhythm changes cover the range; a toggle on a mixed range turns everything on first', () => {
    expect(changed(SONG_A, s => setRangeDuration(s, R(0, 3, 1, 0), 16))).toEqual([
      [0, 0, 'v0: 8[6/3] 8[6/5] 8[5/3h] 16[5/5]'],
      [0, 1, 'v0: 16[5/7] 4[5/5] 8[6/3] 8[6/5] 8[5/3] 8[5/5]']
    ]);
    const score = importAlphaTex(SONG_A);
    toggleRangeDot(score, R(1, 0, 1, 0));
    toggleRangeDot(score, R(1, 0, 1, 1));
    expect(beatsInRange(score, R(1, 0, 1, 1)).map(b => b.dots)).toEqual([1, 1]);
    toggleRangeDot(score, R(1, 0, 1, 1));
    expect(beatsInRange(score, R(1, 0, 1, 1)).map(b => b.dots)).toEqual([0, 0]);
    toggleRangeTriplet(score, R(2, 0, 2, 2));
    expect(beatsInRange(score, R(2, 0, 2, 2)).map(b => b.tupletNumerator)).toEqual([3, 3, 3]);
    stable(score);
  });

  it('toggleRangeEffect: all on, then all off; notes that cannot take it are skipped', () => {
    let score = applied(SONG_A, s => toggleRangeEffect(s, R(0, 0, 0, 3), 'palmMute'));
    expect(beatsInRange(score, R(0, 0, 0, 3)).flatMap(b => b.notes.map(n => n.isPalmMute))).toEqual([true, true, true, true]);
    score = applied(exportAlphaTex(score), s => toggleRangeEffect(s, R(0, 0, 0, 3), 'palmMute'));
    expect(beatsInRange(score, R(0, 0, 0, 3)).flatMap(b => b.notes.map(n => n.isPalmMute))).toEqual([false, false, false, false]);
    // The song's last note has nothing to slide into: skipped, and alone it is refused.
    score = applied(SONG_A, s => toggleRangeEffect(s, R(3, 6, 3, 7), 'slide'));
    expect(beatsInRange(score, R(3, 6, 3, 7)).map(b => b.notes[0]!.slideOutType !== 0)).toEqual([true, false]);
    refused(SONG_A, s => toggleRangeEffect(s, R(3, 7, 3, 7), 'slide'));
    refused(SONG_A, s => toggleRangeEffect(s, R(2, 4, 2, 4), 'palmMute'));
  });

  it('shiftFrets moves every fret, tied notes with them, and refuses to leave the neck', () => {
    expect(changed(SONG_A, s => shiftFrets(s, R(0, 0, 0, 1), 2))).toEqual([[0, 0, 'v0: 8[6/5] 8[6/7] 8[5/3h] 8[5/5]']]);
    const tied = String.raw`\track "G"
\tuning e5 b4 g4 d4 a3 e3
:4 5.5 r r r | 5.5{t} r r r | 7.5 r r r |`;
    const score = applied(tied, s => shiftFrets(s, R(0, 0, 0, 0), 1));
    expect(canon(score).tracks[0]!.slice(0, 2)).toEqual(['v0: 4[5/6] 4r 4r 4r', 'v0: 4[5/6T] 4r 4r 4r']);
    refused(SONG_A, s => shiftFrets(s, R(0, 0, 0, 3), -4));
    refused(SONG_A, s => shiftFrets(s, R(0, 0, 0, 3), 30));
  });

  it('whole bars copy and paste over as many bars', () => {
    const score = importAlphaTex(SONG_A);
    const clip = JSON.parse(JSON.stringify(copyRange(score, R(0, 0, 1, 5))));
    expect(clip.beats).toBeUndefined();
    const source = canon(score).tracks[0]!;
    const c = changed(SONG_A, s => pasteClip(s, R(2, 0, 2, 0).from, clip));
    expect(c).toEqual([
      [0, 2, source[0]],
      [0, 3, source[1]]
    ]);
    refused(SONG_A, s => pasteClip(s, R(3, 0, 3, 0).from, clip));
  });

  it('part of a bar copies its beats, which paste by insertion', () => {
    const score = importAlphaTex(SONG_A);
    const text = exportAlphaTex(score);
    const clip = copyRange(score, R(1, 4, 0, 3));
    expect(exportAlphaTex(score)).toBe(text);
    expect(clip.beats).toBe(true);
    expect(changed(SONG_A, s => pasteClip(s, R(3, 1, 3, 1).from, clip))).toEqual([
      [0, 3, 'v0: 8[6/3] 8[5/5] 4[5/7] 4[5/5] 8[6/3] 8[6/5] 8[5/3] 8[6/3] 8[6/5] 8[6/5] 8[5/3] 8[5/3] 8[5/5v1] 8[5/5]']
    ]);
    applied(SONG_A, s => pasteClip(s, R(3, 1, 3, 1).from, clip));
  });
});

describe('drums', () => {
  // song-b's drum track (track 1) opens with a kick (35), on the bottom line (string 1), then a hi-hat (42) on the top (6).
  const drumLines = (score: Score, bar: number, beat: number) =>
    score.tracks[1]!.staves[0]!.bars[bar]!.voices[0]!.beats[beat]!.notes.map(n => `${drumId(n)}@${n.string}`).sort();

  it('puts each drum on its own tab line, also after a round trip', () => {
    const score = importAlphaTex('\\track "D"\n\\instrument percussion\n:4 (36 42 38) 49 |');
    const lines = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats.map(b =>
      b.notes.map(n => `${drumId(n)}@${n.string}`).sort().join(' ')
    );
    expect(lines).toEqual(['36@1 38@4 42@6', '49@6']);
    expect(exportAlphaTex(importAlphaTex(exportAlphaTex(score)))).toBe(exportAlphaTex(score));
  });

  it('types a drum number to add a hit on an empty line, or change the hit on that line', () => {
    const added = applied(SONG_B, s => addNote(s, at(0, 0, 6, 1), 42));
    expect(drumLines(added, 0, 0)).toEqual(['35@1', '42@6']);
    const changed = applied(SONG_B, s => setFret(s, at(0, 0, 1, 1), 36));
    expect(drumLines(changed, 0, 0)).toEqual(['36@1']);
    // A snare typed on the top line goes to the snare's line.
    const moved = applied(SONG_B, s => addNote(s, at(0, 0, 6, 1), 38));
    expect(drumLines(moved, 0, 0)).toEqual(['35@1', '38@4']);
  });

  it('writes drum numbers, not list positions, so a new drum leaves later bars alone', () => {
    const before = lines(importAlphaTex(SONG_B))[1]!;
    expect(before[0]).toContain('!35');
    const c = changed(SONG_B, s => addNote(s, at(0, 0, 4, 1), 57));
    expect(c.map(([t, b]) => [t, b])).toEqual([[1, 0]]);
  });

  it('copies and pastes drum bars', () => {
    const after = applied(SONG_B, s => pasteBar(s, { track: 1, staff: 0, bar: 1 }, copyBar(s, { track: 1, staff: 0, bar: 4 })));
    expect(lines(after)[1]![1]).toBe(lines(importAlphaTex(SONG_B))[1]![4]);
  });

  it('refuses unknown drums, fret moves and string moves on drums', () => {
    expect(() => addNote(importAlphaTex(SONG_B), at(0, 0, 6, 1), 5)).toThrow("5 isn't a drum number.");
    expect(() => addNote(importAlphaTex(SONG_B), at(0, 0, 6, 1), 35)).toThrow('This beat already has drum 35.');
    refused(SONG_B, s => setString(s, at(0, 0, 1, 1), 3));
    refused(SONG_B, s => setBend(s, at(0, 0, 1, 1), 1));
    refused(SONG_B, s => shiftFrets(s, { from: beatAt(0, 0, 1), to: beatAt(0, 1, 1) }, 1));
    expect(drumLines(applied(SONG_B, s => toggleNoteEffect(s, at(0, 0, 1, 1), 'ghost')), 0, 0)).toEqual(['35@1']);
  });
});
