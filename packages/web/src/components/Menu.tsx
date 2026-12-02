import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A small drop-down for actions that don't need a place in the pinned bar. Built on
 * <details>, so it opens and closes without script; script only adds closing on a click
 * outside it or on Escape, which <details> doesn't do by itself.
 */
export function Menu({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement | null>(null);

  useEffect(() => {
    const close = (event: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        menu.open = false;
        menu.querySelector('summary')?.focus();
        return;
      }
      if (!menu.contains(event.target as Node)) menu.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);

  return (
    <details ref={ref} className="menu">
      <summary className="btn btn--icon" title={label} aria-label={label}>
        ⋯
      </summary>
      <div className="menu__panel">{children}</div>
    </details>
  );
}
