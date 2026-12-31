import { Component, type ErrorInfo, type ReactNode } from "react";
import { appLog } from "../lib/appLog";

interface Props {
  children: ReactNode;
  /** Name of the part of the app being guarded, e.g. "Test". Without it, the whole page is replaced. */
  area?: string;
  /** For pop-ups: closes the one that failed. */
  onClose?: () => void;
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
    appLog.error("app", `${this.props.area ?? "The app"} stopped working.`, error);
    this.setState({ error, info });
  }

  reset = () => this.setState({ error: null, info: null });

  reload = () => window.location.reload();

  override render() {
    if (!this.state.error) return this.props.children;
    const { error, info } = this.state;
    const { area, onClose } = this.props;
    const details = [error.stack ?? `${error.name}: ${error.message}`, info?.componentStack].filter(Boolean).join("\n");
    const body = (
      <div role="alert" className="w-full max-w-xl space-y-4 rounded-xl border border-line-strong bg-surface-1 p-5 text-sm text-ink">
        <div>
          <h2 className="text-lg font-semibold text-parchment">{area ? `${area} hit a problem` : "Something went wrong"}</h2>
          <p className="mt-1 text-ink-muted">
            {area ? "The rest of the app still works. Try again, or reload if it keeps happening." : "Try again, or reload the app if it keeps happening."}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={this.reset} className="btn-primary">Try again</button>
          <button type="button" onClick={this.reload} className="btn-secondary">Reload app</button>
          {onClose && <button type="button" onClick={onClose} className="btn-ghost">Close</button>}
        </div>
        <details>
          <summary className="cursor-pointer text-xs text-ink-muted">Technical details</summary>
          <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-abyss p-3 text-xs text-ink-muted">{details}</pre>
        </details>
      </div>
    );
    if (onClose) return <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-abyss/70 p-4">{body}</div>;
    return <div className={`flex w-full items-start justify-center overflow-y-auto p-4 sm:p-6 ${area ? "" : "h-[100dvh] bg-abyss"}`}>{body}</div>;
  }
}
