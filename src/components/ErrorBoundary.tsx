import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  info: ErrorInfo | null;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, info: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", error, info);
    this.setState({ error, info });
  }

  reset = () => this.setState({ error: null, info: null });

  reload = () => window.location.reload();

  override render() {
    if (!this.state.error) return this.props.children;
    const { error, info } = this.state;
    return (
      <div className="flex h-[100dvh] w-full items-start justify-center overflow-y-auto bg-abyss p-6 text-ink">
        <div className="w-full max-w-2xl space-y-4">
          <h1 className="text-xl font-semibold text-danger-ink">Something went wrong</h1>
          <div className="rounded-lg border border-danger/50 bg-danger/15 p-4 text-sm text-danger-ink">
            <div className="font-medium">{error.name}: {error.message}</div>
          </div>
          {error.stack && (
            <pre className="max-h-72 overflow-auto rounded-lg border border-line bg-surface-1 p-3 text-xs text-ink-muted whitespace-pre-wrap">
              {error.stack}
            </pre>
          )}
          {info?.componentStack && (
            <pre className="max-h-48 overflow-auto rounded-lg border border-line bg-surface-1 p-3 text-xs text-ink-subtle whitespace-pre-wrap">
              {info.componentStack}
            </pre>
          )}
          <div className="flex gap-3">
            <button onClick={this.reset} className="rounded-lg bg-surface-2 px-4 py-2 text-sm hover:bg-surface-3">
              Try Again
            </button>
            <button onClick={this.reload} className="btn-primary">
              Reload Page
            </button>
          </div>
        </div>
      </div>
    );
  }
}
