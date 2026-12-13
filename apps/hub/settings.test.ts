import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createSettingsStore, newThreadLocale, settingsEnvFrom, settingsPatch } from "./settings.ts";

describe("shared settings", () => {
  it("resolve as owner > environment > default", () => {
    const store = createSettingsStore(new DatabaseSync(":memory:"), { speech: "elevenlabs" });
    assert.deepEqual(store.resolve().speech, { value: "elevenlabs", source: "env" });
    assert.deepEqual(store.resolve().appearance, { value: "system", source: "default" });
    assert.deepEqual(store.apply({ speech: "qwen", appearance: "dark" }), ["speech", "appearance"]);
    assert.deepEqual(store.resolve().speech, { value: "qwen", source: "owner" });
    // Setting the same value again changes nothing; null goes back to the environment.
    assert.deepEqual(store.apply({ speech: "qwen" }), []);
    assert.deepEqual(store.apply({ speech: null }), ["speech"]);
    assert.deepEqual(store.resolve().speech, { value: "elevenlabs", source: "env" });
    assert.deepEqual(createSettingsStore(new DatabaseSync(":memory:"), {}).resolve().speech, { value: "qwen", source: "default" });
  });

  it("read the removed Kokoro engine as the local voices, from the database, the environment or a patch", () => {
    const db = new DatabaseSync(":memory:");
    assert.deepEqual(createSettingsStore(db, { speech: "kokoro" }).resolve().speech, { value: "qwen", source: "env" });
    const store = createSettingsStore(db, {});
    db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('speech', 'kokoro', '2026-12-01')`).run();
    assert.deepEqual(store.resolve().speech, { value: "qwen", source: "owner" });
    assert.deepEqual(settingsPatch.parse({ speech: "kokoro" }), { speech: "qwen" });
  });

  it("accept only known keys and values: never keys or secrets", () => {
    assert.ok(settingsPatch.safeParse({ speech: "qwen" }).success);
    assert.equal(settingsPatch.safeParse({ speech: "loud" }).success, false);
    assert.equal(settingsPatch.safeParse({ anthropicApiKey: "sk-ant-x" }).success, false);
  });

  it("resolve the chat backend: Anthropic on the configured model by default, owner choice once set", () => {
    const store = createSettingsStore(new DatabaseSync(":memory:"), { modelFast: "claude-haiku-5-5" });
    assert.deepEqual(store.resolve().chat, {
      value: { provider: "anthropic", model: "claude-haiku-5-5" },
      source: "default",
    });
    assert.deepEqual(store.apply({ chat: { provider: "ollama", model: "qwen3:8b" } }), ["chat"]);
    assert.deepEqual(store.resolve().chat, { value: { provider: "ollama", model: "qwen3:8b" }, source: "owner" });
    // The same choice again changes nothing; null goes back to the default.
    assert.deepEqual(store.apply({ chat: { provider: "ollama", model: "qwen3:8b" } }), []);
    assert.deepEqual(store.apply({ chat: null }), ["chat"]);
    assert.equal(store.resolve().chat.value.provider, "anthropic");
    const fromEnv = createSettingsStore(new DatabaseSync(":memory:"), { chatProvider: "openrouter", chatModel: "some/model" });
    assert.deepEqual(fromEnv.resolve().chat, { value: { provider: "openrouter", model: "some/model" }, source: "env" });
  });

  it("validate the chat choice strictly: known providers, no keys, addresses only where they're safe", () => {
    assert.ok(settingsPatch.safeParse({ chat: { provider: "anthropic" } }).success);
    // A deepModel from an older app is dropped, not refused: the choice keeps working on its one model.
    const older = settingsPatch.safeParse({ chat: { provider: "openai", model: "gpt-5.5", deepModel: "gpt-5.5-pro" } });
    assert.ok(older.success);
    assert.deepEqual(older.data.chat, { provider: "openai", model: "gpt-5.5" });
    assert.ok(settingsPatch.safeParse({ chat: { provider: "lmstudio", model: "qwen3", baseUrl: "http://192.168.1.5:1234/v1" } }).success);
    assert.ok(settingsPatch.safeParse({ chat: { provider: "custom", model: "m", baseUrl: "https://llm.example/v1" } }).success);
    // Unknown provider.
    assert.equal(settingsPatch.safeParse({ chat: { provider: "mistral", model: "m" } }).success, false);
    // Keys are never part of the setting, under any name.
    assert.equal(settingsPatch.safeParse({ chat: { provider: "openai", model: "m", apiKey: "sk-test" } }).success, false);
    assert.equal(settingsPatch.safeParse({ chat: { provider: "openai", model: "m", key: "sk-test" } }).success, false);
    assert.equal(settingsPatch.safeParse({ openaiApiKey: "sk-test" }).success, false);
    // A named cloud can't be pointed at another address (its key would follow).
    assert.equal(settingsPatch.safeParse({ chat: { provider: "openai", model: "m", baseUrl: "https://evil.example/v1" } }).success, false);
    // Compat providers need a model; custom needs an address; addresses are http(s) without credentials.
    assert.equal(settingsPatch.safeParse({ chat: { provider: "ollama" } }).success, false);
    assert.equal(settingsPatch.safeParse({ chat: { provider: "custom", model: "m" } }).success, false);
    assert.equal(settingsPatch.safeParse({ chat: { provider: "custom", model: "m", baseUrl: "file:///etc/passwd" } }).success, false);
    assert.equal(settingsPatch.safeParse({ chat: { provider: "custom", model: "m", baseUrl: "https://u:p@llm.example/v1" } }).success, false);
  });

  it("keep speaking replies and the reply language as owner choices, defaulting to on and follow-my-message", () => {
    const store = createSettingsStore(new DatabaseSync(":memory:"), {});
    assert.deepEqual(store.resolve().speakReplies, { value: true, source: "default" });
    assert.deepEqual(store.resolve().replyLanguage, { value: "auto", source: "default" });
    assert.deepEqual(store.apply({ speakReplies: false, replyLanguage: "jp" }), ["speakReplies", "replyLanguage"]);
    assert.deepEqual(store.resolve().speakReplies, { value: false, source: "owner" });
    assert.deepEqual(store.resolve().replyLanguage, { value: "jp", source: "owner" });
    assert.deepEqual(store.apply({ speakReplies: false }), []);
    assert.deepEqual(store.apply({ speakReplies: null, replyLanguage: null }), ["speakReplies", "replyLanguage"]);
    assert.deepEqual(store.resolve().speakReplies, { value: true, source: "default" });
    assert.equal(settingsPatch.safeParse({ speakReplies: "yes" }).success, false);
    assert.equal(settingsPatch.safeParse({ replyLanguage: "fr" }).success, false);
  });

  it("start new chats in Japanese only when the house language is Japanese", () => {
    assert.equal(newThreadLocale("jp"), "jp");
    assert.equal(newThreadLocale("en"), "en");
    assert.equal(newThreadLocale("auto"), "en");
  });
});

// Owner's plan r9: one switch turns her control of apps and windows off; the hub's NEF_BRIDGES=0 wins.
describe("app and window control", () => {
  it("is on by default, set by any app, and kept off by NEF_BRIDGES=0", () => {
    const store = createSettingsStore(new DatabaseSync(":memory:"), {});
    assert.deepEqual(store.resolve().bridges, { value: "on", source: "default" });
    assert.deepEqual(store.apply({ bridges: "off" }), ["bridges"]);
    assert.deepEqual(store.resolve().bridges, { value: "off", source: "owner" });
    assert.equal(settingsPatch.safeParse({ bridges: "maybe" }).success, false);
    const killed = createSettingsStore(new DatabaseSync(":memory:"), { bridges: "0" });
    killed.apply({ bridges: "on" });
    assert.deepEqual(killed.resolve().bridges, { value: "off", source: "env" });
  });
});

describe("connectors master switch", () => {
  it("is on by default, set by any app, kept off by NEF_CONNECTORS=0, and read from the environment", () => {
    const store = createSettingsStore(new DatabaseSync(":memory:"), {});
    assert.deepEqual(store.resolve().connectors, { value: "on", source: "default" });
    assert.deepEqual(store.apply({ connectors: "off" }), ["connectors"]);
    assert.deepEqual(store.resolve().connectors, { value: "off", source: "owner" });
    assert.equal(settingsPatch.safeParse({ connectors: "maybe" }).success, false);
    const killed = createSettingsStore(new DatabaseSync(":memory:"), { connectors: "0" });
    killed.apply({ connectors: "on" });
    assert.deepEqual(killed.resolve().connectors, { value: "off", source: "env" });
    assert.equal(settingsEnvFrom({ NEF_CONNECTORS: "0" }).connectors, "0");
  });

  it("bound the voice clip cache: 512 MB by default, whole MB between 32 and 8192", () => {
    const store = createSettingsStore(new DatabaseSync(":memory:"), {});
    assert.deepEqual(store.resolve().voiceCacheMB, { value: 512, source: "default" });
    assert.deepEqual(store.apply(settingsPatch.parse({ voiceCacheMB: 1024 })), ["voiceCacheMB"]);
    assert.deepEqual(store.resolve().voiceCacheMB, { value: 1024, source: "owner" });
    for (const bad of [8, 9000, 100.5, "256"]) assert.equal(settingsPatch.safeParse({ voiceCacheMB: bad }).success, false);
    assert.deepEqual(store.apply({ voiceCacheMB: null }), ["voiceCacheMB"]);
    assert.equal(store.resolve().voiceCacheMB.value, 512);
  });
});
