import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { assertReady, loadConfig } from "./config.ts";
import { createAnthropic } from "./anthropic.ts";
import { openDb } from "./db.ts";
import { parseReply } from "./emotion.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice, getSpeechError } from "./voice.ts";

const cfg = loadConfig();
assertReady(cfg);

const db = openDb(cfg);
const anthropic = createAnthropic(cfg);
const voice = createVoice(cfg);
const speechCache = createSpeechCache();
const characterNote = readFileSync(cfg.characterPath, "utf8");
const webRoot = relative(process.cwd(), cfg.webDir) || "src/web";

function prepareSpeech(messageId: string, text: string): void {
  speechCache.prepare(messageId, text, (input) => voice.speak(input));
}

const app = new Hono();

app.get("/api/health", async (c) => {
  const [model, voiceHealth] = await Promise.all([
    anthropic.health(),
    voice.health(),
  ]);
  return c.json({
    ok: true,
    model,
    voice: voiceHealth,
  });
});

app.get("/api/threads", (c) => {
  return c.json({ threads: db.listThreads() });
});

app.post("/api/threads", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, 80)
      : "New chat";
  const now = new Date().toISOString();
  const thread = db.createThread(randomUUID(), title, now);
  return c.json({ thread }, 201);
});

app.get("/api/threads/:id", (c) => {
  const thread = db.getThread(c.req.param("id"));
  if (!thread) return c.json({ error: "Thread not found" }, 404);
  return c.json({ thread, messages: db.listMessages(thread.id) });
});

app.patch("/api/threads/:id", async (c) => {
  const thread = db.getThread(c.req.param("id"));
  if (!thread) return c.json({ error: "Thread not found" }, 404);
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.longSession !== "boolean") {
    return c.json({ error: "longSession boolean required" }, 400);
  }
  const updated = db.setLongSession(
    thread.id,
    body.longSession,
    new Date().toISOString(),
  );
  return c.json({ thread: updated });
});

app.post("/api/threads/:id/messages", async (c) => {
  const thread = db.getThread(c.req.param("id"));
  if (!thread) return c.json({ error: "Thread not found" }, 404);

  const body = await c.req.json().catch(() => ({}));
  const content = typeof body.content === "string" ? body.content.trim() : "";
  if (!content) return c.json({ error: "content required" }, 400);

  const now = new Date().toISOString();
  const userMessage = {
    id: randomUUID(),
    thread_id: thread.id,
    role: "user" as const,
    content,
    emotion: null,
    model: null,
    created_at: now,
  };
  db.addMessage(userMessage);

  const existing = db.listMessages(thread.id);
  if (existing.filter((m) => m.role === "user").length === 1) {
    const title = content.slice(0, 48) + (content.length > 48 ? "…" : "");
    db.touchThread(thread.id, now, title);
  } else {
    db.touchThread(thread.id, now);
  }

  const history = db.listMessages(thread.id);
  const longSession = Boolean(thread.long_session);

  return streamSSE(c, async (stream) => {
    await stream.writeSSE({
      event: "user",
      data: JSON.stringify(userMessage),
    });

    let assembled = "";
    let finished = false;
    const writes: Promise<void>[] = [];

    await anthropic.streamReply({
      system: characterNote,
      history,
      longSession,
      handlers: {
        onText: (delta) => {
          assembled += delta;
          writes.push(
            stream.writeSSE({
              event: "delta",
              data: JSON.stringify({ text: delta }),
            }),
          );
        },
        onDone: ({ text, emotion, model }) => {
          finished = true;
          const assistant = {
            id: randomUUID(),
            thread_id: thread.id,
            role: "assistant" as const,
            content: text,
            emotion,
            model,
            created_at: new Date().toISOString(),
          };
          db.addMessage(assistant);
          db.touchThread(thread.id, assistant.created_at);
          prepareSpeech(assistant.id, assistant.content);
          writes.push(
            stream.writeSSE({
              event: "done",
              data: JSON.stringify(assistant),
            }),
          );
        },
        onError: (error) => {
          finished = true;
          writes.push(
            stream.writeSSE({
              event: "error",
              data: JSON.stringify({ error: error.message }),
            }),
          );
        },
      },
    });

    await Promise.all(writes);

    if (!finished && assembled) {
      const parsed = parseReply(assembled);
      const assistant = {
        id: randomUUID(),
        thread_id: thread.id,
        role: "assistant" as const,
        content: parsed.text,
        emotion: parsed.emotion,
        model: longSession ? cfg.modelDeep : cfg.modelFast,
        created_at: new Date().toISOString(),
      };
      db.addMessage(assistant);
      prepareSpeech(assistant.id, assistant.content);
      await stream.writeSSE({
        event: "done",
        data: JSON.stringify(assistant),
      });
    }
  });
});

app.get("/api/messages/:id/speech", (c) => {
  const message = db.getMessage(c.req.param("id"));
  if (!message || message.role !== "assistant") {
    return c.json({ error: "Assistant message not found" }, 404);
  }
  return c.json({ messageId: message.id, ...speechCache.status(message.id) });
});

app.post("/api/messages/:id/prepare-speech", (c) => {
  const message = db.getMessage(c.req.param("id"));
  if (!message || message.role !== "assistant") {
    return c.json({ error: "Assistant message not found" }, 404);
  }
  prepareSpeech(message.id, message.content);
  return c.json({ messageId: message.id, ...speechCache.status(message.id) });
});

app.post("/api/threads/:id/speak", async (c) => {
  const thread = db.getThread(c.req.param("id"));
  if (!thread) return c.json({ error: "Thread not found" }, 404);

  const body = await c.req.json().catch(() => ({}));
  const messageId = typeof body.messageId === "string" ? body.messageId : "";
  const message = messageId
    ? db.getMessage(messageId)
    : db.lastAssistantMessage(thread.id);

  if (!message || message.thread_id !== thread.id || message.role !== "assistant") {
    return c.json({ error: "No assistant reply to say yet" }, 404);
  }

  try {
    const spoken = await speechCache.getOrSpeak(message.id, message.content, (input) =>
      voice.speak(input),
    );
    const bytes = new Uint8Array(spoken.audio);
    return c.body(bytes, 200, {
      "Content-Type": spoken.contentType,
      "X-Nef-Speech-Ms": String(spoken.wallMs),
      "X-Nef-Message-Id": message.id,
      "X-Nef-Voice-Id": spoken.voiceId,
      "X-Nef-Speech-Cache": spoken.cache,
      "Cache-Control": "no-store",
    });
  } catch (error) {
    const mapped = getSpeechError(error);
    const status = [400, 502, 503, 500].includes(mapped.status)
      ? (mapped.status as 400 | 502 | 503 | 500)
      : 502;
    return c.json({ error: mapped.message }, status);
  }
});

app.use("/*", serveStatic({ root: webRoot }));
app.get("/", async (c) => {
  const html = readFileSync(resolve(cfg.webDir, "index.html"), "utf8");
  return c.html(html);
});

const server = serve({ fetch: app.fetch, port: cfg.port }, () => {
  console.log(`Nefarith hub on http://127.0.0.1:${cfg.port}`);
  if (!cfg.anthropicApiKey) {
    console.warn("ANTHROPIC_API_KEY is not set. Copy .env.example to .env and add your key.");
  }
});

function shutdown() {
  db.close();
  server.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
