/**
 * What the stage's dialogue line shows while she answers (Stage.tsx, App.tsx), the same rules as
 * the iPhone's stage (apps/ios/src/components/stage/stageText.ts):
 *
 * - a normal turn waits quietly ("…"), then her reply;
 * - her step ("Checking your calendar…") shows only while a connector, MCP server or look runs;
 * - once her reply has started this turn, the pauses between her sentences keep her words up: the
 *   line never flips back to waiting.
 */

/**
 * Whether a hub `status` event is a step worth showing: a connector (Google Calendar, LifeOS, an
 * MCP server…) or a look at your screen or camera. The hub also sends "Thinking…" at the start of
 * every turn (no `tool`) and a status before her own quick tools (save_memory, set_reminder…);
 * those stay quiet, so a plain reply shows no steps. The `tool` tags come from `toolTag` in
 * apps/hub/status-labels.ts: "connector:<id>", "capture:screen", or the tool's own name.
 */
export function isToolStep(tool: unknown): boolean {
  if (typeof tool !== "string") return false;
  return tool.startsWith("connector") || tool.startsWith("capture:") || tool === "list_connectors";
}

/**
 * Her words for the dialogue line, without her voice's caption: the reply streaming in, else her
 * last reply. While she's busy (thinking or speaking) her last reply shows only once this turn's
 * reply has started (`replied`): before that it's the previous turn's, and the line waits.
 */
export function replyWords(input: { live: string; last: string; idle: boolean; replied: boolean }): string {
  if (input.live) return input.live;
  return input.idle || input.replied ? input.last : "";
}

export type DialogueView = { text: string; mode: "line" | "waiting" | "step" };

/**
 * The dialogue line: her step while one runs (in place of her words, until her next words come),
 * else her words; with none yet, a quiet "…" while she thinks, else her resting line.
 */
export function dialogueView(input: { words: string; step: string | null; thinking: boolean; rest: string }): DialogueView {
  if (input.step) return { text: input.step, mode: "step" };
  if (input.words) return { text: input.words, mode: "line" };
  if (input.thinking) return { text: "…", mode: "waiting" };
  return { text: input.rest, mode: "line" };
}

/**
 * A `sentence` event (her next sentence is written, its voice is being made) puts her face in
 * thinking only while she isn't already speaking: mid-reply, between two clips, she stays speaking.
 */
export function thinksOnSentence(presence: string): boolean {
  return presence !== "speaking";
}
