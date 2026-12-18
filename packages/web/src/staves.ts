import { useCallback, useState } from 'react';
import type * as alphaTab from '@coderline/alphatab';
import { placeAllDrums } from '@guithub/core';

/** Which staves a score page draws. At least one is always on. */
export interface Staves {
  readonly notation: boolean;
  readonly tab: boolean;
}

const KEY = 'guithub_staves';
const BOTH: Staves = { notation: true, tab: true };

function read(): Staves {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Staves> | null;
    const notation = stored?.notation !== false;
    const tab = stored?.tab !== false;
    return notation || tab ? { notation, tab } : BOTH;
  } catch {
    return BOTH;
  }
}

/** The reader's choice of staves, kept across pages and visits. */
export function useStaves(): [Staves, (next: Staves) => void] {
  const [staves, setStaves] = useState(read);
  const set = useCallback((next: Staves) => {
    if (!next.notation && !next.tab) return;
    setStaves(next);
    localStorage.setItem(KEY, JSON.stringify(next));
  }, []);
  return [staves, set];
}

/** Instruments without a tuning have no tablature to draw. Drums have tab lines, with a drum number on them. */
export function canShowTab(staff: alphaTab.model.Staff): boolean {
  return staff.tuning.length > 0;
}

/**
 * Sets each staff's own show flags from the choice. alphaTab draws a stave only when the
 * staff allows it, so this is what decides (with `StaveProfile.Default`). A staff that
 * can't have tablature keeps its notation, so it is never left with nothing.
 *
 * Drum hits go on their tab lines too, since a score alphaTab loads itself has them all on one.
 *
 * This changes only the score object being drawn; the saved text is never exported from it.
 */
export function applyStaves(score: alphaTab.model.Score, staves: Staves): void {
  placeAllDrums(score);
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      const tab = staves.tab && canShowTab(staff);
      staff.showTablature = tab;
      staff.showStandardNotation = staves.notation || !tab;
    }
  }
}
