import { RailSection } from './ScoreLayout.js';
import { GM_DRUMS } from '../gm.js';

const KEY = 'guithub_drum_map';

/** Which drum each number on a drum track's tab lines is, as Guitar Pro's percussion panel shows. */
export function DrumMap() {
  return (
    <RailSection title="Drums">
      <details
        className="drum-map"
        open={localStorage.getItem(KEY) === 'open'}
        onToggle={event => localStorage.setItem(KEY, event.currentTarget.open ? 'open' : 'closed')}
      >
        <summary className="rail-item">Drum map</summary>
        <ul className="drum-map__list">
          {GM_DRUMS.map(([id, name]) => (
            <li key={id}>
              <span className="drum-map__id">{id}</span> {name}
            </li>
          ))}
        </ul>
      </details>
    </RailSection>
  );
}
