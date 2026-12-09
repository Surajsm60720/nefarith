import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import {
  BREAKDOWNS,
  EVENT_FILTERS,
  RANGE_PRESETS,
  RANGE_STORAGE_KEY,
  bucketHasActivity,
  bucketLabel,
  bucketTitle,
  cacheLifetimeLabel,
  customDays,
  dayKeyOf,
  engineName,
  eventAudioMs,
  eventTokens,
  formatAudio,
  formatCount,
  formatDay,
  formatDuration,
  formatShare,
  formatUsd,
  mergeNewEvents,
  modelName,
  modelShortName,
  purposeLabel,
  rangeFor,
  rangeIsLive,
  rateCardLabel,
  readRangeChoice,
  reportIsEmpty,
  tokensIn,
  usageQuery,
  viewerTimeZone,
  type BreakdownKey,
  type Bucket,
  type CostParts,
  type EventFilter,
  type RangeChoice,
  type RangePreset,
  type TokenParts,
  type UsageEvent,
  type UsageReport,
} from "./logs.ts";

type Props = {
  refreshKey?: number;
  /** The drawer is open; nothing is fetched on a timer while it's shut. */
  open?: boolean;
  /** Her full name for an agent id, e.g. "nef" → "Nefarith". */
  nameFor: (agentId: string) => string;
};

/** New events are looked for this often while the Logs are on screen and the range reaches now. */
const EVENTS_POLL_MS = 5_000;
/** The report (totals, chart, breakdowns) is worked out again this often, or soon after a new event. */
const REPORT_REFRESH_MS = 60_000;
const REPORT_AFTER_EVENT_MS = 10_000;
const PAGE = 50;
const BREAKDOWN_ROWS = 12;

class HubError extends Error {
  constructor(readonly status: number) {
    super(`status ${status}`);
  }
}

async function loadJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { cache: "no-store", signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new HubError(0);
  }
  if (!res.ok) throw new HubError(res.status);
  return res.json() as Promise<T>;
}

function problemText(err: unknown): string {
  if (err instanceof HubError && err.status) return `The logs didn't load (${err.status}). Try Refresh.`;
  return "Can't reach Nefarith to load the logs. Check it's running, then Refresh.";
}

function storedChoice(): RangeChoice {
  try {
    return readRangeChoice(window.localStorage.getItem(RANGE_STORAGE_KEY));
  } catch {
    return { preset: "24h" };
  }
}

