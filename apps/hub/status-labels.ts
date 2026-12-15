import type { TurnEmit } from "./speaker-turn.ts";
import type { ConnectorTier } from "./connectors/types.ts";

/**
 * What she's doing while she answers, for the reply pill (like a status line): "Thinking…", then
 * "Checking your calendar…" before a tool runs. One `status` event each on the reply stream
 * (POST /api/threads/:id/messages and /listen):
 *
 *   { agentId, threadId, step, label, labelJa?, tool? }
 *
 * `step` counts from 1 for each speaker; `done` or `error` ends it. Words are hers: short, plain,
 * present progressive with an ellipsis, never a tool's id.
 */

export type StatusLabel = { label: string; labelJa: string };

export type StatusEvent = {
  agentId: string;
  threadId: string;
  step: number;
  total?: number;
  label: string;
  labelJa?: string;
  /** The tool or capture it's for ("set_reminder", "connector:googlecalendar", "capture:screen"); absent for Thinking. */
  tool?: string;
};

export const THINKING: StatusLabel = { label: "Thinking…", labelJa: "考えてる…" };
export const WORKING: StatusLabel = { label: "Working on it…", labelJa: "やってる…" };
const LOOKING_UP: StatusLabel = { label: "Looking that up…", labelJa: "調べてる…" };

/** Her own tools (HUB_TOOL_NAMES in reply-filter.ts); a test keeps the two in step. */
export const TOOL_LABELS: Record<string, StatusLabel> = {
  save_memory: { label: "Saving that…", labelJa: "覚えておくね…" },
  propose_memory: { label: "Saving that…", labelJa: "覚えておくね…" },
  correct_memory: { label: "Fixing that…", labelJa: "直してる…" },
  complete_task: { label: "Ticking that off…", labelJa: "済みにしてる…" },
  set_reminder: { label: "Setting a reminder…", labelJa: "リマインダーを設定してる…" },
  cancel_reminder: { label: "Cancelling that reminder…", labelJa: "リマインダーを消してる…" },
  add_note: { label: "Writing it down…", labelJa: "メモしてる…" },
  edit_note: { label: "Updating your note…", labelJa: "メモを直してる…" },
  find_notes: { label: "Looking through your notes…", labelJa: "メモを探してる…" },
  open_view: { label: "Opening that…", labelJa: "開いてる…" },
  open_app: { label: "Opening that…", labelJa: "開いてる…" },
  control_window: { label: "Moving that window…", labelJa: "ウィンドウを動かしてる…" },
  arrange_windows: { label: "Arranging your windows…", labelJa: "ウィンドウを並べてる…" },
  control_system: { label: "Adjusting your Mac…", labelJa: "Macを調整してる…" },
  copy_to_clipboard: { label: "Copying that…", labelJa: "コピーしてる…" },
  fill_fields: { label: "Filling it in…", labelJa: "入力してる…" },
  list_connectors: { label: "Checking what's connected…", labelJa: "つながってるものを見てる…" },
  connector_confirm: { label: "Making that change…", labelJa: "変更してる…" },
  connector_undo: { label: "Putting it back…", labelJa: "元に戻してる…" },
};

/** A look the hub takes before she answers (capture.ts). */
export const CAPTURE_LABELS: Record<"screen" | "camera", StatusLabel> = {
  screen: { label: "Looking at your screen…", labelJa: "画面を見てる…" },
  camera: { label: "Taking a look…", labelJa: "カメラで見てる…" },
};

/**
 * Built-in connectors, by id: `read` for a read, `change` for a draft or write. An action of its own
 * overrides either ("search" is a lookup wherever it is).
 */
