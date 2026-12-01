import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { heuristicMood } from "./appraisal.ts";

describe("heuristicMood", () => {
  it("laughs at a corny joke, louder for Sunny, drier for Nef", () => {
    const joke = "What do you call a bear with no teeth? A gummy bear.";
    assert.equal(heuristicMood("yuri", joke).mood, "laughing");
    assert.ok(heuristicMood("sonora", joke).intensity > heuristicMood("nef", joke).intensity);
    assert.equal(heuristicMood("capella", "Why don't skeletons fight each other? They don't have the guts.").mood, "laughing");
    assert.equal(heuristicMood("nef", "Why is the build red?").mood, "neutral", "a plain question is not a joke");
  });

  it("meets a romantic line with affection in each companion's way", () => {
    const line = "You look really cute when you're concentrating, you know.";
    assert.equal(heuristicMood("capella", line).mood, "tsundere");
    assert.equal(heuristicMood("amethyst", line).mood, "flustered");
    assert.equal(heuristicMood("sonora", "Go on a date with me?").mood, "happy");
    for (const id of ["nef", "yuri", "capella", "amethyst", "sonora"]) {
      assert.notEqual(heuristicMood(id, line).mood, "neutral", id);
      assert.notEqual(heuristicMood(id, line).mood, "angry", id);
    }
  });

  it("keeps tsundere for Ellie only", () => {
    const praise = "You're honestly the most reliable person I know.";
    assert.equal(heuristicMood("capella", praise).mood, "tsundere");
    for (const id of ["nef", "yuri", "amethyst", "sonora"]) assert.notEqual(heuristicMood(id, praise).mood, "tsundere");
  });

  it("gets jealous when the owner is fond of another companion, not of herself", () => {
    const fond = "Sunny sorted my whole to-do list in ten minutes today. She's so fast, I love her.";
    const ellie = heuristicMood("capella", fond);
    assert.equal(ellie.mood, "jealous");
    assert.ok(ellie.intensity >= 0.6, "Sunny is Ellie's rival");
    assert.notEqual(heuristicMood("sonora", fond).mood, "jealous");
  });

  it("reads fear, grief and sadness", () => {
    assert.equal(heuristicMood("nef", "There's a weird scratching noise in the wall and I'm home alone.").mood, "scared");
    assert.equal(heuristicMood("nef", "My grandma's in hospital.").mood, "heartbroken");
    assert.equal(heuristicMood("yuri", "I don't really feel like doing anything. Everything feels grey.").mood, "whisper");
  });

  it("stays neutral for plain jobs and empty input", () => {
    assert.equal(heuristicMood("capella", "Rename the twelve invoice PDFs in Downloads by date.").mood, "neutral");
    assert.equal(heuristicMood("nef", "   ").mood, "neutral");
  });
});
