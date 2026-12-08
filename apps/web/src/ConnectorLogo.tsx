import type { ConnectorCategory } from "./connectors.ts";

/**
 * Each service's own logo, served from /connectors/ (sources in public/connectors/SOURCES.md).
 * `tile` marks sit on a neutral tile; `bleed` icons are their own tile. Anything else, and the
 * Mac-only connectors whose icon comes from a Mac app, keeps its category glyph.
 */
type Logo = { kind: "tile"; light: string; dark?: string; inset: number } | { kind: "bleed"; src: string };

export const CONNECTOR_LOGOS: Readonly<Record<string, Logo>> = {
  anilist: { kind: "bleed", src: "anilist.png" },
  lifeos: { kind: "bleed", src: "lifeos.png" },
  myanimelist: { kind: "bleed", src: "myanimelist.svg" },
  github: { kind: "tile", light: "github.svg", dark: "github-dark.svg", inset: 0.2 },
  prometheus: { kind: "tile", light: "prometheus.svg", inset: 0.16 },
  grafana: { kind: "tile", light: "grafana.svg", inset: 0.17 },
  gmail: { kind: "tile", light: "gmail.svg", inset: 0.15 },
  googlecalendar: { kind: "tile", light: "google-calendar.svg", inset: 0.15 },
  "google-calendar": { kind: "tile", light: "google-calendar.svg", inset: 0.15 },
  uptimekuma: { kind: "tile", light: "uptimekuma.svg", inset: 0.12 },
};

/** One glyph per kind of connector, drawn on a 16 px grid like the page's other icons. */
const CATEGORY_GLYPHS: Record<ConnectorCategory, string> = {
  system: "M2.5 3.5h11v7h-11zM6 13h4M8 10.5V13",
  media: "M2.5 3.5h11v8h-11zM6.8 5.8l3 1.7-3 1.7zM5.5 13.5h5",
  coding: "M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3 7 13",
  homelab: "M2.5 3h11v4h-11zM2.5 9h11v4h-11zM5 5h.01M5 11h.01",
  mail: "M2 4h12v8H2zM2.5 4.5 8 9l5.5-4.5",
  calendar: "M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3",
  day: "M6 2v1.2M2.6 3.6l.9.9M1.5 7h1.2M9.4 3.6l-.9.9M4.2 8.6A2.6 2.6 0 1 1 8.7 6M5 13.5h7a2.5 2.5 0 0 0 .3-5A3.3 3.3 0 0 0 6 9.2 2.2 2.2 0 0 0 5 13.5z",
  other: "M6 2.5v3M10 2.5v3M4 5.5h8v3a4 4 0 0 1-8 0zM8 12.5v1.5",
};

const SIZE = 28;
const url = (file: string) => `/connectors/${file}`;

/** A connector's icon: its official logo when there is one, else its category's glyph tile. */
export function ConnectorLogo({ id, category }: { id: string; category: ConnectorCategory }) {
  const logo = Object.hasOwn(CONNECTOR_LOGOS, id) ? CONNECTOR_LOGOS[id] : undefined;
  if (logo?.kind === "bleed") {
    return (
      <span className="connector-icon connector-logo bleed" aria-hidden="true">
        <img src={url(logo.src)} alt="" width={SIZE} height={SIZE} decoding="async" draggable={false} />
      </span>
    );
  }
  if (logo?.kind === "tile") {
    const pad = Math.round(SIZE * logo.inset);
    const inner = SIZE - pad * 2;
    return (
      <span className="connector-icon connector-logo tile" aria-hidden="true" style={{ padding: pad }}>
        <picture>
          {logo.dark ? <source srcSet={url(logo.dark)} media="(prefers-color-scheme: dark)" /> : null}
          <img src={url(logo.light)} alt="" width={inner} height={inner} decoding="async" draggable={false} />
        </picture>
      </span>
    );
  }
  return (
    <span className={`connector-icon cat-${category}`} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="16" height="16" focusable="false">
        <path d={CATEGORY_GLYPHS[category]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
