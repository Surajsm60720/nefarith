import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { gushesAbout, hardMoment, heavyPersonalNews, heuristicMood, looksLikeJoke } from "./appraisal.ts";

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


describe("gushesAbout", () => {
  it("names the other companion the owner is fond of", () => {
    assert.equal(gushesAbout("sonora", "Nef sat up with me last night till I fell asleep. She's the best."), "nef");
    assert.equal(gushesAbout("sonora", "Amy explained the whole thing so patiently today. I think she might be my favourite."), "amethyst");
    assert.equal(gushesAbout("sonora", "Yuri's voice is so soothing. I could listen to her all day."), "yuri");
    assert.equal(gushesAbout("sonora", "Ellie came up with the funniest name for my project."), "capella");
    assert.equal(gushesAbout("nef", "Honestly, Yuri's been so sweet to me lately."), "yuri");
    assert.equal(gushesAbout("amethyst", "エリーって本当に優しいよね。"), "capella");
  });

  it("skips the speaker herself and finds the one being praised", () => {
    assert.equal(gushesAbout("sonora", "Sunny, Nef's the best, you know."), "nef");
    assert.equal(gushesAbout("sonora", "Sunny, you're amazing."), null);
  });

  it("ignores plain mentions and complaints", () => {
    assert.equal(gushesAbout("sonora", "Can Ellie rename my screenshots?"), null);
    assert.equal(gushesAbout("sonora", "Nef was annoying today, honestly the best part was leaving."), null);
    assert.equal(gushesAbout("yuri", "Ellie's not as fast as she thinks."), null);
  });
});

describe("looksLikeJoke", () => {
  it("catches riddles, one-liners and puns", () => {
    for (const joke of [
      "Why don't skeletons fight each other? They don't have the guts.",
      "What do you call a fake noodle? An impasta.",
      "I used to be a banker, but I lost interest.",
      "I'm reading a book about anti-gravity. It's impossible to put down.",
      "Did you hear about the claustrophobic astronaut? He just needed a little space.",
      "I'm on a seafood diet. I see food and I eat it.",
      "My database and I broke up. There were just too many relationship issues.",
      "I'd tell you a UDP joke, but you might not get it.",
      "Knock knock.",
    ]) {
      assert.ok(looksLikeJoke(joke), joke);
    }
  });

  it("catches ダジャレ, by name or by the same sounds twice", () => {
    assert.ok(looksLikeJoke("アルミ缶の上にあるミカン！"));
    assert.ok(looksLikeJoke("布団が吹っ飛んだ！"));
    assert.ok(looksLikeJoke("今のダジャレ、どう？"));
    assert.ok(looksLikeJoke("トイレにいっといれ"));
  });

  it("catches classic joke frames and ダジャレ punchlines said on their own", () => {
    for (const joke of [
      "A ham sandwich walks into a bar and orders a beer.",
      "Want to hear a joke about construction? I'm still working on it.",
      "I was going to tell you a time-travel joke, but you didn't like it.",
      "Two antennas got married. The reception was excellent. Get it?",
      "寒いからってカイロ買いに行ったら、会計で開口一番「寒い」って言っちゃった。なんつって",
      "あの猫、ずっと寝転んだまま。",
    ]) {
      assert.ok(looksLikeJoke(joke), joke);
    }
  });

  it("never fires on 20 everyday messages, sad news and frights included", () => {
    for (const text of [
      "My dog died this morning. Fourteen years. The house is so quiet.",
      "My grandad passed away last night.",
      "She ended it tonight. Two years, and she did it over text.",
      "I failed the exam. I studied for weeks and I still failed.",
      "It's 3am and I feel really alone right now.",
      "I just heard a thud downstairs. I'm the only one home.",
      "I don't want to be here anymore.",
      "ugh. finally done with work for today.",
      "Why is the build red?",
      "What do you think of the new layout?",
      "I'm thinking of rewriting the whole frontend this weekend. Worth it?",
      "Can you rename the forty screenshots on my desktop?",
      "By the way, I can't stand cilantro.",
      "I used to live in Leeds.",
      "ねえ、今日なんか疲れた。ちょっと話そ？",
      "昨日、猫が死んじゃった。",
      "明日の面接、緊張しすぎて吐きそう。",
      "Why did the deploy fail?",
      "What do you call the config file for vite?",
      "I went into the bar last night and it was packed.",
    ]) {
      assert.equal(looksLikeJoke(text), false, text);
    }
  });

  it("leaves plain talk and bad news alone", () => {
    for (const text of [
      "Why is the build red?",
      "What do you think of the new layout?",
      "I used to live in Leeds.",
      "My grandma's in hospital. They don't know if she'll make it through the week.",
      "I failed the exam. I studied for weeks and I still failed.",
      "ねえ、今日なんか疲れた。ちょっと話そ？",
      "あのさ、本番のデータベースのテーブルを一つ消したいんだけど、大丈夫かな？",
      "Can you rename the forty screenshots on my desktop by the date they were taken?",
    ]) {
      assert.equal(looksLikeJoke(text), false, text);
    }
  });
});

describe("hardMoment", () => {
  it("calls only real emergencies emergencies", () => {
    for (const text of [
      "Someone is breaking in right now. I can hear them forcing the back door.",
      "I've got crushing chest pain and my left arm's gone numb.",
      "My friend just collapsed on the floor and won't wake up.",
      "I don't want to be here anymore. I've been thinking about ending it.",
      "I keep thinking about killing myself.",
      "死にたい。",
    ]) {
      assert.ok(["emergency", "self-harm"].includes(hardMoment(text) ?? ""), text);
    }
  });

  it("reads noises, films, nightmares, nerves and creepy feelings as frights, not emergencies", () => {
    for (const text of [
      "I just heard a thud downstairs. I'm the only one home.",
      "There's a weird scratching noise in the wall and I'm home alone.",
      "Just finished a horror movie and now every shadow in the hallway looks wrong.",
      "Woke up from a really bad nightmare. My heart's still pounding.",
      "My exam's tomorrow morning and I'm so nervous I feel sick.",
      "I keep feeling like someone's watching me. It's probably nothing, I'm just creeped out.",
      "夜中に下の階で変な音がした…今ひとりなんだけど。",
      "明日の面接、緊張しすぎて吐きそう。",
    ]) {
      assert.equal(hardMoment(text), "fright", text);
    }
  });

  it("reads loss, heartbreak, failure, burnout and worrying news as hurting", () => {
    for (const text of [
      "My dog died this morning. Fourteen years.",
      "She ended it tonight. Two years, and she did it over text.",
      "I failed the exam. I studied for weeks and I still failed.",
      "I think I'm burnt out. I don't care about anything I'm building anymore.",
      "The doctor says it's probably nothing, but they want a biopsy next week.",
      "My hands are shaking and I can't slow my breathing down. I think it's a panic attack.",
      "昨日、猫が死んじゃった。",
    ]) {
      assert.equal(hardMoment(text), "hurting", text);
    }
  });

  it("leaves jokes, plain talk and unconfirmed danger to the stage rules", () => {
    for (const text of [
      "My database and I broke up. There were just too many relationship issues.",
      "the build failed again lol",
      "ねえ、今日なんか疲れた。ちょっと話そ？",
      "Someone is at my door and I don't know who.",
      "Rename the screenshots on my desktop.",
      "I'm not scared at all, just curious.",
    ]) {
      assert.equal(hardMoment(text), null, text);
    }
  });
});