function storeChoice(choice: RangeChoice) {
  try {
    window.localStorage.setItem(RANGE_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // Private window or storage off: the choice lasts until the page reloads.
  }
}

const aborted = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const timeOnly = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dayAndTime = new Intl.DateTimeFormat([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const whenFormat = new Intl.DateTimeFormat([], { dateStyle: "medium", timeStyle: "medium" });
const clock = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });

function rangeWords(choice: RangeChoice, timeZone: string): string {
  if (choice.preset === "custom") {
    const { start, end } = customDays(choice, Date.now(), timeZone);
    return start === end ? formatDay(start) : `${formatDay(start)} to ${formatDay(end)}`;
  }
  return choice.preset === "24h" ? "The last 24 hours" : `Today and the ${choice.preset === "7d" ? 6 : choice.preset === "30d" ? 29 : 89} days before`;
}

export function LogsPanel({ refreshKey = 0, open = true, nameFor }: Props) {
  const timeZone = useMemo(viewerTimeZone, []);
  const [choice, setChoice] = useState<RangeChoice>(storedChoice);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [reportError, setReportError] = useState("");
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [filter, setFilter] = useState<EventFilter>("all");

  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const reportCall = useRef<AbortController | null>(null);
  const eventsCall = useRef<AbortController | null>(null);
  const reportAt = useRef(0);
  /** An event came in after the report was worked out. */
  const reportStale = useRef(false);

  const currentRange = useCallback(() => rangeFor(choiceRef.current, Date.now(), timeZone), [timeZone]);

  const loadReport = useCallback(async () => {
    reportCall.current?.abort();
    const call = new AbortController();
    reportCall.current = call;
    reportAt.current = Date.now();
    reportStale.current = false;
    try {
      const fresh = await loadJson<UsageReport>(`/api/usage/report?${usageQuery(currentRange(), timeZone)}`, call.signal);
      if (call.signal.aborted) return;
      setReport(fresh);
      setReportError("");
      setUpdatedAt(Date.now());
    } catch (err) {
      if (!aborted(err)) setReportError(problemText(err));
    } finally {
      if (reportCall.current === call) setLoading(false);
    }
  }, [currentRange, timeZone]);

  const kindFor = (value: EventFilter) => (value === "all" ? null : value);

  /** The first page for the range and filter, replacing the list. */
  const loadEvents = useCallback(async () => {
    eventsCall.current?.abort();
    const call = new AbortController();
    eventsCall.current = call;
    try {
      const page = await loadJson<{ events: UsageEvent[]; next: string | null }>(
        `/api/usage/events?${usageQuery(currentRange(), timeZone, { kind: kindFor(filterRef.current), limit: PAGE })}`,
        call.signal,
      );
      if (call.signal.aborted) return;
      setEvents(page.events);
      setNext(page.next);
      setEventsError("");
    } catch (err) {
      if (!aborted(err)) setEventsError(problemText(err));
    } finally {
      if (eventsCall.current === call) {
        eventsCall.current = null;
        setEventsLoading(false);
      }
    }
  }, [currentRange, timeZone]);

  /** New events since the last look go on top; a new one brings the report up to date soon after. */
  const pollEvents = useCallback(async () => {
    // A first page or another look is on its way already.
    if (eventsCall.current) return;
    const call = new AbortController();
    eventsCall.current = call;
    try {
      const page = await loadJson<{ events: UsageEvent[]; next: string | null }>(
        `/api/usage/events?${usageQuery(currentRange(), timeZone, { kind: kindFor(filterRef.current), limit: PAGE })}`,
        call.signal,
      );
      if (call.signal.aborted) return;
      const { events: merged, added } = mergeNewEvents(eventsRef.current, page.events);
      if (added) {
        eventsRef.current = merged;
        setEvents(merged);
      }
      setEventsError("");
      if (added) reportStale.current = true;
      const due = Date.now() - reportAt.current;
      if ((reportStale.current && due >= REPORT_AFTER_EVENT_MS) || due >= REPORT_REFRESH_MS) void loadReport();
    } catch (err) {
      if (!aborted(err)) setEventsError(problemText(err));
    } finally {
      if (eventsCall.current === call) eventsCall.current = null;
    }
  }, [currentRange, loadReport, timeZone]);

  const loadMore = async () => {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await loadJson<{ events: UsageEvent[]; next: string | null }>(
        `/api/usage/events?${usageQuery(currentRange(), timeZone, { kind: kindFor(filter), limit: PAGE, before: next })}`,
      );
      setEvents((current) => {
        const known = new Set(current.map((event) => event.id));
        return [...current, ...page.events.filter((event) => !known.has(event.id))];
      });
      setNext(page.next);
    } catch (err) {
      setEventsError(problemText(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const refresh = useCallback(() => {
    void loadReport();
    void loadEvents();
  }, [loadEvents, loadReport]);

  // A new range (or the tab opened again): everything over.
  useEffect(() => {
    setLoading(true);
    refresh();
  }, [choice, refreshKey, refresh]);

  // A new filter: only the list.
  const firstFilter = useRef(true);
  useEffect(() => {
    if (firstFilter.current) {
      firstFilter.current = false;
      return;
    }
    setEventsLoading(true);
    setEvents([]);
    setNext(null);
    void loadEvents();
  }, [filter, loadEvents]);

  // Live updates while the Logs can be seen and the range reaches now; the page hidden or the drawer
  // shut stops them, and coming back catches up at once.
  const live = report ? rangeIsLive(report.range, Date.now()) || choice.preset !== "custom" : choice.preset !== "custom";
  useEffect(() => {
    if (!open || !live) return;
    let timer = 0;
    const tick = () => {
      if (pageVisible()) void pollEvents();
    };
    const start = () => {
      window.clearInterval(timer);
      timer = window.setInterval(tick, EVENTS_POLL_MS);
    };
    const onVisibility = () => {
      if (!pageVisible()) {
        window.clearInterval(timer);
        return;
      }
      if (Date.now() - reportAt.current >= REPORT_REFRESH_MS) void loadReport();
      tick();
      start();
    };
    if (pageVisible()) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [open, live, pollEvents, loadReport]);

  // Opening the drawer again after a while: bring the report up to date.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && Date.now() - reportAt.current >= REPORT_REFRESH_MS) refresh();
    wasOpen.current = open;
  }, [open, refresh]);

  useEffect(
    () => () => {
      reportCall.current?.abort();
      eventsCall.current?.abort();
    },
    [],
  );

  const choose = (next: RangeChoice) => {
    storeChoice(next);
    setChoice(next);
  };

  const pickPreset = (preset: RangePreset) => {
    if (preset === "custom") {
      const days = customDays(choice.preset === "custom" ? choice : { preset: "custom" }, Date.now(), timeZone);
      choose({ preset: "custom", ...days });
    } else {
      choose({ preset });
    }
  };

  const exportHref = `/api/usage/export.csv?${usageQuery(rangeFor(choice, Date.now(), timeZone), timeZone)}`;
  const onExport = (event: MouseEvent<HTMLAnchorElement>) => {
    // The range up to this moment, not the last render's.
    event.currentTarget.href = `/api/usage/export.csv?${usageQuery(currentRange(), timeZone)}`;
  };

  const today = dayKeyOf(Date.now(), timeZone);
  const custom = choice.preset === "custom" ? customDays(choice, Date.now(), timeZone) : null;
  const empty = report ? reportIsEmpty(report) : false;
  const multiDay = choice.preset !== "24h" && !(custom && custom.start === custom.end);

  return (
    <section className="logs-panel" aria-label="Usage logs" aria-busy={loading || undefined}>
      <div className="logs-head">
        <div>
          <p className="logs-title">Logs</p>
          <p className="logs-sub">
            {rangeWords(choice, timeZone)}
            {updatedAt ? `. Updated ${clock.format(updatedAt)}` : ""}
          </p>
        </div>
        <button type="button" className="btn" onClick={refresh} aria-busy={loading || undefined}>
          Refresh
        </button>
      </div>

      {/* 1. Range */}
      <div className="logs-seg" role="radiogroup" aria-label="Range">
        {RANGE_PRESETS.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={choice.preset === option.value}
            className={`logs-seg-item${choice.preset === option.value ? " active" : ""}`}
            onClick={() => pickPreset(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {custom ? (
        <div className="logs-custom">
          <label>
            <span>From</span>
            <input
              type="date"
              value={custom.start}
              max={custom.end < today ? custom.end : today}
              onChange={(event) => event.target.value && choose({ preset: "custom", start: event.target.value, end: custom.end })}
            />
          </label>
          <label>
            <span>To</span>
            <input
              type="date"
              value={custom.end}
              min={custom.start}
              max={today}
              onChange={(event) => event.target.value && choose({ preset: "custom", start: custom.start, end: event.target.value })}
            />
          </label>
        </div>
      ) : null}

      {reportError ? (
        <p className="logs-error" role="alert">
          {reportError}
        </p>
      ) : null}

      {!report ? (
        loading ? <p className="logs-empty">Loading…</p> : null
      ) : (
        <>
          {/* 2. Summary */}
          <Summary report={report} />

          {empty ? (
            <p className="logs-nothing">Nothing logged in this range.</p>
          ) : (
            <>
              {/* 3. Where the cost goes */}
              <CostParts report={report} />
              {/* 4. Chart */}
              <CostChart report={report} />
              {/* 5. Breakdown */}
              <Breakdown report={report} nameFor={nameFor} />
              {/* 6. Voice and hearing */}
              <VoiceAndHearing report={report} />
              {/* 7. More numbers */}
              <MoreNumbers report={report} />
            </>
          )}
        </>
      )}

      {/* 8. Every event */}
      <div className="logs-section">
        <h3 className="logs-heading">Every event</h3>
        <div className="logs-seg fit" role="radiogroup" aria-label="Show events">
          {EVENT_FILTERS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              className={`logs-seg-item${filter === option.value ? " active" : ""}`}
              aria-checked={filter === option.value}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {eventsError ? <p className="logs-error">{eventsError}</p> : null}
        {eventsLoading && !events.length ? (
          <p className="logs-empty">Loading…</p>
        ) : events.length === 0 ? (
          <p className="logs-empty">{filter === "all" ? "No events in this range." : "None of these in this range."}</p>
        ) : (
          <ul className="logs-events">
            {events.map((event) => (
              <EventRow key={event.id} event={event} report={report} nameFor={nameFor} withDay={multiDay} />
            ))}
          </ul>
        )}
        {next ? (
          <button type="button" className="btn logs-more" onClick={() => void loadMore()} aria-busy={loadingMore || undefined} disabled={loadingMore}>
            Load more
          </button>
        ) : null}
      </div>

      {/* 9. Export */}
      <a className="btn logs-export" href={exportHref} download onClick={onExport}>
        Export CSV
      </a>

      {/* 10. Footnote */}
      <p className="logs-note">
        Costs are worked out from token counts at Anthropic's list prices of {report ? formatDay(report.prices.asOf) : "the price table"}. Compare a day
        with the Anthropic Console under Breakdown › Day.
      </p>
    </section>
  );
}

/* ---------- 2. Summary ---------- */

function Summary({ report }: { report: UsageReport }) {
  const t = report.totals;
  return (
    <dl className="logs-summary">
      <div className="logs-figure lead">
        <dt>Cost</dt>
        <dd>
          <span className="logs-figure-value">{formatUsd(t.cost.total)}</span>
          <span className="logs-figure-note">Claude, at prices of {formatDay(report.prices.asOf)}</span>
        </dd>
      </div>
      <div className="logs-figure">
        <dt>Replies</dt>
        <dd>
          <span className="logs-figure-value">{formatCount(t.replies)}</span>
          {t.calls > t.replies ? <span className="logs-figure-note">{formatCount(t.calls)} calls</span> : null}
        </dd>
      </div>
      <div className="logs-figure">
        <dt>Tokens</dt>
        <dd>
          <span className="logs-figure-value">
            {formatCount(tokensIn(t.tokens))} <span className="logs-figure-unit">in</span>
          </span>
          <span className="logs-figure-note">{formatCount(t.tokens.output)} out</span>
        </dd>
      </div>
      <div className="logs-figure">
        <dt>First word</dt>
        <dd>
          <span className="logs-figure-value">{formatDuration(t.ttftMs.p50)}</span>
          <span className="logs-figure-note">median</span>
        </dd>
      </div>
    </dl>
  );
}

/* ---------- 3. Where the cost goes ---------- */

type Part = { key: string; name: string; tokens: number; usd: number; note?: string };

function costParts(tokens: TokenParts, cost: CostParts): Part[] {
  const written = tokens.cacheWrite5m + tokens.cacheWrite1h;
  const both = tokens.cacheWrite5m > 0 && tokens.cacheWrite1h > 0;
  if (both && cost.cacheWrite5m != null && cost.cacheWrite1h != null) {
    return [
      { key: "input", name: "New input", tokens: tokens.input, usd: cost.input },
      { key: "cacheRead", name: "Cache read", tokens: tokens.cacheRead, usd: cost.cacheRead },
      { key: "cacheWrite5m", name: "Cache write (5 min)", tokens: tokens.cacheWrite5m, usd: cost.cacheWrite5m },
      { key: "cacheWrite1h", name: "Cache write (1 h)", tokens: tokens.cacheWrite1h, usd: cost.cacheWrite1h },
      { key: "output", name: "Output", tokens: tokens.output, usd: cost.output },
    ];
  }
  return [
    { key: "input", name: "New input", tokens: tokens.input, usd: cost.input },
    { key: "cacheRead", name: "Cache read", tokens: tokens.cacheRead, usd: cost.cacheRead },
    {
      key: "cacheWrite",
      name: both ? "Cache write" : tokens.cacheWrite1h ? "Cache write (1 h)" : tokens.cacheWrite5m ? "Cache write (5 min)" : "Cache write",
      tokens: written,
      usd: cost.cacheWrite,
      note: both ? `5 min ${formatCount(tokens.cacheWrite5m)}, 1 h ${formatCount(tokens.cacheWrite1h)}` : undefined,
    },
    { key: "output", name: "Output", tokens: tokens.output, usd: cost.output },
  ];
}

function CostParts({ report }: { report: UsageReport }) {
  const t = report.totals;
  const parts = costParts(t.tokens, t.cost);
  return (
    <div className="logs-section">
      <h3 className="logs-heading">Where the cost goes</h3>
      <ul className="logs-parts">
        {parts.map((part) => {
          const share = t.cost.total ? part.usd / t.cost.total : 0;
          return (
            <li key={part.key} className="logs-part">
              <span className="logs-part-name">
                {part.name}
                {part.note ? <span className="logs-part-note">{part.note}</span> : null}
              </span>
              <span className="logs-num">{formatCount(part.tokens)}</span>
              <span className="logs-num logs-part-usd">{formatUsd(part.usd)}</span>
              <span className="logs-num logs-part-share">{formatShare(part.usd, t.cost.total)}</span>
              <span className="logs-part-bar" aria-hidden="true">
                <span style={{ width: `${Math.max(share > 0 ? 1 : 0, share * 100)}%` }} />
              </span>
            </li>
          );
        })}
      </ul>
      <p className="logs-aside">
        Characters: {formatCount(t.charsIn)} in, {formatCount(t.charsOut)} out
      </p>
    </div>
  );
}

/* ---------- 4. Chart ---------- */

function CostChart({ report }: { report: UsageReport }) {
  const series = report.series;
  const [picked, setPicked] = useState<number | null>(null);
  const max = series.reduce((top, bucket) => Math.max(top, bucket.cost.total), 0);
  const peak = series.findIndex((bucket) => bucket.cost.total === max && max > 0);
  const shown = picked != null && series[picked] ? series[picked] : null;
  const perHour = report.granularity === "hour";
  const ticks = series.length ? [0, Math.floor((series.length - 1) / 2), series.length - 1] : [];

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = series.length - 1;
    const at = picked ?? (peak >= 0 ? peak : last);
    const to =
      event.key === "ArrowLeft" ? Math.max(0, at - 1) : event.key === "ArrowRight" ? Math.min(last, at + 1) : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (to == null) return;
    event.preventDefault();
    setPicked(to);
  };

  const readout = (bucket: Bucket) => (
    <>
      <strong>{bucketTitle(bucket.key)}</strong>
      <span>{formatUsd(bucket.cost.total)}</span>
      <span>
        {formatCount(bucket.replies)} {bucket.replies === 1 ? "reply" : "replies"}
      </span>
    </>
  );

  return (
    <div className="logs-section">
      <h3 className="logs-heading">Cost per {perHour ? "hour" : "day"}</h3>
      <p className="logs-readout" aria-live="polite">
        {shown ? readout(shown) : peak >= 0 ? <>Highest: {readout(series[peak]!)}</> : "No cost in this range."}
      </p>
      <div className="logs-chart">
        <span className="logs-chart-max logs-num" aria-hidden="true">
          {max > 0 ? formatUsd(max) : ""}
        </span>
        <div
          className="logs-bars"
          role="img"
          tabIndex={0}
          aria-label={`Cost per ${perHour ? "hour" : "day"}, ${series.length} bars. Use the arrow keys to read each.`}
          onKeyDown={onKey}
          onMouseLeave={() => setPicked(null)}
          onBlur={() => setPicked(null)}
          style={{ ["--gap" as string]: series.length > 60 ? "1px" : "2px" }}
        >
          {series.map((bucket, index) => {
            const height = max > 0 ? (bucket.cost.total / max) * 100 : 0;
            return (
              <span
                key={bucket.key}
                className={`logs-bar${index === picked ? " picked" : ""}`}
                onMouseEnter={() => setPicked(index)}
                onClick={() => setPicked(index)}
              >
                <span style={{ height: bucket.cost.total > 0 ? `max(2px, ${height}%)` : "0" }} />
              </span>
            );
          })}
        </div>
        <div className="logs-axis" aria-hidden="true">
          {ticks.map((index, i) => (
            <span key={`${index}-${i}`}>{series[index] ? bucketLabel(series[index]!.key) : ""}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------- 5. Breakdown ---------- */

function bucketName(key: BreakdownKey, bucket: Bucket, report: UsageReport, nameFor: (id: string) => string): string {
  if (key === "byCompanion") return nameFor(bucket.key);
  if (key === "byModel") return modelName(bucket.key, report.prices.models);
  if (key === "byPurpose") return purposeLabel(bucket.key);
  if (key === "byDay") return formatDay(bucket.key);
  if (key === "byMonth") return bucketLabel(bucket.key);
  return bucket.label;
}

function Breakdown({ report, nameFor }: { report: UsageReport; nameFor: (id: string) => string }) {
  const [key, setKey] = useState<BreakdownKey>("byDay");
  const [opened, setOpened] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const list = report[key].filter(bucketHasActivity);
    return key === "byDay" || key === "byMonth" ? [...list].reverse() : list;
  }, [report, key]);
  const shown = all ? rows : rows.slice(0, BREAKDOWN_ROWS);
  const noun = key === "byDay" ? "days" : key === "byMonth" ? "months" : key === "byChat" ? "chats" : "rows";

  return (
    <div className="logs-section">
      <h3 className="logs-heading">Breakdown</h3>
      <div className="logs-seg fit" role="radiogroup" aria-label="Break down by">
        {BREAKDOWNS.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={key === option.value}
            className={`logs-seg-item${key === option.value ? " active" : ""}`}
            onClick={() => {
              setKey(option.value);
              setOpened(null);
              setAll(false);
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p className="logs-empty">No Claude calls or voice clips in this range.</p>
      ) : (
        <ul className="logs-rows">
          {shown.map((bucket) => {
            const isOpen = opened === bucket.key;
            return (
              <li key={bucket.key} className={`logs-row${isOpen ? " open" : ""}`}>
                <button type="button" className="logs-row-head" aria-expanded={isOpen} onClick={() => setOpened(isOpen ? null : bucket.key)}>
                  <span className="logs-row-name">{bucketName(key, bucket, report, nameFor)}</span>
                  <span className="logs-num logs-row-cost">{formatUsd(bucket.cost.total)}</span>
                  <span className="logs-row-meta">
                    <span>
                      {formatCount(bucket.calls)} {bucket.calls === 1 ? "call" : "calls"}
                    </span>
                    <span>{formatCount(tokensIn(bucket.tokens))} in</span>
                    <span>{formatCount(bucket.tokens.output)} out</span>
                  </span>
                </button>
                {isOpen ? <PartsTable tokens={bucket.tokens} cost={bucket.cost} extra={bucketExtra(bucket)} /> : null}
              </li>
            );
          })}
        </ul>
      )}
      {key === "byChat" && report.chats > report.byChat.length ? (
        <p className="logs-aside">
          The {report.byChat.length} chats that cost most, of {report.chats}.
        </p>
      ) : null}
      {rows.length > BREAKDOWN_ROWS ? (
        <button type="button" className="btn btn-quiet logs-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length} ${noun}`}
        </button>
      ) : null}
    </div>
  );
}

function bucketExtra(bucket: Bucket): [string, string][] {
  const rows: [string, string][] = [
    ["Replies", formatCount(bucket.replies)],
    ["Characters", `${formatCount(bucket.charsIn)} in, ${formatCount(bucket.charsOut)} out`],
  ];
  if (bucket.voiceClips) rows.push(["Voice", `${formatCount(bucket.voiceClips)} clips, ${formatCount(bucket.voiceChars)} characters`]);
  return rows;
}

/** Tokens and dollars part by part, as the Anthropic Console lists them. */
function PartsTable({ tokens, cost, extra = [] }: { tokens: TokenParts; cost: CostParts | null; extra?: [string, string][] }) {
  const rows: { name: string; tokens: number; usd: number | null }[] = [
    { name: "New input", tokens: tokens.input, usd: cost?.input ?? null },
    { name: "Cache read", tokens: tokens.cacheRead, usd: cost?.cacheRead ?? null },
  ];
  if (tokens.cacheWrite5m && tokens.cacheWrite1h) {
    rows.push({ name: "Cache write (5 min)", tokens: tokens.cacheWrite5m, usd: cost?.cacheWrite5m ?? null });
    rows.push({ name: "Cache write (1 h)", tokens: tokens.cacheWrite1h, usd: cost?.cacheWrite1h ?? null });
    if (cost?.cacheWrite5m == null) rows.push({ name: "Cache write, both", tokens: tokens.cacheWrite5m + tokens.cacheWrite1h, usd: cost?.cacheWrite ?? null });
  } else {
    rows.push({
      name: tokens.cacheWrite1h ? "Cache write (1 h)" : tokens.cacheWrite5m ? "Cache write (5 min)" : "Cache write",
      tokens: tokens.cacheWrite5m + tokens.cacheWrite1h,
      usd: cost?.cacheWrite ?? null,
    });
  }
  rows.push({ name: "Output", tokens: tokens.output, usd: cost?.output ?? null });
  return (
    <div className="logs-detail">
      <table className="logs-table">
        <thead>
          <tr>
            <th scope="col">Part</th>
            <th scope="col">Tokens</th>
            <th scope="col">Cost</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <th scope="row">{row.name}</th>
              <td>{formatCount(row.tokens)}</td>
              <td>{row.usd == null ? "" : formatUsd(row.usd)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>{formatCount(tokensIn(tokens) + tokens.output)}</td>
            <td>{cost ? formatUsd(cost.total) : "No price"}</td>
          </tr>
        </tfoot>
      </table>
      {extra.length ? <Facts rows={extra} /> : null}
    </div>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="logs-facts">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------- 6. Voice and hearing ---------- */

function VoiceAndHearing({ report }: { report: UsageReport }) {
  const { voice, hearing } = report.totals;
  const engines = Object.entries(voice.byEngine).sort((a, b) => b[1].clips - a[1].clips);
  // Older clips weren't timed; say so rather than show zero minutes.
  const audio = (ms: number, clips: number) => (ms || !clips ? formatAudio(ms) : "Not logged");
  return (
    <div className="logs-section">
      <h3 className="logs-heading">Voice and hearing</h3>
      <div className="logs-pair">
        <div>
          <p className="logs-subheading">Her voice</p>
          <Facts
            rows={[
              ["Clips made", formatCount(voice.clips)],
              ["Characters", formatCount(voice.chars)],
              ["Audio", audio(voice.audioMs, voice.clips)],
              ["Time to make", formatDuration(voice.renderMs)],
              ["Played from the cache", formatCount(voice.plays)],
            ]}
          />
          {engines.length ? (
            <ul className="logs-engines" aria-label="By speech engine">
              {engines.map(([engine, row]) => (
                <li key={engine}>
                  <span className="logs-row-name">{engineName(engine)}</span>
                  <span className="logs-row-meta">
                    <span>{formatCount(row.clips)} clips</span>
                    <span>{formatCount(row.chars)} characters</span>
                    <span>{formatDuration(row.renderMs)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div>
          <p className="logs-subheading">Hearing you</p>
          <Facts
            rows={[
              ["Clips heard", hearing.failed ? `${formatCount(hearing.clips)} (${formatCount(hearing.failed)} failed)` : formatCount(hearing.clips)],
              ["Heard", audio(hearing.audioMs, hearing.clips)],
              ["Characters", formatCount(hearing.chars)],
              ["Time to transcribe", formatDuration(hearing.renderMs)],
            ]}
          />
        </div>
      </div>
      <p className="logs-aside">Both run on your Mac, so there's no bill.</p>
    </div>
  );
}

/* ---------- 7. More numbers ---------- */

function MoreNumbers({ report }: { report: UsageReport }) {
  const t = report.totals;
  const above = report.prices.models.find((model) => model.long)?.long?.above ?? 100_000;
  const spread = (s: UsageReport["totals"]["ttftMs"]) =>
    s.avg == null ? "–" : `${formatDuration(s.avg)} average, ${formatDuration(s.p50)} median, ${formatDuration(s.p90)} 90th percentile`;
  return (
    <details className="logs-section logs-more-numbers">
      <summary className="logs-heading">More numbers</summary>
      <Facts
        rows={[
          [`Requests up to ${formatCount(above)} tokens`, formatCount(t.requestsByTier.standard)],
          [`Requests over ${formatCount(above)} tokens`, formatCount(t.requestsByTier.long)],
          ["Batch requests", formatCount(t.batchRequests)],
          ["Tool calls", formatCount(t.toolCalls)],
          ["Connector calls", formatCount(t.connectorCalls)],
          ["Pictures sent", `${formatCount(t.pictures.camera)} camera, ${formatCount(t.pictures.screen)} screen`],
          ["Handoffs", formatCount(t.handoffs)],
          ["Errors", formatCount(t.errors)],
          ["Time to first word", spread(t.ttftMs)],
          ["Total time", spread(t.totalMs)],
          ["Calls with no price", formatCount(t.unpriced)],
        ]}
      />
    </details>
  );
}

/* ---------- 8. Every event ---------- */

const KIND_WORDS: Record<string, string> = { llm: "Reply", tts: "Voice", stt: "Hearing", handoff: "Handoff", error: "Error", info: "Note" };

function speechEngineOf(event: UsageEvent): string {
  const model = event.model ?? "";
  if (model.startsWith("qwen")) return "Qwen3 TTS";
  if (model === "kokoro" || /^[a-z]{2}_[a-z]+$/.test(model)) return "Kokoro";
  return model || event.provider || "Voice";
}

/** Who passed the conversation to whom, from a handoff's meta. */
function handoffOf(meta: string | null): { from: string; to: string } | null {
  if (!meta) return null;
  try {
    const parsed = JSON.parse(meta) as { from?: unknown; to?: unknown };
    return typeof parsed.from === "string" && typeof parsed.to === "string" ? { from: parsed.from, to: parsed.to } : null;
  } catch {
    return null;
  }
}

function EventRow({ event, report, nameFor, withDay }: { event: UsageEvent; report: UsageReport | null; nameFor: (id: string) => string; withDay: boolean }) {
  const [open, setOpen] = useState(false);
  const models = report?.prices.models ?? [];
  const when = new Date(event.created_at);
  const time = Number.isNaN(when.getTime()) ? event.created_at : (withDay ? dayAndTime : timeOnly).format(when);
  const who = event.agent_id ? nameFor(event.agent_id) : null;
  const bad = !event.ok;

  let title: string;
  let meta: string[];
  let value: string | null = null;
  if (event.kind === "llm" || (event.kind === "error" && event.cost)) {
    const what = event.purpose === "gloss" ? "English gloss" : event.purpose === "reminder" ? "Reminder line" : event.kind === "error" ? "Failed reply" : null;
    title = [who ?? "Reply", what].filter(Boolean).join(", ");
    meta = [modelShortName(event.model, models), time];
    value = event.cost ? formatUsd(event.cost.total) : "No price";
  } else if (event.kind === "tts") {
    title = who ? `${who}'s voice` : "Voice";
    const audio = eventAudioMs(event);
    meta = [speechEngineOf(event), `${formatCount(event.chars ?? 0)} characters`, ...(audio ? [formatAudio(audio)] : []), time];
    value = event.latency_ms != null ? formatDuration(event.latency_ms) : null;
  } else if (event.kind === "stt") {
    title = bad ? "Didn't catch it" : "Heard you";
    const audio = eventAudioMs(event);
    meta = [...(audio ? [`${formatAudio(audio)} heard`] : []), `${formatCount(event.chars ?? 0)} characters`, time];
    value = event.latency_ms != null ? formatDuration(event.latency_ms) : null;
  } else if (event.kind === "handoff") {
    const hand = handoffOf(event.meta);
    title = hand ? `${nameFor(hand.from)} to ${nameFor(hand.to)}` : "Handoff";
    meta = ["Handoff", time];
  } else {
    title = KIND_WORDS[event.kind] ?? event.kind;
    if (who && event.kind !== "handoff") title = `${title}, ${who}`;
    meta = [time];
  }
  const line =
    event.kind === "handoff"
      ? (event.detail?.split(": ").slice(1).join(": ") || null)
      : event.kind === "error" || event.kind === "info"
        ? event.detail
        : null;

  return (
    <li className={`logs-event${bad ? " bad" : ""}${open ? " open" : ""}`} data-kind={event.kind}>
      <button type="button" className="logs-row-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="logs-row-name">{title}</span>
        {value ? <span className="logs-num logs-row-cost">{value}</span> : null}
        <span className="logs-row-meta">
          {meta.map((bit, index) => (
            <span key={index}>{bit}</span>
          ))}
        </span>
        {line ? <span className="logs-event-line">{line}</span> : null}
      </button>
      {open ? <EventDetail event={event} report={report} /> : null}
    </li>
  );
}

function EventDetail({ event, report }: { event: UsageEvent; report: UsageReport | null }) {
  const models = report?.prices.models ?? [];
  const tokens = eventTokens(event);
  const facts: [string, ReactNode][] = [];
  const add = (name: string, value: ReactNode | null | undefined) => {
    if (value != null && value !== "") facts.push([name, value]);
  };
  if (event.kind === "llm" || event.kind === "error") {
    add("Model", event.model ? modelName(event.model, models) : null);
    add("Rate card", rateCardLabel(event.priceTier, models.find((model) => model.id === event.model)?.long?.above));
    add("Cache lifetime", cacheLifetimeLabel(event.cacheTtl));
    if (event.chars_in != null || event.chars != null)
      add("Characters", event.chars_in != null ? `${formatCount(event.chars_in)} in, ${formatCount(event.chars ?? 0)} out` : `${formatCount(event.chars ?? 0)} out`);
    add("First word", event.ttft_ms != null ? formatDuration(event.ttft_ms) : null);
    add("Total time", event.latency_ms != null ? formatDuration(event.latency_ms) : null);
    add("Requests", event.requests != null ? formatCount(event.requests) : null);
    add("Tool calls", event.toolCalls != null ? formatCount(event.toolCalls) : null);
    add("Connector calls", event.connectorCalls != null ? formatCount(event.connectorCalls) : null);
    add("Picture", event.picture === "camera" ? "From the camera" : event.picture === "screen" ? "Of the screen" : null);
    add("Thinking", event.thinking);
    add("Why", event.analysis);
    add("Tools", event.tools);
  } else if (event.kind === "tts") {
    add("Engine", speechEngineOf(event));
    add("Characters", formatCount(event.chars ?? 0));
    const audio = eventAudioMs(event);
    add("Audio", audio ? formatAudio(audio) : null);
    add("Time to make", event.latency_ms != null ? formatDuration(event.latency_ms) : null);
  } else if (event.kind === "stt") {
    const audio = eventAudioMs(event);
    add("Heard", audio ? formatAudio(audio) : null);
    add("Characters", formatCount(event.chars ?? 0));
    add("Time to transcribe", event.latency_ms != null ? formatDuration(event.latency_ms) : null);
  }
  add("Detail", event.detail);
  add("When", whenFormat.format(new Date(event.created_at)));

  return (
    <div className="logs-detail">
      {tokens ? <PartsTable tokens={tokens} cost={event.cost} /> : null}
      <Facts rows={facts} />
    </div>
  );
}
