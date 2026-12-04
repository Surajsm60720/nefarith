import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import type { StreamHandlers } from "./anthropic.ts";
import type { Message } from "./db.ts";
import { HUB_TOOLS, type ToolCall, type ToolRound } from "./memory-tools.ts";
import { createOpenAICompat, createThinkFilter, stripThink, toFunctionTools } from "./openai-compat.ts";

/** One scripted reply: SSE chunks, or an HTTP error. */
type Script = { chunks: unknown[] } | { status: number; body: string };

let server: Server;
let base = "";
let scripts: Script[] = [];
const requests: { body: Record<string, unknown>; auth: string | undefined }[] = [];

const text = (content: string) => ({ choices: [{ index: 0, delta: { content } }] });
const finish = (reason: string) => ({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
const usage = (prompt: number, completion: number) => ({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion } });

async function readBody(request: IncomingMessage): Promise<string> {
  let body = "";
  for await (const part of request) body += part;
  return body;
}

beforeAll(async () => {
  server = createServer(async (request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "fake" }] }));
      return;
    }
    if (request.url === "/api/ps") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ models: [{ name: "fast-model", context_length: 4096 }] }));
      return;
    }
    const body = JSON.parse(await readBody(request)) as Record<string, unknown>;
    requests.push({ body, auth: request.headers.authorization });
    const script = scripts.shift();
    if (!script) {
      response.writeHead(500).end("no script");
      return;
    }
    if ("status" in script) {
      response.writeHead(script.status, { "content-type": "application/json" }).end(script.body);
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const chunk of script.chunks) {
      // Split each event in two writes so the parser sees partial lines.
      const event = `data: ${JSON.stringify(chunk)}\n\n`;
      const half = Math.floor(event.length / 2);
      response.write(event.slice(0, half));
      await new Promise((resolve) => setImmediate(resolve));
      response.write(event.slice(half));
    }
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  scripts = [];
  requests.length = 0;
});

function client(apiKey = "") {
  return createOpenAICompat({ provider: "ollama", baseUrl: base, apiKey, keyEnv: null, modelFast: "fast-model", modelDeep: "deep-model" });
}

const history = [{ role: "user", content: "hey Nef", agent_id: null, created_at: null } as unknown as Message];

type Done = Parameters<StreamHandlers["onDone"]>[0];
function collect() {
  const out = { text: "", done: null as Done | null, error: null as Error | null };
  const handlers: StreamHandlers = {
    onText: (delta) => (out.text += delta),
    onDone: (result) => (out.done = result),
    onError: (error) => (out.error = error),
  };
  return { out, handlers };
}

