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

const cfg = loadConfig();
assertReady(cfg);

const db = openDb(cfg);
const anthropic = createAnthropic(cfg);
const characterNote = readFileSync(cfg.characterPath, "utf8");
const webRoot = relative(process.cwd(), cfg.webDir) || "src/web";

const app = new Hono();

app.get("/api/health", async (c) => {
  const model = await anthropic.health();
  return c.json({
    ok: true,
    model,
    voice: {
      ok: true,
      detail: "not required for text; VoiceStudio checked in a later step",
    },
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
      await stream.writeSSE({
        event: "done",
        data: JSON.stringify(assistant),
      });
    }
  });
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
