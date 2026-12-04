import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createSettingsStore, settingsPatch } from "./settings.ts";

describe("shared settings", () => {
  it("resolve as owner > environment > default", () => {
    const store = createSettingsStore(new DatabaseSync(":memory:"), { speech: "kokoro" });
    assert.deepEqual(store.resolve().speech, { value: "kokoro", source: "env" });
    assert.deepEqual(store.resolve().appearance, { value: "system", source: "default" });
    assert.deepEqual(store.apply({ speech: "qwen", appearance: "dark" }), ["speech", "appearance"]);
    assert.deepEqual(store.resolve().speech, { value: "qwen", source: "owner" });
    // Setting the same value again changes nothing; null goes back to the environment.
    assert.deepEqual(store.apply({ speech: "qwen" }), []);
    assert.deepEqual(store.apply({ speech: null }), ["speech"]);
    assert.deepEqual(store.resolve().speech, { value: "kokoro", source: "env" });
    assert.deepEqual(createSettingsStore(new DatabaseSync(":memory:"), {}).resolve().speech, { value: "qwen", source: "default" });
  });

  it("accept only known keys and values: never keys or secrets", () => {
    assert.ok(settingsPatch.safeParse({ speech: "kokoro" }).success);
    assert.equal(settingsPatch.safeParse({ speech: "loud" }).success, false);
    assert.equal(settingsPatch.safeParse({ anthropicApiKey: "sk-ant-x" }).success, false);
  });

  it("resolve the chat backend: Anthropic with the configured tiers by default, owner choice once set", () => {
    const store = createSettingsStore(new DatabaseSync(":memory:"), { modelFast: "claude-haiku-5-5", modelDeep: "claude-sonnet-5-5" });
    assert.deepEqual(store.resolve().chat, {
      value: { provider: "anthropic", model: "claude-haiku-5-5", deepModel: "claude-sonnet-5-5" },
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
    assert.ok(settingsPatch.safeParse({ chat: { provider: "openai", model: "gpt-5.5", deepModel: "gpt-5.5-pro" } }).success);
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
});