describe("openai-compatible chat", () => {
  it("streams text, sends the system prompt and tools, and reports usage", async () => {
    scripts.push({ chunks: [text("mood happy\n"), text("Hey"), text(" you."), finish("stop"), usage(120, 9)] });
    const { out, handlers } = collect();
    await client("secret-test-key").streamReply({ system: "You are Nef.", history, deep: false, tools: HUB_TOOLS, handlers });
    assert.equal(out.error, null);
    assert.equal(out.text, "mood happy\nHey you.");
    assert.match(out.done?.text ?? "", /Hey you\.$/);
    assert.equal(out.done?.model, "fast-model");
    assert.equal(out.done?.inputTokens, 120);
    assert.equal(out.done?.outputTokens, 9);
    assert.equal(out.done?.thinking, "off");
    const sent = requests[0]!;
    assert.equal(sent.auth, "Bearer secret-test-key");
    assert.equal(sent.body.stream, true);
    assert.deepEqual((sent.body.messages as unknown[])[0], { role: "system", content: "You are Nef." });
    assert.equal((sent.body.tools as unknown[]).length, HUB_TOOLS.length);
    // No thinking or cache fields.
    assert.equal("thinking" in sent.body, false);
    assert.equal(JSON.stringify(sent.body).includes("cache_control"), false);
  });

  it("uses the deep model on deep turns", async () => {
    scripts.push({ chunks: [text("Mm."), finish("stop")] });
    const { out, handlers } = collect();
    await client().streamReply({ system: "s", history, deep: true, handlers });
    assert.equal(requests[0]!.body.model, "deep-model");
    assert.equal(out.done?.model, "deep-model");
  });

  it("puts a tool call split across deltas back together, runs it, and carries on", async () => {
    scripts.push({
      chunks: [
        text("On it."),
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "save_", arguments: "" } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: "memory", arguments: '{"content":"allergic' } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ' to peanuts"}' } }] } }] },
        finish("tool_calls"),
      ],
    });
    scripts.push({ chunks: [text("Got it, no peanuts."), finish("stop")] });
    const seen: ToolCall[] = [];
    const { out, handlers } = collect();
    await client().streamReply({
      system: "s",
      history,
      deep: false,
      tools: HUB_TOOLS,
      onToolCalls: (calls): ToolRound => {
        seen.push(...calls);
        return { results: [{ content: "saved.", status: "saved" }], next: "speak" };
      },
      handlers,
    });
    assert.equal(out.error, null);
    assert.deepEqual(seen, [{ id: "call_a", name: "save_memory", input: { content: "allergic to peanuts" } }]);
    assert.equal(out.text, "On it.\nGot it, no peanuts.");
    assert.equal(out.done?.rounds, 2);
    assert.equal(out.done?.toolCalls, 1);
    const followUp = requests[1]!.body.messages as Record<string, unknown>[];
    const assistant = followUp.at(-2)!;
    assert.equal(assistant.role, "assistant");
    assert.deepEqual(assistant.tool_calls, [
      { id: "call_a", type: "function", function: { name: "save_memory", arguments: '{"content":"allergic to peanuts"}' } },
    ]);
    assert.deepEqual(followUp.at(-1), { role: "tool", tool_call_id: "call_a", content: "saved." });
  });

  it("ends the reply after the tools when the round says stop", async () => {
    scripts.push({
      chunks: [
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "set_reminder", arguments: "{}" } }] } }] },
        finish("tool_calls"),
      ],
    });
    const { out, handlers } = collect();
    await client().streamReply({
      system: "s",
      history,
      deep: false,
      tools: HUB_TOOLS,
      onToolCalls: () => ({ results: [{ content: "set.", status: "saved" }], next: "stop" }),
      handlers,
    });
    assert.equal(requests.length, 1);
    assert.equal(out.done?.rounds, 1);
  });

  it("gives one quiet follow-up after the end of the turn: its words are never shown, its tool calls count", async () => {
    scripts.push({ chunks: [text("I'll open it for you."), finish("stop")] });
    scripts.push({
      chunks: [
        text("(quiet words)"),
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "o1", function: { name: "open_view", arguments: '{"view":"settings.voice"}' } }] } }] },
        finish("tool_calls"),
      ],
    });
    const notes: string[] = [];
    const seen: ToolCall[] = [];
    const { out, handlers } = collect();
    await client().streamReply({
      system: "s",
      history,
      deep: false,
      tools: HUB_TOOLS,
      onEndTurn: (said) => {
        notes.push(said);
        return "[note] You said you'd open it. Call open_view now.";
      },
      onToolCalls: (calls) => {
        seen.push(...calls);
        return { results: [{ content: "opened.", status: "opened" }], next: "speak" };
      },
      handlers,
    });
    assert.equal(out.error, null);
    assert.equal(notes.length, 1, "asked at most once");
    assert.equal(out.text, "I'll open it for you.\n");
    assert.equal(out.text.includes("quiet"), false);
    assert.deepEqual(seen.map((call) => call.input), [{ view: "settings.voice" }]);
    assert.equal(requests.length, 2, "nothing after the quiet round");
    assert.equal(out.done?.followUp, true);
    const sent = requests[1]!.body.messages as Record<string, unknown>[];
    assert.deepEqual(sent.at(-1), { role: "user", content: "[note] You said you'd open it. Call open_view now." });
  });

  it("runs two calls from one turn and answers each, even when it ends with \"stop\" (4 Dec)", async () => {
    scripts.push({
      chunks: [
        text("Opening both."),
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "a1", function: { name: "open_view", arguments: '{"view":"reminders"}' } }, { index: 1, id: "a2", function: { name: "open_view", arguments: '{"view":"memory"}' } }] } }] },
        finish("stop"),
      ],
    });
    scripts.push({ chunks: [text("There."), finish("stop")] });
    const seen: ToolCall[] = [];
    let notes = 0;
    const { out, handlers } = collect();
    await client().streamReply({
      system: "s",
      history,
      deep: false,
      tools: HUB_TOOLS,
      onEndTurn: () => (notes += 1, null),
      onToolCalls: (calls) => (seen.push(...calls), { results: calls.map(() => ({ content: "opened.", status: "opened" as const })), next: "speak" as const }),
      handlers,
    });
    assert.equal(out.error, null);
    assert.deepEqual(seen.map((call) => call.input), [{ view: "reminders" }, { view: "memory" }]);
    const sent = requests[1]!.body.messages as Record<string, unknown>[];
    assert.deepEqual(sent.slice(-2), [
      { role: "tool", tool_call_id: "a1", content: "opened." },
      { role: "tool", tool_call_id: "a2", content: "opened." },
    ]);
  });

  it("strips <think> reasoning so it is never shown or spoken", async () => {
    scripts.push({ chunks: [text("<thi"), text("nk>The owner wants a hello. Keep it short.</th"), text("ink>\n\nmood happy\nHi"), text(" there."), finish("stop")] });
    const { out, handlers } = collect();
    await client().streamReply({ system: "s", history, deep: false, handlers });
    assert.equal(out.text, "mood happy\nHi there.");
    assert.equal(out.done?.text.includes("owner wants"), false);
  });

  it("surfaces an HTTP error through onError", async () => {
    scripts.push({ status: 404, body: JSON.stringify({ error: { message: 'model "nope" not found' } }) });
    const { out, handlers } = collect();
    await client().streamReply({ system: "s", history, deep: false, handlers });
    assert.equal(out.done, null);
    assert.match(out.error?.message ?? "", /ollama answered 404: model "nope" not found/);
  });

  it("never repeats a key a provider echoes back", async () => {
    scripts.push({ status: 401, body: JSON.stringify({ error: { message: "Incorrect API key provided: sk-test-****************abcd." } }) });
    scripts.push({ status: 500, body: JSON.stringify({ error: { message: "upstream failed for key sk-or-v1-abcdef123456" } }) });
    const keyed = createOpenAICompat({ provider: "openai", baseUrl: base, apiKey: "sk-test-xyz", keyEnv: "OPENAI_API_KEY", modelFast: "m", modelDeep: "m" });
    for (const expected of ["openai answered 401: the key wasn't accepted (check OPENAI_API_KEY)", "openai answered 500: upstream failed for key [redacted]"]) {
      const { out, handlers } = collect();
      await keyed.streamReply({ system: "s", history, deep: false, handlers });
      assert.equal(out.error?.message, expected);
    }
  });

  it("reports a missing key without calling out", async () => {
    const missing = createOpenAICompat({ provider: "openai", baseUrl: base, apiKey: "", keyEnv: "OPENAI_API_KEY", modelFast: "m", modelDeep: "m" });
    const { out, handlers } = collect();
    await missing.streamReply({ system: "s", history, deep: false, handlers });
    assert.equal(out.error?.message, "OPENAI_API_KEY is not set");
    assert.equal(requests.length, 0);
    assert.deepEqual(await missing.health(), { ok: false, detail: "OPENAI_API_KEY is not set" });
    const ok = createOpenAICompat({ provider: "lmstudio", baseUrl: base, apiKey: "", keyEnv: null, modelFast: "fast-model", modelDeep: "fast-model" });
    assert.deepEqual(await ok.health(), { ok: true, detail: "reachable" });
    // Ollama with a window too small for her prompt says so: its OpenAI API cuts long prompts quietly.
    assert.match((await client().health()).detail, /context is 4096 tokens.*OLLAMA_CONTEXT_LENGTH=16384/);
  });
});

describe("think filter", () => {
  it("handles tags split anywhere and a stray closing tag", () => {
    const filter = createThinkFilter();
    const out = ["Hel", "lo <", "think>sec", "ret</thi", "nk> world", " <"].map((part) => filter.push(part)).join("") + filter.flush();
    assert.equal(out, "Hello  world <");
    assert.equal(stripThink("reasoning here</think>\n\nAnswer."), "Answer.");
    assert.equal(stripThink("<think>\nall reasoning, never closed"), "");
  });
});

describe("function tools", () => {
  it("turn the hub's input schemas into parameters", () => {
    const [first] = toFunctionTools(HUB_TOOLS);
    assert.equal(first!.type, "function");
    assert.equal(first!.function.name, HUB_TOOLS[0]!.name);
    assert.deepEqual(first!.function.parameters, HUB_TOOLS[0]!.input_schema);
  });
});
