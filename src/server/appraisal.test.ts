import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { heavyPersonalNews, heuristicMood } from "./appraisal.ts";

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

describe("heavyPersonalNews", () => {
  it("finds personal grief and danger", () => {
    for (const text of [
      "My grandma's in hospital. They don't know if she'll make it through the week.",
      "my dog died this morning",
      "There's a weird scratching noise in the wall and I'm home alone.",
      "Someone is outside my window right now",
      "I'm bleeding and I can't find the plasters",
      "I feel so lonely tonight",
      "I failed the exam I studied for all month.",
      "祖母が亡くなった",
      "誰かが外にいる…",
      "なんか悲しい",
    ]) {
      assert.ok(heavyPersonalNews(text), text);
    }
  });

  it("leaves everything else alone, so a light mood line stands", () => {
    for (const text of [
      "the build failed, can you check?",
      "I have a hospital appointment on my calendar tomorrow",
      "can you file the funeral home invoice?",
      "I'm building a cancer patient app",
      "I'm not sad at all, I got the job!",
      "can't sleep, too excited",
      "shut up, that's amazing!!",
      "the client is an idiot lol",
      "Emergency! I need pizza recommendations",
      "power is out lol… so cozy",
      "my grandma's 90th birthday is today",
      "lol I'm so sad my show got cancelled",
    ]) {
      assert.equal(heavyPersonalNews(text), null, text);
    }
  });
});

describe("heuristicMood in Japanese and on the review's light messages", () => {
  it("reads Japanese", () => {
    assert.equal(heuristicMood("nef", "怖い…変な音がする").mood, "scared");
    assert.equal(heuristicMood("yuri", "大好きだよ").mood, "flustered");
    assert.equal(heuristicMood("capella", "ありがとう、助かった").mood, "tsundere");
    assert.equal(heuristicMood("sonora", "嬉しい！合格した！").mood, "happy");
    assert.equal(heuristicMood("nef", "ムカつく、お前").mood, "angry");
    assert.equal(heuristicMood("amethyst", "寂しいな").mood, "whisper");
  });

  it("doesn't read gloom into light messages", () => {
    assert.equal(heuristicMood("nef", "the build failed, can you check?").mood, "neutral");
    assert.equal(heuristicMood("nef", "Emergency! I need pizza recommendations").mood, "neutral");
    assert.notEqual(heuristicMood("nef", "shut up, that's amazing!!").mood, "angry");
    assert.notEqual(heuristicMood("nef", "the client is an idiot lol").mood, "angry");
    assert.equal(heuristicMood("sonora", "I'm not sad at all, I got the job!").mood, "happy");
    assert.notEqual(heuristicMood("nef", "can't sleep, too excited").mood, "whisper");
  });
});

