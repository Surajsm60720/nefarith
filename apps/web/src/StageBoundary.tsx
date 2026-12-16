import { Component, type ReactNode } from "react";
import { pageIsStale } from "./lazyPanel.tsx";

type Props = {
  children: ReactNode;
  /** A new key (another companion, another view) clears a caught error. */
  resetKey?: string | null;
  /**
   * What to show instead; `retry` re-renders the children. Defaults to a short
   * note with Retry (a reload when a newer build replaced the page's chunks).
   */
  fallback?: (error: Error, retry: () => void) => ReactNode;
  /** Before Retry renders the children again: a fresh import of the model's chunk. */
  onRetry?: () => void;
};

type State = { error: Error | null; key: string | null | undefined; checking?: boolean };

/**
 * Keeps a failing stage (a model chunk that 404s after a deploy, a renderer
 * that throws) from taking the whole app down: the rest of the page keeps
 * working and the stage shows a note instead.
 */
export class StageBoundary extends Component<Props, State> {
  state: State = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(error: unknown) {
    console.warn("[stage]", error);
  }

  private retry = () => this.setState({ error: null });

  /** A newer build replaced this page's chunks: only a reload brings her back. Otherwise load again. */
  private retryLoad = async () => {
    this.setState({ checking: true });
    if (await pageIsStale()) {
      window.location.reload();
      return;
    }
    this.props.onRetry?.();
    this.setState({ error: null, checking: false });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.retry);
    return (
      <div className="stage-fallback" role="status">
        <p>Her model couldn't load.</p>
        <button type="button" onClick={() => void this.retryLoad()} disabled={this.state.checking}>
          Retry
        </button>
      </div>
    );
  }
}
