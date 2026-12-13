import { installedApps } from "./app-actions.ts";
import { heuristicMood } from "./appraisal.ts";
import { careFor, riskElsewhere, type ChatTurn } from "./care.ts";
import { appsNamed, parseMacCommands } from "./mac-commands.ts";
import { analyzeTask } from "./task-analyzer.ts";

/**
 * The first turn after the hub starts paid for compiling the owner-words
 * readers (app names, hard moments, task scoring): over a second before the
 * model was even asked, measured 13 Dec. Running them once on sample words
 * while nobody is talking moves that cost out of the owner's first turn, and
 * fills the other-chats risk cache (care.ts).
 */
export function warmTurnPath(deps: {
  threads: () => { id: string; last_active_at?: string | null }[];
  messagesOf: (threadId: string) => ChatTurn[];
  apps?: () => string[];
}): void {
  const samples = ["Hey, open Safari and put it on the left, then turn the volume down a bit.", "I'm so tired, long week. Can you plan dinner?", "今日は疲れた。"];
  const apps = (deps.apps ?? installedApps)();
  const at = new Date().toISOString();
  for (const text of samples) {
    parseMacCommands(text, apps, { system: true });
    appsNamed(text, apps);
    careFor([{ role: "user", text, at }]);
    heuristicMood("nef", text);
    analyzeTask({ message: text, locale: "en" });
  }
  riskElsewhere(deps.threads(), deps.messagesOf, "", new Date());
}
