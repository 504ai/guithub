import type { ButtonHTMLAttributes } from 'react';

/**
 * A toolbar button that shows a symbol; its name (and shortcut) is the tooltip and the
 * accessible name, so screen readers still hear "Undo (Ctrl+Z)", not "↶".
 */
export function Tool({
  name,
  keys,
  className = '',
  ...rest
}: { name: string; keys?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const tip = keys ? `${name} (${keys})` : name;
  return <button type="button" className={`btn btn--icon ${className}`} title={tip} aria-label={tip} {...rest} />;
}
