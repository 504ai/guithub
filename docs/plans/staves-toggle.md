# Show notation, tablature or both (#22)

Status: done. All phases are in this branch.

## Goal

Like Guitar Pro's view buttons: the song page and the editor can show standard notation, tablature, or both. At least one is always on. The toggles sit in the left rail of both pages.

## Design

- `staves.ts`:
  - `useStaves()` keeps the choice in localStorage (`guithub_staves`), so it is shared by both pages and kept between visits. The default is both.
  - `applyStaves(score, staves)` sets each staff's `showStandardNotation` and `showTablature`.
- **Stave profile:** both pages render with `StaveProfile.Default`, which follows those flags. alphaTab draws a stave only when the staff's own flag allows it, so switching the profile alone (Tab, Score) could draw nothing for a staff whose file has tab turned off.
- **Staves with no tab:** drums and instruments without a tuning keep their notation whatever the choice, so a staff is never left empty.
- **Display only:** the flags are set only on the score being drawn. The editor's edits re-read the alphaTex text, so the saved text is the same in every view.
- `components/StavesToggle.tsx`: the rail's "Show" section.
  - Two `aria-pressed` buttons; the one that is the only one on is disabled.
  - On a drum track the editor disables Tablature.
  - Under 1280px it joins the track chips in one row.
- `TabViewer`:
  - Its unused `showNotation` prop is replaced by `staves`.
  - The choice is applied in `scoreLoaded`, which runs before the first render, and a change re-engraves the loaded score without reloading it.
  - Compare and Blame don't pass `staves` and draw what the file asks for, as before.

## Phases

### 1. Toggle and song page: done

Checked in headless Chrome on a 2-track song and a guitar + drums song:
- each mode draws the right staves; the last one on can't be turned off;
- the choice survives a reload;
- in tab-only mode, drums still show their notation;
- dark and light themes, and the chip row at 1150px.

### 2. Editor: done

- With both staves drawn, alphaTab registers each beat once per stave, notation first. The cursor and clicks therefore use the last bounds, the tab stave's.
- **With notation only:** the cursor marks the note head on the cursor's string, or a narrow column over the beat when the string is empty.
- **Clicking:** a click on the tab stave picks the nearest string; a click on the notation keeps the current string.
- **Typed frets:** a typed fret is shown at once as an overlay on the tab line, so the overlay is skipped when tab is hidden.

Checked in headless Chrome, in all three modes:
- arrows move the cursor;
- typing a fret enables Save, and Ctrl+Z undoes it;
- switching views leaves the song unchanged (Close, not Discard);
- clicks pick the string as above;
- a drum track disables Tablature.
