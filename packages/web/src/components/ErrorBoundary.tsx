import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * Catches an error thrown while a page draws, which would otherwise leave a blank page,
 * and says what happened instead. The editor saves a draft as soon as an edit changes the
 * text, before the new score is drawn, so the draft can hold the very edit that failed:
 * restoring it may stop the page again, and then the draft has to be discarded. Shell keys
 * it by path, so moving to another page starts clean.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('GuitHub: the page stopped with an error.', error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="container">
        <div className="error-banner page-error" role="alert">
          <h1 className="page-error__title">This page stopped working</h1>
          <p>
            Reload to carry on. In the editor, your unsaved edits are kept as a draft. If restoring
            them stops the page again, choose <strong>Discard them</strong> instead.
          </p>
          <p className="page-error__detail mono">{error.message}</p>
          <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
            Reload page
          </button>
        </div>
      </div>
    );
  }
}
