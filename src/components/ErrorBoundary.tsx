// Catches a crash in one screen so the app shows what went wrong (and logs it under
// Account › Data health) instead of a black screen.
import { Component, type ReactNode } from "react";
import { api } from "../api";

export class ErrorBoundary extends Component<{ where: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { api.reportError(`${error.message}`, this.props.where).catch(() => {}); }
  componentDidUpdate(prev: { where: string }) { if (prev.where !== this.props.where && this.state.error) this.setState({ error: null }); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash" role="alert">
        <h2>Something went wrong on this screen</h2>
        <p className="muted">The rest of the app still works. The error was saved under Account › Data health.</p>
        <pre>{this.state.error.message}</pre>
        <div className="crash-actions">
          <button type="button" className="primary" onClick={() => this.setState({ error: null })}>Try again</button>
          <button type="button" className="ghost" onClick={() => location.reload()}>Reload app</button>
        </div>
      </div>
    );
  }
}
