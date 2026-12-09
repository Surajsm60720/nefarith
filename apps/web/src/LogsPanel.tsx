import { useMemo, useState, type MouseEvent } from "react";
import {
  EVENT_FILTERS,
  MAX_RANGE_DAYS,
  RANGE_PRESETS,
  RANGE_STORAGE_KEY,
  addDays,
  costPartRows,
  customDays,
  dayKeyOf,
  engineName,
  formatAudio,
  formatCount,
  formatDay,
  formatDuration,
  formatShare,
  formatUsd,
  rangeDays,
  rangeFor,
  readRangeChoice,
  reportIsEmpty,
  tokensIn,
  usageQuery,
  viewerTimeZone,
  type EventFilter,
  type RangeChoice,
  type RangePreset,
  type UsageReport,
} from "./logs.ts";
import { Breakdown, Facts } from "./logs/Breakdown.tsx";
import { CostChart } from "./logs/CostChart.tsx";
import { EventList } from "./logs/EventList.tsx";
import { Segmented } from "./logs/Segmented.tsx";
import { useUsageLogs } from "./logs/useUsageLogs.ts";

type Props = {
  refreshKey?: number;
  /** The drawer is open; nothing is fetched while it's shut. */
  open?: boolean;
  /** Her full name for an agent id, e.g. "nef" → "Nefarith". */
  nameFor: (agentId: string) => string;
};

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

const clock = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });

const daysWords = ({ start, end }: { start: string; end: string }) => (start === end ? formatDay(start) : `${formatDay(start)} to ${formatDay(end)}`);

/** The range in words; for a custom range, the days the hub reported on when it had to cut it short. */
function rangeWords(choice: RangeChoice, report: UsageReport | null, timeZone: string): string {
  if (choice.preset === "custom") {
    const picked = customDays(choice, Date.now(), timeZone);
    const wanted = rangeFor(choice, Date.now(), timeZone);
    if (report && Date.parse(report.range.from) > Date.parse(wanted.from) && report.range.to === wanted.to) {
      return `${daysWords(rangeDays(report.range, timeZone))} (${MAX_RANGE_DAYS} days at most)`;
    }
    return daysWords(picked);
  }
  return choice.preset === "24h" ? "The last 24 hours" : `Today and the ${choice.preset === "7d" ? 6 : choice.preset === "30d" ? 29 : 89} days before`;
}

export function LogsPanel({ refreshKey = 0, open = true, nameFor }: Props) {
  const timeZone = useMemo(viewerTimeZone, []);
  const [choice, setChoice] = useState<RangeChoice>(storedChoice);
  const [filter, setFilter] = useState<EventFilter>("all");
  const logs = useUsageLogs({ choice, filter, timeZone, refreshKey, open });
  const { report, loading } = logs;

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
    event.currentTarget.href = `/api/usage/export.csv?${usageQuery(logs.currentRange(), timeZone)}`;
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
            {rangeWords(choice, report, timeZone)}
            {logs.updatedAt ? `. Updated ${clock.format(logs.updatedAt)}` : ""}
          </p>
        </div>
        <button type="button" className="btn" onClick={logs.refresh} aria-busy={loading || undefined}>
          Refresh
        </button>
      </div>

      {/* 1. Range */}
      <Segmented label="Range" options={RANGE_PRESETS} value={choice.preset} onChange={pickPreset} />
      {custom ? (
        <div className="logs-custom">
          <label>
            <span>From</span>
            <input
              type="date"
              value={custom.start}
              // The hub reports at most 400 days at once.
              min={addDays(custom.end, -(MAX_RANGE_DAYS - 1))}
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

      {logs.reportError ? (
        <p className="logs-error" role="alert">
          {logs.reportError}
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
        <Segmented label="Show events" fit options={EVENT_FILTERS} value={filter} onChange={setFilter} />
        {logs.eventsError ? <p className="logs-error">{logs.eventsError}</p> : null}
        {logs.eventsLoading && !logs.events.length ? (
          <p className="logs-empty">Loading…</p>
        ) : logs.events.length === 0 ? (
          <p className="logs-empty">{filter === "all" ? "No events in this range." : "None of these in this range."}</p>
        ) : (
          <EventList events={logs.events} report={report} nameFor={nameFor} withDay={multiDay} />
        )}
        {logs.next ? (
          <button
            type="button"
            className="btn logs-more"
            onClick={() => void logs.loadMore()}
            aria-busy={logs.loadingMore || undefined}
            disabled={logs.loadingMore}
          >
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

function CostParts({ report }: { report: UsageReport }) {
  const t = report.totals;
  const parts = costPartRows(t.tokens, t.cost);
  return (
    <div className="logs-section">
      <h3 className="logs-heading">Where the cost goes</h3>
      <ul className="logs-parts">
        {parts.map((part) => {
          const usd = part.usd ?? 0;
          const share = t.cost.total ? usd / t.cost.total : 0;
          return (
            <li key={part.key} className="logs-part">
              <span className="logs-part-name">
                {part.name}
                {part.split ? (
                  <span className="logs-part-note">
                    5 min {formatCount(part.split.fiveMin)}, 1 h {formatCount(part.split.oneHour)}
                  </span>
                ) : null}
              </span>
              <span className="logs-num">{formatCount(part.tokens)}</span>
              <span className="logs-num logs-part-usd">{formatUsd(usd)}</span>
              <span className="logs-num logs-part-share">{formatShare(usd, t.cost.total)}</span>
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
                    <span>made in {formatDuration(row.renderMs)}</span>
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
