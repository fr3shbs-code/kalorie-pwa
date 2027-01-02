import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Nieobsłużony błąd interfejsu Kalorie PWA:', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: 'var(--bg)',
          color: 'var(--text)',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 380,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-lg)',
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            textAlign: 'center',
          }}
        >
          <h1 style={{ margin: 0, fontSize: 19, fontWeight: 700 }}>Coś poszło nie tak</h1>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--text-muted)', lineHeight: 1.5 }}>
            Wystąpił nieoczekiwany błąd interfejsu. Twoje dane lokalne w IndexedDB są bezpieczne —
            odśwież aplikację, aby kontynuować.
          </p>
          {this.state.error?.message && (
            <details style={{ textAlign: 'left', fontSize: 12, color: 'var(--text-dim)' }}>
              <summary style={{ cursor: 'pointer' }}>Szczegóły techniczne</summary>
              <pre
                style={{
                  margin: '8px 0 0',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
              >
                {this.state.error.message}
              </pre>
            </details>
          )}
          <button
            type="button"
            className="btn btn-primary"
            style={{ width: '100%', marginTop: 4 }}
            onClick={this.handleReload}
          >
            Odśwież aplikację
          </button>
        </div>
      </div>
    );
  }
}
