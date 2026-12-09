import { useCallback, useEffect, useRef, useState } from "react";
import { mergeNewEvents, rangeFor, rangeIsLive, usageQuery, type EventFilter, type RangeChoice, type UsageEvent, type UsageReport } from "../logs.ts";

/** New events are looked for this often while the Logs are on screen and the range reaches now. */
const EVENTS_POLL_MS = 5_000;
/** The report (totals, chart, breakdowns) is worked out again this often, or soon after a new event. */
const REPORT_REFRESH_MS = 60_000;
const REPORT_AFTER_EVENT_MS = 10_000;
const PAGE = 50;

type EventPage = { events: UsageEvent[]; next: string | null };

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

const aborted = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const kindFor = (value: EventFilter) => (value === "all" ? null : value);

type Options = {
  choice: RangeChoice;
  filter: EventFilter;
  timeZone: string;
  /** Bumped after each reply, clip and handoff. */
  refreshKey: number;
  /** The drawer is open. While it's shut nothing is fetched; the Logs catch up when it opens. */
  open: boolean;
};

/**
 * The Logs' data: the report for the range, the event list with its pages, and live updates while
 * the Logs can be seen and the range reaches now.
 */
export function useUsageLogs({ choice, filter, timeZone, refreshKey, open }: Options) {
  const [report, setReport] = useState<UsageReport | null>(null);
  const [reportError, setReportError] = useState("");
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);

  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const nextRef = useRef(next);
  nextRef.current = next;
  const openRef = useRef(open);
  openRef.current = open;
  const reportCall = useRef<AbortController | null>(null);
  const eventsCall = useRef<AbortController | null>(null);
  const moreCall = useRef<AbortController | null>(null);
  const reportAt = useRef(0);
  /** An event came in after the report was worked out. */
  const reportStale = useRef(false);
  /** Something changed while the drawer was shut; everything loads again when it opens. */
  const behind = useRef(false);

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

  /** The first page for the range and filter, replacing the list. */
  const loadEvents = useCallback(async () => {
    eventsCall.current?.abort();
    // A next page asked for under the old list mustn't land on the new one.
    moreCall.current?.abort();
    const call = new AbortController();
    eventsCall.current = call;
    try {
      const page = await loadJson<EventPage>(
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
      const page = await loadJson<EventPage>(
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

  /** The next page of older events, for the range and filter it was asked under. */
  const loadMore = useCallback(async () => {
    const before = nextRef.current;
    if (!before || moreCall.current) return;
    const call = new AbortController();
    moreCall.current = call;
    const askedChoice = choiceRef.current;
    const askedFilter = filterRef.current;
    setLoadingMore(true);
    try {
      const page = await loadJson<EventPage>(
        `/api/usage/events?${usageQuery(currentRange(), timeZone, { kind: kindFor(askedFilter), limit: PAGE, before })}`,
        call.signal,
      );
      if (call.signal.aborted || choiceRef.current !== askedChoice || filterRef.current !== askedFilter || nextRef.current !== before) return;
      setEvents((current) => {
        const known = new Set(current.map((event) => event.id));
        return [...current, ...page.events.filter((event) => !known.has(event.id))];
      });
      setNext(page.next);
    } catch (err) {
      if (!aborted(err)) setEventsError(problemText(err));
    } finally {
      if (moreCall.current === call) {
        moreCall.current = null;
        setLoadingMore(false);
      }
    }
  }, [currentRange, timeZone]);

  const refresh = useCallback(() => {
    behind.current = false;
    void loadReport();
    void loadEvents();
  }, [loadEvents, loadReport]);

  // A new range, or a reply or clip since: everything over. With the drawer shut, only note it.
  useEffect(() => {
    if (!openRef.current) {
      behind.current = true;
      return;
    }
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
    if (!openRef.current) {
      behind.current = true;
      return;
    }
    void loadEvents();
  }, [filter, loadEvents]);

  // Opening the drawer again: catch up on what changed while it was shut, or after a while.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && (behind.current || Date.now() - reportAt.current >= REPORT_REFRESH_MS)) refresh();
    wasOpen.current = open;
  }, [open, refresh]);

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

  useEffect(
    () => () => {
      reportCall.current?.abort();
      eventsCall.current?.abort();
      moreCall.current?.abort();
    },
    [],
  );

  return { report, reportError, loading, updatedAt, events, next, eventsLoading, eventsError, loadingMore, refresh, loadMore, currentRange };
}
