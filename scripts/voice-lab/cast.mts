// Dump the cast's voices and the hub's mood delivery tables as JSON for the voice lab.
// node --import tsx scripts/voice-lab/cast.mts   (writes tmp/voice-lab/cast.json)
import { mkdirSync, writeFileSync } from "node:fs";
import { AGENT_IDS, loadAgents } from "../../src/server/agents.ts";
import { loadConfig } from "../../src/server/config.ts";
import { DELIVERY_TABLES, designFor } from "../../src/server/delivery.ts";

const agents = loadAgents(loadConfig().root);
const cast = AGENT_IDS.map((id) => {
  const agent = agents.get(id)!;
  return { id, name: agent.displayName, voices: agent.voices, design: designFor(agent) };
});
mkdirSync("tmp/voice-lab", { recursive: true });
writeFileSync("tmp/voice-lab/cast.json", `${JSON.stringify({ cast, tables: DELIVERY_TABLES }, null, 2)}\n`);
