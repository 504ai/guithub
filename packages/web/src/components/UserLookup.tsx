import { useEffect, useState, type KeyboardEvent, type Ref } from 'react';
import { api } from '../api.js';
import type { UserMatch } from '../types.js';

/**
 * Accounts that could be added to `band` and match `query`, fetched once typing pauses.
 * `null` until there is an answer for a query of 2+ characters (or when the lookup
 * failed), so callers can tell "no matches" from "not asked yet".
 */
export function useAccountMatches(band: string, query: string): UserMatch[] | null {
  const q = query.trim();
  const [matches, setMatches] = useState<UserMatch[] | null>(null);

  useEffect(() => {
    // Earlier matches stay up while the next ones load, so the list doesn't flicker.
    if (q.length < 2) return setMatches(null);
    // Aborting on every keystroke keeps a slow answer for "mo" from landing after "mor".
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api
        .findBandCandidates(band, q, controller.signal)
        .then(result => setMatches(result.users))
        .catch(() => {
          if (!controller.signal.aborted) setMatches(null);
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [band, q]);

  return matches;
}

/** `text` with the part `query` matched (the start of it, or of a word) in bold. */
function Hit({ text, query }: { text: string; query: string }) {
  const lower = text.toLowerCase();
  const q = query.trim().toLowerCase();
  let at = -1;
  for (let i = 0; i <= lower.length - q.length; i++) {
    if ((i === 0 || lower[i - 1] === ' ') && lower.startsWith(q, i)) {
      at = i;
      break;
    }
  }
  if (at < 0 || !q) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="lookup__hit">{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

/**
 * A username field that suggests accounts as you type (the WAI-ARIA combobox pattern).
 * It stays free text: picking a suggestion only fills in the exact username, and the
 * server still checks it on submit.
 */
export function UserLookup({
  id,
  band,
  value,
  onChange,
  inputRef
}: {
  id: string;
  band: string;
  value: string;
  onChange: (value: string) => void;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const matches = useAccountMatches(band, value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = `${id}-list`;
  const showing = open && matches !== null;
  const count = matches?.length ?? 0;

  useEffect(() => setActive(0), [matches]);

  const pick = (match: UserMatch) => {
    onChange(match.username);
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!showing) return setOpen(true);
      if (count === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(current => (current + step + count) % count);
    } else if (event.key === 'Enter' && showing && count > 0) {
      // Picks the highlighted account; a second Enter (list closed) submits the form.
      event.preventDefault();
      const match = matches[active];
      if (match) pick(match);
    } else if (event.key === 'Escape') {
      if (showing) {
        event.preventDefault();
        setOpen(false);
      } else if (value) {
        event.preventDefault();
        onChange('');
      }
    }
  };

  return (
    <div className="lookup">
      <input
        id={id}
        ref={inputRef}
        value={value}
        onChange={event => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={listId}
        aria-activedescendant={showing && count > 0 ? `${id}-option-${active}` : undefined}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        required
      />
      <ul id={listId} role="listbox" className="lookup__list" hidden={!showing}>
        {matches?.map((match, index) => (
          <li
            key={match.username}
            id={`${id}-option-${index}`}
            role="option"
            aria-selected={index === active}
            className="lookup__option"
            // Mouse down would blur the input and close the list before the click lands.
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => setActive(index)}
            onClick={() => pick(match)}
          >
            <span className="lookup__username">
              <Hit text={match.username} query={value} />
            </span>
            <span className="lookup__name">
              <Hit text={match.displayName} query={value} />
            </span>
          </li>
        ))}
        {count === 0 && (
          <li className="lookup__empty" role="presentation">
            No account matches “{value.trim()}”.
          </li>
        )}
      </ul>
      <span className="visually-hidden" aria-live="polite">
        {showing ? `${count === 0 ? 'No' : count} matching account${count === 1 ? '' : 's'}` : ''}
      </span>
    </div>
  );
}
