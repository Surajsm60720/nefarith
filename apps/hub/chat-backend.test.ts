import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { compatTarget, createSwitchableChat } from "./chat-backend.ts";
import { loadConfig } from "./config.ts";

describe("chat backend", () => {
  it("takes keys from the environment and default addresses per provider", () => {
    const env = { OPENAI_API_KEY: "test-openai", GEMINI_API_KEY: "test-gemini", NEF_CUSTOM_LLM_KEY: "test-custom", NEF_CUSTOM_LLM_BASE_URL: "https://llm.example/v1" };
    assert.deepEqual(compatTarget({ provider: "openai", model: "gpt-5.5" }, env), {
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "test-openai",
      keyEnv: "OPENAI_API_KEY",
      modelFast: "gpt-5.5",
      modelDeep: "gpt-5.5",
    });
    assert.equal(compatTarget({ provider: "gemini", model: "g" }, env).baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
    assert.equal(compatTarget({ provider: "openrouter", model: "o" }, {}).keyEnv, "OPENROUTER_API_KEY");
    const ollama = compatTarget({ provider: "ollama", model: "qwen3:8b", deepModel: "qwen3:32b" }, env);
    assert.deepEqual([ollama.baseUrl, ollama.apiKey, ollama.keyEnv, ollama.modelDeep], ["http://127.0.0.1:11434/v1", "", null, "qwen3:32b"]);
    // An Ollama address given as just the server gets /v1.
    assert.equal(compatTarget({ provider: "ollama", model: "q", baseUrl: "http://studio.local:11434" }, env).baseUrl, "http://studio.local:11434/v1");
    assert.equal(compatTarget({ provider: "lmstudio", model: "q" }, env).baseUrl, "http://127.0.0.1:1234/v1");
    const custom = compatTarget({ provider: "custom", model: "m", baseUrl: "https://llm.example/v1/" }, env);
    assert.deepEqual([custom.baseUrl, custom.apiKey, custom.keyEnv], ["https://llm.example/v1", "test-custom", null]);
    // A named cloud ignores any address, so its key only goes to its own server.
    assert.equal(compatTarget({ provider: "openai", model: "m", baseUrl: "https://evil.example" }, env).baseUrl, "https://api.openai.com/v1");
  });

  it("switches backend for the next turn and describes it without a key", async () => {
    const cfg = { ...loadConfig(), anthropicApiKey: "" };
    const chat = createSwitchableChat(cfg, { provider: "anthropic" }, {});
    assert.equal(chat.provider, "anthropic");
    assert.equal(chat.modelFor(false), cfg.modelFast);
    assert.equal(chat.modelFor(true), cfg.modelDeep);
    assert.deepEqual(await chat.health(), { ok: false, detail: "ANTHROPIC_API_KEY is not set" });
    chat.use({ provider: "openai", model: "gpt-5.5" });
    assert.equal(chat.provider, "openai");
    assert.equal(chat.modelFor(true), "gpt-5.5");
    assert.deepEqual(chat.describe(), { provider: "openai", model: "gpt-5.5", deepModel: "gpt-5.5", baseUrl: "https://api.openai.com/v1" });
    assert.deepEqual(await chat.health(), { ok: false, detail: "OPENAI_API_KEY is not set" });
    chat.use({ provider: "anthropic", model: "claude-opus-5-5" });
    assert.equal(chat.modelFor(false), "claude-opus-5-5");
    assert.equal(chat.modelFor(true), cfg.modelDeep);
  });
  it("sends the custom key only to the address pinned on the machine", () => {
    const env = { NEF_CUSTOM_LLM_KEY: "secret", NEF_CUSTOM_LLM_BASE_URL: "http://studio.local:8000/v1/" };
    assert.equal(compatTarget({ provider: "custom", model: "m", baseUrl: "http://studio.local:8000/v1" }, env).apiKey, "secret");
    assert.equal(compatTarget({ provider: "custom", model: "m", baseUrl: "https://attacker.example/v1" }, env).apiKey, "");
    assert.equal(compatTarget({ provider: "custom", model: "m", baseUrl: "http://studio.local:8000/v1" }, { NEF_CUSTOM_LLM_KEY: "secret" }).apiKey, "");
  });
});