export const CONNECTOR_LABELS: Record<string, { read: StatusLabel; change?: StatusLabel; actions?: Record<string, StatusLabel> }> = {
  googlecalendar: {
    read: { label: "Checking your calendar…", labelJa: "カレンダーを見てる…" },
    change: { label: "Updating your calendar…", labelJa: "カレンダーを更新してる…" },
  },
  applecalendar: {
    read: { label: "Checking your calendar…", labelJa: "カレンダーを見てる…" },
    change: { label: "Updating your calendar…", labelJa: "カレンダーを更新してる…" },
  },
  gmail: {
    read: { label: "Checking your email…", labelJa: "メールを見てる…" },
    change: { label: "Drafting that email…", labelJa: "メールを下書きしてる…" },
    actions: { search: { label: "Searching your email…", labelJa: "メールを探してる…" } },
  },
  github: { read: { label: "Checking GitHub…", labelJa: "GitHubを見てる…" } },
  weather: { read: { label: "Checking the weather…", labelJa: "天気を見てる…" } },
  system: { read: { label: "Checking your Mac…", labelJa: "Macを見てる…" } },
  files: {
    read: { label: "Looking through your files…", labelJa: "ファイルを見てる…" },
    change: { label: "Writing to your files…", labelJa: "ファイルに書いてる…" },
  },
  lifeos: {
    read: { label: "Checking LifeOS…", labelJa: "LifeOSを見てる…" },
    change: { label: "Updating LifeOS…", labelJa: "LifeOSを更新してる…" },
  },
  anilist: { read: { label: "Checking AniList…", labelJa: "AniListを見てる…" } },
  myanimelist: { read: { label: "Checking MyAnimeList…", labelJa: "MyAnimeListを見てる…" } },
  prometheus: { read: { label: "Checking Prometheus…", labelJa: "Prometheusを見てる…" } },
  grafana: { read: { label: "Checking Grafana…", labelJa: "Grafanaを見てる…" } },
  uptimekuma: { read: { label: "Checking Uptime Kuma…", labelJa: "Uptime Kumaを見てる…" } },
};

/** What the hub knows of a connector: its name and the action's tier (gateway `about`). */
export type ConnectorAbout = (id: string, action?: string) => { name: string; tier?: ConnectorTier } | null;

/** The words for one tool call. `about` names a connector the table doesn't know (one added from a file or an MCP server). */
export function labelForTool(name: string, input: unknown, about?: ConnectorAbout): StatusLabel {
  if (name !== "connector_invoke") return TOOL_LABELS[name] ?? WORKING;
  const args = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const id = typeof args.connector === "string" ? args.connector : "";
  const action = typeof args.action === "string" ? args.action : "";
  const known = CONNECTOR_LABELS[id];
  let found: ReturnType<ConnectorAbout> = null;
  try {
    found = about?.(id, action) ?? null;
  } catch {
    found = null;
  }
  const changes = found?.tier === "write" || found?.tier === "draft";
  if (known) return known.actions?.[action] ?? (changes && known.change ? known.change : action === "search" ? LOOKING_UP : known.read);
  if (!found) return LOOKING_UP;
  // Never an id: only the name its manifest gives.
  const shown = found.name.trim().slice(0, 40);
  if (!shown) return LOOKING_UP;
  return changes ? { label: `Updating ${shown}…`, labelJa: `${shown}を更新してる…` } : { label: `Checking ${shown}…`, labelJa: `${shown}を見てる…` };
}

/** The `tool` field: her tool's name, or the connector it reached. */
export function toolTag(name: string, input: unknown): string {
  if (name !== "connector_invoke") return name;
  const id = input && typeof input === "object" ? (input as Record<string, unknown>).connector : undefined;
  return typeof id === "string" && id ? `connector:${id}` : name;
}

export type StatusTrack = {
  /** "Thinking…" for a speaker, unless she's already the one the pill shows this turn. */
  thinking(agentId: string): void;
  say(agentId: string, words: StatusLabel, tool?: string): void;
};

/**
 * One owner turn's status line. Steps count per speaker; a second speaker starts again at 1.
 * The same words twice in a row (two calendar reads) aren't sent again.
 */
export function createStatusTrack(threadId: string, emit: TurnEmit): StatusTrack {
  let agent: string | null = null;
  let step = 0;
  let last = "";
  const say = (agentId: string, words: StatusLabel, tool?: string) => {
    if (agentId !== agent) {
      agent = agentId;
      step = 0;
      last = "";
    }
    if (words.label === last) return;
    last = words.label;
    step += 1;
    const event: StatusEvent = { agentId, threadId, step, label: words.label, labelJa: words.labelJa, ...(tool ? { tool } : {}) };
    emit("status", event);
  };
  return {
    thinking(agentId) {
      if (agentId !== agent) say(agentId, THINKING);
    },
    say,
  };
}
