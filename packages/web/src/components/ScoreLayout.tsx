import { createContext, useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Height of the pinned bar, for code that scrolls the page itself: alphaTab's
 * follow-playback scrolling has to stop short of it, or the playing row ends up under it.
 */
export const StickyOffsetContext = createContext(0);

export interface ScoreLayoutProps {
  /** Breadcrumb links above the title. */
  readonly crumbs: ReactNode;
  readonly title: ReactNode;
  /** One line under the title (artist, versions, tempo...). */
  readonly meta?: ReactNode;
  /** Left side of the pinned bar, after the compact title (the player, say). */
  readonly controls?: ReactNode;
  /** Right side of the pinned bar. */
  readonly actions?: ReactNode;
  /** A second pinned row, full width (the editor's toolbar). */
  readonly toolbar?: ReactNode;
  readonly left?: ReactNode;
  readonly right?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * The page frame for every page that shows a score, laid out the way GitHub shows a file:
 * the site bar and the page title scroll away, then a compact bar with the actions pins
 * to the top, and the side rails pin beside the score with their own scrollbars. The
 * page itself keeps scrolling normally, so browser find, mobile scrolling and alphaTab's
 * follow-playback (which scrolls the window) all work unchanged.
 */
export function ScoreLayout({
  crumbs,
  title,
  meta,
  controls,
  actions,
  toolbar,
  left,
  right,
  className = '',
  children
}: ScoreLayoutProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [stuck, setStuck] = useState(false);
  const [height, setHeight] = useState(0);

  // The bar's height changes as its contents wrap, so it is measured, not assumed.
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const observer = new ResizeObserver(() => setHeight(bar.offsetHeight));
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    rootRef.current?.style.setProperty('--sticky-h', `${height}px`);
    // So scrollIntoView and anchor jumps land below the bar instead of under it.
    const html = document.documentElement;
    html.style.scrollPaddingTop = `${height + 16}px`;
    return () => {
      html.style.scrollPaddingTop = '';
    };
  }, [height]);

  // The sentinel sits just above the bar: once it has scrolled off the top, the title
  // has too, and the bar shows its compact copy.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setStuck(!entry.isIntersecting && entry.boundingClientRect.top < 0);
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  const grid = ['score-grid', left ? 'score-grid--left' : '', right ? 'score-grid--right' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <StickyOffsetContext.Provider value={height}>
      <div ref={rootRef} className={`score-layout ${className}`}>
        <header className="score-head">
          <div className="breadcrumb">{crumbs}</div>
          <h1>{title}</h1>
          {meta && <p>{meta}</p>}
        </header>
        <div ref={sentinelRef} className="score-sentinel" aria-hidden="true" />
        <div ref={barRef} className="score-bar" data-stuck={stuck || undefined}>
          <div className="score-bar__row">
            <div className="score-bar__title" aria-hidden={!stuck}>
              {title}
            </div>
            {controls && <div className="score-bar__controls">{controls}</div>}
            {actions && <div className="score-bar__actions">{actions}</div>}
          </div>
          {toolbar && <div className="score-bar__toolbar">{toolbar}</div>}
        </div>
        <div className={grid}>
          {left && <aside className="score-rail score-rail--left">{left}</aside>}
          <main className="score-main">
            <div className="score-main__inner">{children}</div>
          </main>
          {right && <aside className="score-rail score-rail--right">{right}</aside>}
        </div>
      </div>
    </StickyOffsetContext.Provider>
  );
}

/** A titled section of a side rail. */
export function RailSection({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="rail-section">
      <h2 className="rail__title">{title}</h2>
      {children}
    </section>
  );
}
