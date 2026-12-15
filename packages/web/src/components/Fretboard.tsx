const FRETS = 24;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MARKERS = new Set([3, 5, 7, 9, 15, 17, 19, 21]);

/**
 * A guitar neck with one row per string of the track, highest string on top as in tab.
 * Strings use alphaTab's numbering (1 = lowest); `tuning` is alphaTab's, highest first.
 * Click a fret to add that note to the beat (several build a chord); right-click (or the
 * context-menu key) adds it and moves on. Typing frets is the keyboard way to do the same,
 * so the cells stay out of the tab order.
 */
export function Fretboard({
  tuning,
  notes,
  cursorString,
  onEnter
}: {
  tuning: readonly number[];
  notes: readonly { string: number; fret: number }[];
  cursorString: number;
  onEnter: (string: number, fret: number, advance: boolean) => void;
}) {
  const frets = Array.from({ length: FRETS + 1 }, (_, f) => f);
  return (
    <div className="fretboard" role="group" aria-label="Fretboard. Click a fret to add that note, right-click to add it and move on.">
      {tuning.map((open, i) => {
        const string = tuning.length - i;
        return (
          <div key={string} className={`fretboard__string ${string === cursorString ? 'fretboard__string--cursor' : ''}`}>
            <span className="fretboard__open">{NOTE_NAMES[open % 12]}</span>
            {frets.map(fret => {
              const name = `${NOTE_NAMES[(open + fret) % 12]}, string ${i + 1}, fret ${fret}`;
              return (
                <button
                  key={fret}
                  type="button"
                  tabIndex={-1}
                  className={`fretboard__fret ${fret === 0 ? 'fretboard__fret--open' : ''}`}
                  title={name}
                  aria-label={name}
                  onClick={() => onEnter(string, fret, false)}
                  onContextMenu={event => {
                    event.preventDefault();
                    onEnter(string, fret, true);
                  }}
                >
                  {notes.some(n => n.string === string && n.fret === fret) && <span className="fretboard__note" />}
                </button>
              );
            })}
          </div>
        );
      })}
      <div className="fretboard__string fretboard__markers" aria-hidden>
        <span className="fretboard__open" />
        {frets.map(fret => (
          <span key={fret} className="fretboard__fret">
            {fret === 12 || fret === 24 ? '••' : MARKERS.has(fret) ? '•' : ''}
          </span>
        ))}
      </div>
    </div>
  );
}
