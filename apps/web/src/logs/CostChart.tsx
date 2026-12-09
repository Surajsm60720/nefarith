import { useState, type KeyboardEvent } from "react";
import { bucketLabel, bucketTitle, formatCount, formatUsd, type Bucket, type UsageReport } from "../logs.ts";

/** Cost per hour or per day as bars; hover, click or the arrow keys read one out. */
export function CostChart({ report }: { report: UsageReport }) {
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
          role="group"
          aria-roledescription="chart"
          tabIndex={0}
          aria-label={`Cost per ${perHour ? "hour" : "day"}, ${series.length} bars. Use the arrow keys to read each.`}
          onKeyDown={onKey}
          onMouseLeave={() => setPicked(null)}
          onBlur={() => setPicked(null)}
          // Past about a hundred bars the gaps alone would be wider than the drawer.
          style={{ ["--gap" as string]: series.length > 120 ? "0px" : series.length > 60 ? "1px" : "2px" }}
        >
          {series.map((bucket, index) => {
            const height = max > 0 ? (bucket.cost.total / max) * 100 : 0;
            return (
              <span
                key={bucket.key}
                className={`logs-bar${index === picked ? " picked" : ""}`}
                aria-hidden="true"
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
