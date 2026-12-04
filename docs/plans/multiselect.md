# Selecting several beats in the editor (#34)

Status: done. All phases are in this branch.

## Goal

The editor edits one note at a time. Let the user select a run of beats and edit them together.

## Decisions (from the user)

| Question | Answer |
|---|---|
| What a selection is | A range of beats, as in Guitar Pro |
| How to select | Shift+arrows, Shift+click, and click-and-drag |
| What works on it | Delete; duration, dot, triplet; techniques; copy/paste; frets up/down |

## Design

**Core** (`packages/core/src/edit.ts`): a `BeatRange` is two beats of one staff's voice, either way round. Everything between them is in it, across bars. The ops:

| Op | What it does |
|---|---|
| `beatsInRange` | The range's beats in order. An empty bar's placeholder beat is left out. |
| `clearRange` | Removes the notes, leaving rests of the same lengths. |
| `deleteRange` | Removes the beats; later beats in each bar move up. A bar left empty gets a whole rest (a second voice gets its empty stand-in). |
| `setRangeDuration`, `toggleRangeDot`, `toggleRangeTriplet` | Apply to every beat. A toggle on a mixed range turns everything on; it turns off only if all are already on (Guitar Pro's rule). |
| `toggleRangeEffect` | The same rule, for every note. Notes that can't take the technique (a slide with no next note) are skipped; it is refused only if none can. `toggleNoteEffect` was split into `setEffect` plus one `settle`, so a range settles once rather than once per note (each settle re-imports the score). |
| `shiftFrets` | Moves every fret by ±1. Tied chains move together, even past the range. Refused as a whole if any fret would leave 0–30. |
| `copyRange`, `pasteClip` | Whole bars (the first and last bar complete) copy all their voices and paste over as many bars, refused if the song is too short. Anything less copies the beats, which are inserted before the cursor, so nothing is overwritten. `copyBar` and `pasteBar` are now wrappers. Clips from before have no `beats` flag and paste as bars, as they did. |

**Editor** (`pages/Editor.tsx`)
- **State:** `anchor` is the fixed end, and the cursor the moving end. They form a range only when both are on the same voice and on different beats.
- **Selecting:**
  - Shift+←/→ extends.
  - Shift+click extends from the cursor. The anchor is read before the click moves the cursor.
  - A drag uses alphaTab's `beatMouseMove`, which it sends only while the button is down.
  - Esc, a plain click, a plain arrow or another track clears it.
- **Drawing:** alphaTab's playback-range highlight (`highlightPlaybackRange`), without applying it as a playback range. It is drawn again on `postRenderFinished`, and coloured by `.at-selection div`.
- **The rail** says "Bars 3–5 · 12 beats selected".
- **Every action goes through the selection when there is one:**
  - Delete and R clear the notes; Ctrl+Delete removes the beats.
  - Alt+1–7, `.`, `T` and the technique keys apply to the whole range.
  - Ctrl+↑/↓ moves the frets (without a selection, the cursor's note).
  - Ctrl+C / Ctrl+V copy and paste.
- **Undo:** each action is one `apply`, so one undo step.

## Phases

1. **Core range ops and tests:** done.
2. **Selection UI, actions, shortcuts:** done.
3. **Docs:** done.

## Checked

- **Core tests:** a range across a barline, either way round; clearing; deleting, including a whole bar; a duration; a mixed dot toggle; a technique on and off, skipped where it can't apply; a fret shift moving a tied note in the next bar and refused past the neck; whole-bar and part-bar copy/paste, with the source left untouched and a paste refused past the song's end.
- **Headless Chrome:**
  - Shift+→ ×5 selects 6 beats across a barline, and the highlight is drawn.
  - P, Ctrl+↑ and Alt+3 apply to the selection, and three Ctrl+Z steps undo them.
  - Esc clears.
  - A drag selects 7 beats, and Shift+click extends across bars.
  - 12 copied beats paste before the cursor (the bar is flagged too long).
  - Ctrl+Delete removes a dragged selection.
  - 2 whole bars copied onto bars 3–4 make them identical to bars 1–2.
