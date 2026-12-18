# In-browser tab editor and playback

Status: plan, not started. Branch off `main` once `feat/bands` lands (edit permission reuses `songAccess(..., 'write')`).

## Goal

A member with write access opens a song, clicks **Edit**, changes the tab directly on the
rendered score (click a note, type a fret), plays it back, and saves. Saving creates a new
version (a git commit) exactly like an upload, so history, diff and blame keep working
unchanged. Playback is also available on the song page.

## Decisions (from the user)

| Question | Answer |
|---|---|
| Editing style | Click-and-type on the rendered tab (no text editor) |
| Stored format | alphaTex is the main file of every version. Uploaded files are kept alongside as a reference. |
| Playback | Editor and song page (not diff/blame) |
| v1 scope | Notes, durations and bars, techniques, song structure. All four, delivered in phases. |

## Phase 0 results (2026-11-28)

The spike was run on 293 real tab files (mostly GP5, some GP4) and on a 361-bar, 12-track
GP5 song. The spike page has been deleted. The round-trip check is kept as
`scripts/atex-roundtrip.mjs <folder>`.

**Edits on top of alphaTex are stable.** Under this design, an upload's canonical text
already comes from `song.atex`, so the question that matters is whether alphaTex → edit →
alphaTex changes only the edited bar. For 243 of the 256 files that convert, changing one fret
changes exactly 1 canonical line. In the other 13, it changes 2–4 lines. Phase 1 needs to find
out why (likely a second-pass drift in alphaTab's exporter). New uploads therefore need no
canonical change or format version bump.

**Converting from Guitar Pro.** Each file was converted to alphaTex and back:

| Result | Files |
|---|---|
| Same MIDI notes (tick, pitch, velocity; channels ignored) | 244 (83%) |
| Different MIDI notes: from 0.01% to ~10% of note events per file (median 1.3%), some adding or losing whole notes (e.g. 1041 lost and 630 added out of 18,355) | 12 |
| Export fails. 36 files: alphaTab writes drum grace notes in guitar syntax and its own importer rejects them. 1 file: another importer error | 37 |

The canonical text matches exactly for only 10 of 293 files. Once the harmless differences are
filtered out, very little real loss remains:
- Harmless (how the data is stored, not the music):
  - Drum notes: GP5 stores the GP7 default articulation id (`!42`), alphaTex stores an index
    (`!0`). The notes inside a drum chord are also reordered. (Fixed in canonical format 2: canonical writes the drum number either way.)
  - `durationPercent` 0 (or junk values like 1e103) on palm-muted notes is dropped.
  - MIDI channels are renumbered.
  - Rests in empty bars change length.
  - Trailing bars are dropped (65 files; 0 of them had any notes in the dropped bars).
- Real loss: `double-bar` (90 files). Also palm-mute dynamics in 4 files and a triplet rest in 4.

**Existing history is where the noise appears.** Songs already uploaded have canonical text
derived from Guitar Pro. Their first edit compares alphaTex-derived canonical against it, so
untouched bars show as changed. On the 361-bar song, one edited note showed up as 368 changed
lines (palm mutes and drums). Handled by a conversion commit (below).

**Editor mechanics, on the 361-bar song (12 tracks, one track shown):**
- Click-to-select works with `includeNoteBounds: true`, using `noteMouseDown` and
  `boundsLookup.findBeat(...).notes[].noteHeadBounds`. Changing `note.fret` and calling
  `renderScore` is all an edit needs.
- Initial render takes ~1.4 s. Re-rendering after an edit takes **~530 ms**, and the
  `firstChangedMasterBar` hint makes no difference. That's fine for one edit at a time but
  laggy when typing several in a row. Phase 1 should debounce (render ~150 ms after the last
  key) and draw the new fret in an overlay right away.
- Exporting alphaTex takes 38 ms (384 KB). Re-import plus canonicalize takes 109 ms. Undo by
  snapshot is affordable.
- Playback needs `audioWorklets: true` (otherwise the worklet 404s and playback stalls at tick
  1). The soundfont loads from `/soundfont/sonivox.sf2`. `renderScore` does **not**
  regenerate MIDI: the editor must call `api.loadMidiForScore()` after edits (cost not measured;
  call it when Play is pressed, not on every edit).

### Decided: one conversion commit per existing song

New uploads and edits need nothing special (see above). For songs already in history:

- **When:** if the tip commit has no `song.atex`, the conversion runs the first time
  someone opens the song in the editor (`POST /editable`) and also before an upload lands
  on it, since an upload's canonical text now comes from alphaTex too. It runs lazily, so
  there is no migration and songs nobody touches are never converted. A song whose export
  fails is not converted, and editing stays off for it. If such an upload lands on a
  converted song, its canonical text comes from the original, so that one diff shows
  representation noise.
- **What:** `commitVersion` with the alphaTex exported from the tip's original. It is a
  `source: "conversion"` version in `version.json`, written by a fixed system author ("GuitHub")
  with the message "Converted for editing". It uses the same compare-and-swap; on a race,
  re-check whether the tip now has `song.atex`.
- **Blame:** `blameTrack` in `history.ts` adds `--ignore-rev <commit>` for each conversion
  commit. Conversion commits are recorded in a `conversion_commits` table (appended
  migration). There is no versions table, and commit authors and messages are supplied by
  users, so neither can serve as the marker. Tested on
  2026-11-28 with git and `-M -C`: when a bar's text changes in place, the bar is attributed
  back to its previous author, and later edits keep their own author. Any line git can't map
  back stays on the conversion commit, so the blame UI shows those as "converted", not as a
  person.
- **History UI:** the versions list shows a conversion as a muted system entry labelled
  "Converted for editing (GuitHub)". It is not labelled as musically unchanged, because 12
  of 293 real files did change notes. Its diff shows what changed.

Either way: report the drum-grace export bug and the `double-bar` loss upstream to alphaTab.
Until they are fixed, files whose export fails can't be edited, and the upload says why.

## How storage changes

Each version commit gets one new file, `song.atex`, the alphaTex form of the score. That file
is what the editor loads and what gets saved.

| File | Upload commit | Edit commit |
|---|---|---|
| `song.atex` | new: produced from the upload with `AlphaTexExporter` | new: the bytes the editor sent, after the server checks them |
| `original.<ext>` | the uploaded bytes, unchanged | **not present** |
| `song.json`, `version.json`, `structure.tab`, `tracks/*.tab` | as today | as today, derived from `song.atex` |

- **Diff and blame do not change.** They still read the one-line-per-bar canonical files. Those
  are always derived on the server, never sent by the client. alphaTex is the source of truth;
  the canonical files are the index git diffs over.
- **Canonical is derived from alphaTex on every commit, uploads included.** That way an upload
  and a later edit of the same bars produce identical canonical lines, so the first edit's
  diff shows only what the editor changed. `CANONICAL_FORMAT_VERSION` does not change: the
  grammar of the canonical files stays the same.
- **Upload round-trip check.** For an upload: parse the bytes → canonical A; export alphaTex →
  re-import → canonical B. If A ≠ B, alphaTex loses something in this file. Store it anyway
  using B (the alphaTex reading), and return a warning ("some details of this file can't be
  edited in GuitHub and were simplified: …") naming the bars that differ. The original stays in
  `original.<ext>` for download. Trigger the warning on real loss, not raw canonical inequality.
  Real loss is a MIDI difference or the `double-bar` class; raw inequality fires for nearly every
  file. If the export fails (13% of files), the commit has no `song.atex`, its canonical text
  comes from the original as it does today, and editing is turned off for that version.
- **Old commits** have no `song.atex`. On read, derive it from `original.<ext>`. History is
  never rewritten.
- **`version.json`** gains `"source": "upload" | "edit"` and `"baseCommit"` for edits.
  `originalFilename`/`originalSha256` describe `song.atex` for edits. There is no DB migration
  unless the versions list needs to show "edited in browser". If it does, add a new migration
  entry (never edit an old one).
- **Downloads** (`/versions/:commit/file`): the `original.<ext>` of that commit if it has one,
  otherwise `song.atex`. A "Download as .gp" option (`Gp7Exporter`) is listed under Skipped.

## Server

1. `songs.ts`
   - `parseScore` accepts `.atex`: decode UTF-8 and use `AlphaTexImporter`. Don't rely on
     `ScoreLoader` sniffing it, even though that worked in the spike.
   - `commitVersion` writes `song.atex` and derives canonical from it, as above.
   - New optional input `expectedParent`. If set and `MAIN_REF` ≠ it → `UploadError(409)`:
     "This song changed since you started editing." The existing compare-and-swap stays
     as it is.
2. `app.ts`
   - `POST /api/songs/:owner/:slug/edits`: JSON `{ baseCommit, atex, message }`, validated with
     zod. Size limit = the upload limit. Checks `songOr404(..., 'write')`. Calls `commitVersion`
     with `filename: 'song.atex'` and `expectedParent: baseCommit`. It runs the same
     parse-twice determinism check as uploads. This is a trust boundary: the alphaTex comes
     from the browser.
   - `POST /api/songs/:owner/:slug/editable` (write access): converts if needed, then returns
     `{ commit, atex }` for the tip. Returns 422 when the song can't be converted. On a song
     with no versions it first commits a blank tab ("Started from scratch", issue #38).
   - `GET /api/songs/:owner/:slug/versions/:commit/score`: what viewers render, which is
     `song.atex` if present, else the original.
3. Tests (`api.test.ts`): edit round trip (an edit commit diffs as exactly the bars changed);
   stale `baseCommit` → 409; no write access → 404; oversize → 413; malformed alphaTex → 400;
   an old upload-only commit still serves alphaTex.

## Core (pure, tested): `packages/core/src/edit.ts`

Edit operations are pure functions on an alphaTab `Score`, because core has tests and web
has none. Each one changes the score and calls `score.finish(settings)`. The editor just calls
them.

- Phase 1 (notes): `setFret`, `setString`, `addNote`, `deleteNote`, `toggleRest`
- Phase 2 (durations and bars): `setDuration`, `toggleDot`, `setTuplet`, `insertBar`,
  `deleteBar`, `copyBar`/`pasteBar`
- Phase 3 (techniques): `toggleEffect(note|beat, kind)` for hammer/pull, slide, bend (preset
  amounts), vibrato, palm mute, let ring, harmonic, dead note, ghost, accent, tie
- Phase 4 (structure): `setTempo`, `setTimeSignature`, `setKey`, `setSection`, `setRepeat`,
  `addTrack`/`removeTrack`, tuning

Tests: each op followed by an alphaTex export/re-import must be stable (fast-check over random
op sequences on the fixtures). Plus one canonical-diff assertion per op ("setFret on bar 3 →
diff touches bar 3 only").

## Web

1. **Playback** (can ship alone, first)
   - `vite.config.ts`: remove `dropSoundfont`, set `audioWorklets: true`.
   - `TabViewer.tsx`: an `enablePlayer` prop. The soundfont is loaded only on the first press
     of Play. Controls: play/pause, stop, tempo %, metronome, loop selection, track
     mute/solo. The current beat is highlighted (alphaTab does this).
   - Check that `start.ts`'s "asset-looking paths 404" rule serves `/soundfont/*` and the
     worklet files, and that any CSP allows the worker and worklet.
   - Update the "no audio playback" / "Playback is disabled" lines in `CLAUDE.md`.
2. **Editor page** `/:owner/:song/edit` (shown only to members with write access)
   - Loads `.../versions/<tip>/atex` and remembers the tip as `baseCommit`.
   - The cursor is a (track, bar, beat, string) position, drawn with `boundsLookup`. Click
     selects a beat or note. Arrow keys move. Digits type a fret (two digits within 500 ms make
     10–24). Delete removes. Number keys with a modifier set the duration. Shortcut keys apply
     effects. A small toolbar repeats every shortcut so it is reachable without the keyboard
     and has accessible labels.
   - Each edit calls a core op, then re-renders. Undo/redo keeps a stack of alphaTex snapshots
     (simple and correct; the text is small).
   - **Save** asks for a commit message and POSTs `{ baseCommit, atex, message }`. On 409 the
     edits are kept and the editor offers "open latest in a new tab to compare". It does not
     auto-merge.
   - A `beforeunload` guard protects unsaved edits. A draft is autosaved to `localStorage`,
     keyed by song and base commit.

## Phases

0. **Spike: done, go** (see Phase 0 results). The editor mechanics and playback work. The
   existing-songs decision is made (conversion commit).
1. Playback on song page + editor (alphaTex storage, save endpoint, note edits).
   **Built (2026-11-28, branch `feat/editor`, not committed):** playback, `song.atex` storage, `POST /editable` (converts old songs lazily, including before an upload), `POST /edits`, `GET /versions/:commit/score`, blame `--ignore-rev` via the `conversion_commits` table, core ops (`setFret`, `setString`, `addNote`, `deleteNote`, `setRest`), editor page. Measured: one edit on the 361-bar song shows up in ~0.65 s.
   Left for later:
   - track mute/solo
   - tests for an oversize edit (413) and for the 422 path (covered only by hand)
   - the conversion label on Compare, and "converted" in blame for lines git can't map back
   - a cursor that marks the string as well as the beat
   - drafts are keyed by base commit, so after a refused (409) save, a reload no longer
     offers the edits (they stay on screen until then)
   - phase 2 (durations and bars)
2. Durations and bars.
   **Built (2026-11-30, branch `feat/editor`):** `setDuration`, `toggleDot`, `toggleTriplet`,
   `insertBeat`/`deleteBeat` (added: without them a changed length leaves a gap you can't
   fill), `insertBar`/`deleteBar` (whole score, all tracks), `copyBar`/`pasteBar` (clip kept in
   sessionStorage), and `barLength` (the editor warns about over- and underfull bars; both
   round-trip stably, so they are allowed). Keys: Alt+1–7 length, `.` dot, `T` triplet,
   `I`/Insert add beat, Ctrl+Delete delete beat, Ctrl+C/V copy and paste bar.
   - `deleteBar` moves a section, a repeat start or the tempo to the next bar, and a repeat end
     to the previous bar. It drops a one-bar repeat, alternate endings and jumps.
   - An inserted bar is one whole rest, with the time signature and key of the bar before it.
   - Not tested: multi-staff tracks, pickup bars (they show as "too short"), alternate
     endings, inserting a bar between tied bars.
3. Techniques.
   **Built (2026-11-30, branch `feat/editor`):** `toggleNoteEffect` for hammer/pull, slide
   (shift), vibrato (slight), palm mute, let ring, natural harmonic, dead, ghost, accent
   (normal), staccato and tie (from the previous note on the string, copying its fret);
   `setBend` 0/1/2 semitones; `noteEffects` drives the toolbar's pressed state. Keys: H, S,
   B (cycles half, full, off), V, P, L, N, X, G, A, C, Shift+T.
   - Hammer/slide and dead/harmonic switch rather than stack (a musical choice; alphaTab
     could store both). Ghost and dead stack.
   - Variants count as one: a legato slide or heavy accent shows as off, and toggling turns
     it into the shift/normal variant.
   - Hammer, slide and tie are refused without a note to connect to, or when alphaTab
     would drop the connection on save.
   - Not tested: chords, a second voice, the bass track, bends on tied notes; bend shapes
     other than bend-and-hold, and other harmonic types, can't be entered yet.
4. Song structure and tracks.
   **Built (2026-11-30, branch `feat/editor`):** `setTempo`, `setTimeSignature`, `setKey`,
   `setSection`, `setRepeat` (start, and an end played 2-16 times), `barStructure` (what the
   toolbar shows), `addTrack` (appended; whole-rest bars; the two lowest free MIDI channels,
   never 9), `removeTrack`, `renameTrack`, `setTuning` (same string count; frets stay, so the
   pitch changes, as in Guitar Pro). The editor has a "Bar" row (tempo, time, key, section,
   repeats) and a "Track" row (name, tuning preset, remove, add with a tuning preset).
   Fields apply on Enter or blur, so typing a tempo is one undo step.
   - Tempo, time signature and key apply from this bar to the next bar that changes them.
     Changing the time signature doesn't rewrite bars: over- and underfull bars get the
     existing warning, but only for the bar under the cursor.
   - Key is stored per staff in alphaTab; `setKey` sets every staff (setting the master bar
     only changes the first track).
   - alphaTex reads a mid-song `\tempo` followed by a quoted drum note as one tempo with a
     label, and the note is lost; only the first track's bars carry `\tempo`, so this hits
     songs whose first track is drums. `removeTrack` refuses to leave drums first. Any edit
     whose alphaTex doesn't read back unchanged is refused, by the editor when it is made
     and by `POST /edits` (400) on save, so a tempo change on such a song is refused rather
     than saved with a note missing. An upload whose first track is drums and that has tempo
     changes may hit the same bug (not checked).
   - Canonical text leaves out a tempo that repeats the tempo in force (the alphaTex keeps
     it), so setting bar 1 to a later bar's tempo shows that later bar's tempo as removed.
   - Diff quirks seen in the browser test: removing one track and adding another in the
     same save pairs them by position (the diff shows Drums -> Bass as a change, not a
     removal and an addition); and moving a time signature change by one bar shows in the
     structure diff as a bar added and a bar removed.
   - Not done: string-count changes in `setTuning`, capo, instrument choice beyond
     guitar/bass, reordering tracks, multi-staff tracks, alternate endings and jumps.

Each phase is one PR.

## Skipped (not asked for)

- Creating a new song from scratch in the editor (needs an empty-score template)
- Uploading `.atex` files directly (the parser will accept them, but the upload UI and
  `ACCEPTED_EXTENSIONS` are left unchanged)
- Exporting edits back to `.gp` (`Gp7Exporter` exists; small follow-up)
- Real-time multi-user editing and merging concurrent edits: a stale save just gets a 409
- A raw alphaTex text view for power users

## Risks

- **alphaTex fidelity on real files.** If alphaTab's alphaTex drops features that real Guitar
  Pro files use, those uploads get "simplified" on their way into history. Phase 0 measures it.
- **Re-render cost** on long scores while typing.
- **Soundfont size** (~2.3 MB): loaded only when someone presses Play, but it is back in the
  deploy.
