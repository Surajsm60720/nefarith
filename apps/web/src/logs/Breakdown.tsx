import { useMemo, useState, type ReactNode } from "react";
import {
  BREAKDOWNS,
  bucketHasActivity,
  bucketLabel,
  costPartRows,
  formatCount,
  formatDay,
  formatTokens,
  formatUsd,
  modelName,
  purposeLabel,
  tokensIn,
  type BreakdownKey,
  type Bucket,
  type CostParts,
  type TokenParts,
  type UsageReport,
} from "../logs.ts";
import { Segmented } from "./Segmented.tsx";

const BREAKDOWN_ROWS = 12;

function bucketName(key: BreakdownKey, bucket: Bucket, report: UsageReport, nameFor: (id: string) => string): string {
  if (key === "byCompanion") return nameFor(bucket.key);
  if (key === "byModel") return modelName(bucket.key, report.prices.models);
  if (key === "byPurpose") return purposeLabel(bucket.key);
  if (key === "byDay") return formatDay(bucket.key);
  if (key === "byMonth") return bucketLabel(bucket.key);
  return bucket.label;
}

/** The report split by day, month, companion, chat, model or purpose; a row opens to its parts. */
export function Breakdown({ report, nameFor }: { report: UsageReport; nameFor: (id: string) => string }) {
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
      <Segmented
        label="Break down by"
        fit
        options={BREAKDOWNS}
        value={key}
        onChange={(value) => {
          setKey(value);
          setOpened(null);
          setAll(false);
        }}
      />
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

/** Tokens (every one, to match the Anthropic Console) and dollars part by part. */
export function PartsTable({ tokens, cost, extra = [] }: { tokens: TokenParts; cost: CostParts | null; extra?: [string, string][] }) {
  const rows = costPartRows(tokens, cost);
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
            <tr key={row.key}>
              <th scope="row">
                {row.name}
                {row.split ? (
                  <span className="logs-table-note">
                    5 min {formatTokens(row.split.fiveMin)}, 1 h {formatTokens(row.split.oneHour)}
                  </span>
                ) : null}
              </th>
              <td>{formatTokens(row.tokens)}</td>
              <td>{row.usd == null ? "" : formatUsd(row.usd)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>{formatTokens(tokensIn(tokens) + tokens.output)}</td>
            <td>{cost ? formatUsd(cost.total) : "No price"}</td>
          </tr>
        </tfoot>
      </table>
      {extra.length ? <Facts rows={extra} /> : null}
    </div>
  );
}

export function Facts({ rows }: { rows: [string, ReactNode][] }) {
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
