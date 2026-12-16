import { Component, lazy, type ComponentType, type ReactNode } from "react";

/**
 * A panel loaded on demand, whose import can be tried again: React keeps a failed `lazy()` failed
 * for good, so `reload` swaps in a fresh one. `preload` starts the download at once (a part of a
 * screen that's already open, so it doesn't pop in after the rest).
 */
export type LazyPanel<P extends object> = ComponentType<P> & { reload: () => void };

export function lazyPanel<P extends object>(load: () => Promise<ComponentType<P>>, options: { preload?: boolean } = {}): LazyPanel<P> {
  const make = (first?: Promise<ComponentType<P>>) => lazy(async () => ({ default: await (first ?? load()) }));
  const early = options.preload ? load() : undefined;
  // Failing early is reported when the panel renders, not as an unhandled rejection now.
  early?.catch(() => undefined);
  let current = make(early);
  const Panel = ((props: P) => {
    const Current = current;
    return <Current {...props} />;
  }) as LazyPanel<P>;
  Panel.reload = () => {
    current = make();
  };
  return Panel;
}

/** The entry script a page's HTML names (`/assets/main-<hash>.js`): it changes name with each build. */
export function entryScript(html: string): string | null {
  for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
    if (!/type=["']module["']/i.test(tag)) continue;
    const src = /src=["']([^"']+)["']/i.exec(tag)?.[1];
    if (src) return new URL(src, "http://page/").pathname;
  }
  return null;
}

/**
 * Has a new build replaced the one this page runs? Then its chunks are gone (the build empties
 * dist), and only a reload brings the panel back.
 */
export async function pageIsStale(
  fetchPage: () => Promise<string> = () => fetch(location.pathname, { cache: "no-store" }).then((r) => r.text()),
  running: string | null = entryScript(document.documentElement.outerHTML),
): Promise<boolean> {
  try {
    const served = entryScript(await fetchPage());
    return Boolean(served && running && served !== running);
  } catch {
    return false;
  }
}

type Props = {
  children: ReactNode;
  /** What failed to load, for the note ("Logs couldn't load."). */
  what: string;
  /** Before trying again: fresh imports for the panels inside. */
  onRetry: () => void;
};

type State = { failed: boolean; checking: boolean };

/**
 * Keeps a panel whose chunk didn't load (the hub restarting, a rebuild while the page was open)
 * from blanking the whole page: a short line with Retry in its place. Retry reloads the page when a
 * newer build has replaced this one, and otherwise loads the panel again.
 */
export class PanelBoundary extends Component<Props, State> {
  state: State = { failed: false, checking: false };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.warn("[panel]", error);
  }

  private retry = async () => {
    this.setState({ checking: true });
    if (await pageIsStale()) {
      location.reload();
      return;
    }
    this.props.onRetry();
    this.setState({ failed: false, checking: false });
  };

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="stage-fallback panel-fallback" role="status">
        <p>{this.props.what} couldn't load.</p>
        <button type="button" onClick={this.retry} disabled={this.state.checking}>
          Retry
        </button>
      </div>
    );
  }
}

/** While a panel's code loads. */
export function PanelLoading() {
  return <p className="logs-empty">Loading…</p>;
}
