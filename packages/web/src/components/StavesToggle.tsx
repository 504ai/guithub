import { RailSection } from './ScoreLayout.js';
import type { Staves } from '../staves.js';

const ONLY_ONE = 'At least one must be shown';

/** Small pictures of the two staves, as Guitar Pro's view buttons have. */
function NotationGlyph() {
  return (
    <svg className="staves-toggle__glyph" viewBox="0 0 20 16" aria-hidden="true">
      {[2, 5, 8, 11, 14].map(y => (
        <line key={y} x1="0" x2="20" y1={y} y2={y} />
      ))}
      <ellipse cx="9" cy="9.5" rx="2.6" ry="1.9" transform="rotate(-20 9 9.5)" className="staves-toggle__fill" />
      <line x1="11.4" x2="11.4" y1="9" y2="1" />
    </svg>
  );
}
function TabGlyph() {
  return (
    <svg className="staves-toggle__glyph" viewBox="0 0 20 16" aria-hidden="true">
      <text x="10" y="12" textAnchor="middle" className="staves-toggle__fill">TAB</text>
    </svg>
  );
}

/**
 * The rail's "Show" section: standard notation and tablature, each on or off. The last
 * one on can't be turned off. `tabUnavailable` is for a track without a tuning, which has no tab.
 */
export function StavesToggle({
  staves,
  onChange,
  tabUnavailable = false
}: {
  staves: Staves;
  onChange: (next: Staves) => void;
  tabUnavailable?: boolean;
}) {
  const tabOn = staves.tab && !tabUnavailable;
  const notationOn = staves.notation || !tabOn;
  return (
    <RailSection title="Show">
      <div className="rail-list staves-toggle">
        <button
          type="button"
          className={`rail-item staves-toggle__item ${notationOn ? 'rail-item--active' : ''}`}
          aria-pressed={notationOn}
          disabled={notationOn && !tabOn}
          title={notationOn && !tabOn ? ONLY_ONE : undefined}
          onClick={() => onChange({ ...staves, notation: !staves.notation })}
        >
          <NotationGlyph />
          <span className="rail-item__name">Standard notation</span>
        </button>
        <button
          type="button"
          className={`rail-item staves-toggle__item ${tabOn ? 'rail-item--active' : ''}`}
          aria-pressed={tabOn}
          disabled={tabUnavailable || (tabOn && !staves.notation)}
          title={tabUnavailable ? 'This track has no tablature' : tabOn && !staves.notation ? ONLY_ONE : undefined}
          onClick={() => onChange({ ...staves, tab: !staves.tab })}
        >
          <TabGlyph />
          <span className="rail-item__name">Tablature</span>
        </button>
      </div>
      {tabUnavailable && <p className="rail__note">This track has no tablature.</p>}
    </RailSection>
  );
}
