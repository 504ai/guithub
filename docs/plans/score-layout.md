# Pinned controls and a centred score

Status: in progress. Phases 1 and 2 done.

## Goal

On every page that shows a score (song, editor, compare, blame), the controls stay put
while the tab scrolls, the way GitHub shows a file: the site bar and the page title
scroll away, then a compact bar with the actions pins to the top, and the side panels
pin beside the content with their own scrollbars. The score is centred.

## Decisions (from the user)

| Question | Answer |
|---|---|
| Scroll model | GitHub-style: the page scrolls; the bar and side panels are sticky, and the panels scroll on their own. Not an app frame where only the score box scrolls |
| Pages | All four: song, editor, compare, blame, in phases |
| Editor | One pinned toolbar strip on top; the Bar and Track fields move to a pinned right panel; the shortcuts move to a `?` dialog |
| Look | As GitHub's UI: existing palette and system fonts, no new brand work |

## Design

`components/ScoreLayout.tsx` is the frame every score page uses:

- **Title** (breadcrumb, h1, meta): in normal flow, scrolls away.
- **Pinned bar:** the player or tools on the left, the actions on the right, and an optional second row (the editor's toolbar). When the title has scrolled off, a sentinel above the bar sets `data-stuck`, and the bar shows a compact copy of the title. This is GitHub's sticky file header.
- **Rails:** `position: sticky` below the bar, `max-height` of the rest of the window, and `overflow: auto`, so a long history or change list scrolls on its own.
- **Score column:** at most 1100px wide, centred. alphaTab fills the width it is given, so this centres the sheet.

The bar's height is measured (ResizeObserver), not assumed. It is published as
`--sticky-h` for the rails, as `scroll-padding-top` on `<html>` (so `scrollIntoView` lands
below the bar), and through `StickyOffsetContext` for alphaTab.

Widths: three columns at 1280px and up. Below that, the left rail turns into a row of
chips above the score. Below 1000px it is one column, and only the bar stays pinned.

## Phases

### 1. Frame and song page: done

- `ScoreLayout`, `RailSection` and a small `Menu` (on `<details>`, with closing on Escape and on an outside click).
- The site top bar no longer sticks; it scrolls away as GitHub's does.
- Song page:
  - Player and actions in the pinned bar; Download and Transfer in a "More" menu.
  - Left rail, "Tracks": replaces both the track tabs and the Tracks table, and shows tuning and capo.
  - Right rail, "History".
- `TabViewer` takes `onPlayerApi`, so a page can put the play controls in its own bar.
- `usePlaybackScroll` (in `PlayerBar.tsx`) replaces the fixed `scrollOffsetY: -100`:
  - The offset follows the measured bar height.
  - Follow-playback scrolling is on only while playing. alphaTab scrolls to its cursor when a score loads, which, measured on a 125-bar song, jumped the page 227px past the title on every visit. The editor already did this for itself.
- The score sheet is `isolation: isolate`, so alphaTab's cursor layers no longer draw over the pinned bar.
- Visible `:focus-visible` rings on buttons, tabs, rows and menu items; `prefers-reduced-motion` turns off the bar's transition and the song cards' hover lift.

Checked in headless Chrome at 1440, 1150 and 800px, dark and light, on a 125-bar 2-track
song and a 19-bar 4-track song: the bar pins and condenses, the rails stay put, the score
is centred, and the page no longer moves on load.

### 2. Editor: done

- **Pinned bar:** player, commit message, Save and Discard/Close, plus one toolbar row: notes, rhythm and bars, then techniques, then `?`. The two groups keep their own `role="toolbar"`, but they flow as one row, so at 1280px and up it fits on one line (a 93px bar). Before, four toolbars and a help paragraph all scrolled away.
- **Right rail:** where the cursor is, then the latest status message (a refused edit's reason stays visible while you scroll), then the Bar fields, the Track list and fields, and Add a track. The fields are labelled in words (Tempo, Time, Key, Section, Repeat) rather than by symbol.
- **Shortcuts:** the help paragraph became a native `<dialog>`, opened by `?` or the `?` button, grouped as Notes, Rhythm and bars, Techniques, Everything else. Keys typed inside it don't reach the editor, and closing it puts focus back on the tab.
- **Scrolling:** the editor uses `usePlaybackScroll`, so its own scroll-mode switching went away.
- **Unchanged:** the edit logic, keyboard handling, cursor and pending-fret overlays.

Checked in headless Chrome at 1440 and 1280px:
- the page doesn't move on load
- arrows move the cursor, typing a fret applies it and enables Save, and Ctrl+Z undoes it
- `?` opens the shortcuts, an `H` typed inside them doesn't edit, and Esc closes them and returns focus to the tab
- the rail's fields and track list show the cursor's bar and track
- with playback started, the page follows, and the playing row's top sits 16px under the pinned bar

### 3. Compare and blame

- Compare: the From/To pickers, the layout toggle and the track tabs move into the pinned bar; a right rail lists the changed bars and jumps to them.
- Blame: By author / By age becomes the same segmented control as Compare's; a right rail holds the author key and the bar-by-bar table.

## Skipped (not asked for)

- No palette, font or brand changes; no server, core or data changes; no new dependencies.
- The remaining all-caps panel titles elsewhere are left as they are.

## Risks

- alphaTab's follow-playback scrolls the window, which still works because the page scrolls. Only the offset changed, and it is now measured.
- The editor's click and cursor maths use `getBoundingClientRect()` relative to the mount, so the pinned bar doesn't move them. Phase 2 checked this with the keyboard; clicking on notes still needs a check by hand.
