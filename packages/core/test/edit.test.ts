import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as alphaTab from '@coderline/alphatab';
import {
  EditError,
  MAX_FRET,
  addNote,
  canonicalizeScore,
  deleteNote,
  exportAlphaTex,
  importAlphaTex,
  setFret,
  setRest,
  setString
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
  it('refuses drum tracks', () => {
    const score = importAlphaTex(atex('song-b-complex.atex'));
    expect(() => setRest(score, { track: 1, staff: 0, bar: 0, voice: 0, beat: 0 })).toThrow(
      "Drum tracks can't be edited yet."
    );
  });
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

describe('random edit sequences', () => {
  it('keep export -> import -> export a fixed point', () => {
    const op = fc.record({
      kind: fc.integer({ min: 0, max: 4 }),
      track: fc.nat(),
      bar: fc.nat(),
      beat: fc.nat(),
      string: fc.integer({ min: 1, max: 6 }),
      to: fc.integer({ min: 1, max: 6 }),
      fret: fc.integer({ min: 0, max: MAX_FRET })
    });
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 12 }), ops => {
        let text = SONG_A;
        for (const o of ops) {
          const score = importAlphaTex(text);
          const track = o.track % score.tracks.length;
          const bars = score.tracks[track]!.staves[0]!.bars;
          const bar = o.bar % bars.length;
          const beats = bars[bar]!.voices[0]!.beats;
          const pos = { track, staff: 0, bar, voice: 0, beat: o.beat % beats.length, string: o.string };
          try {
            if (o.kind === 0) setFret(score, pos, o.fret);
            else if (o.kind === 1) setString(score, pos, o.to);
            else if (o.kind === 2) addNote(score, pos, o.fret);
            else if (o.kind === 3) deleteNote(score, pos);
            else setRest(score, pos);
          } catch (e) {
            if (!(e instanceof EditError)) throw e;
          }
          text = exportAlphaTex(score);
          expect(exportAlphaTex(importAlphaTex(text))).toBe(text);
        }
      }),
      { numRuns: 100 }
    );
  }, 60_000);
});
