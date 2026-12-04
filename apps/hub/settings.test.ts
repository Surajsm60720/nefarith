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
});
