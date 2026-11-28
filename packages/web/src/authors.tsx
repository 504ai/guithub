import { useMemo } from 'react';
import { authorColor } from './format.js';

/**
 * A colour per person, distinct by construction.
 *
 * Hashing a name to a hue is stable but not distinguishable: with a handful of
 * band members two people land on neighbouring hues often enough that a blame view
 * becomes unreadable. Instead every author of the song is assigned a slot in a fixed
 * palette of well-separated colours, ordered by name so the assignment is the same on
 * every page and every session. Past ten authors the palette repeats.
 */
const PALETTE = [
  '#4c9aff', // blue
  '#f0883e', // orange
  '#3fb950', // green
  '#d2a8ff', // violet
  '#ff7b9c', // pink
  '#39c5cf', // cyan
  '#e3b341', // gold
  '#f85149', // red
  '#a5d6ff', // pale blue
  '#7ee787' // pale green
] as const;

/**
 * Colours for the people who appear in one song's history, sorted by name so every
 * page of the song agrees. Built from the song itself, so it needs no account list.
 */
export function useAuthorColor(
  versions: readonly { authorName: string }[]
): (name: string) => string {
  // A string key, so the palette only changes when the set of names does.
  const key = [...new Set(versions.map(version => version.authorName))].sort().join('\n');
  return useMemo(() => {
    const assigned = new Map<string, string>();
    key.split('\n').forEach((name, index) => {
      const color = PALETTE[index % PALETTE.length];
      if (name && color) assigned.set(name, color);
    });
    return (name: string) => assigned.get(name) ?? authorColor(name);
  }, [key]);
}

/** Applies an alpha channel to a palette colour for use as a bar tint. */
export function withAlpha(color: string, alpha: number): string {
  if (color.startsWith('#') && color.length === 7) {
    const value = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
      .toString(16)
      .padStart(2, '0');
    return `${color}${value}`;
  }
  // hsl(...) from the hash fallback already carries its own alpha slot.
  return color.replace(/\/\s*[\d.]+\s*\)$/, `/ ${alpha})`);
}
