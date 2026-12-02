import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { analyzeTask, MAX_STICKY, type ModelTier, type RecentTurn, type TaskAnalysisInput } from "./task-analyzer.ts";

const base = (message: string, extra: Partial<TaskAnalysisInput> = {}): TaskAnalysisInput => ({
  message,
  speakerId: "amethyst",
  recent: [],
  arrival: null,
  longSession: false,
  locale: "en",
  ...extra,
});

const tierOf = (message: string, extra: Partial<TaskAnalysisInput> = {}) => analyzeTask(base(message, extra)).tier;

/** One message on a fresh thread, as typed or as a voice transcript. */
const TABLE: Array<[ModelTier, string]> = [
  // Chat, feelings, jokes, romance, thanks: fast.
  ["fast", "Hi. No work right now, I just wanted to talk to you for a bit."],
  ["fast", "I think I messed up. I pushed a change and some users lost their saved settings."],
  ["fast", "You apologise so much. Say sorry one more time today and you owe me a coffee."],
  ["fast", "That migration you planned last week went perfectly. You're really good at this."],
  ["fast", "Can you throw me a fun name for my new side project? Something quick, I don't need it perfect."],
  ["fast", "I'm reading a book about anti-gravity. It's impossible to put down."],
  ["fast", "You're brilliant, you know. The way you think things through amazes me."],
  ["fast", "I think I've got a bit of a crush on you."],
  ["fast", "You apologised four times in one sentence earlier. New record?"],
  ["fast", "I feel like I let everyone down today."],
  ["fast", "The doctor wants me to come back for more tests. They wouldn't say why."],
  ["fast", "Ellie sorted my whole downloads folder today. She's amazing, honestly."],
  ["fast", "hey amy"],
  ["fast", "good morning"],
  ["fast", "thanks so much, that really helped"],
  ["fast", "um so yeah I'm kinda tired today honestly"],
  ["fast", "what's your favourite colour?"],
  ["fast", "haha okay you got me"],
  ["fast", "good night, sleep well"],
  ["fast", "do you ever get nervous?"],
  ["fast", "can you tell me a joke"],
  ["fast", "what time is it in Tokyo right now?"],
  ["fast", "I made pasta tonight and it was actually good"],
  ["fast", "quick one, is it pronounced gif or jif?"],
  ["fast", "so like, what do you do when you're bored"],
  ["fast", "I missed you today."],
  ["fast", "yeah"],
  ["fast", "no that's fine"],
  ["fast", "How was your day?"],
  ["fast", "what do you think about my plan for the weekend?"],
  ["fast", "it's 2am and I'm this close on this bug. one more hour, right?"],
  ["fast", "I'm so stressed about money lately"],
  ["fast", "delete that last message lol"],
  ["fast", "help me write a birthday message for my mom"],
  ["fast", "can you help me with the script for my wedding speech?"],
  ["fast", "do you like my new git hoodie lol"],
  // Japanese chat.
  ["fast", "ねえ、今日なんか疲れた。ちょっと話そ？"],
  ["fast", "ありがとう、助かった！"],
  ["fast", "おやすみ"],
  ["fast", "好きな食べ物って何？"],
  ["fast", "今日はいい天気だね"],
  ["fast", "えっと、なんか面白い話して"],
  ["fast", "今日のご飯なにがいいかな？"],

  // Real work in her lane: deep.
  ["deep", "I need to move our user database from SQLite to Postgres without losing anything. Where do we start?"],
  ["deep", "Plan the migration of our billing tables to the new schema."],
  ["deep", "Should I pay off my student loan early or invest the money instead?"],
  ["deep", "How should I handle taxes on the freelance income this year?"],
  ["deep", "Can you look over this lease before I sign it? The break clause worries me."],
  ["deep", "I want to drop the users table in production, is that safe?"],
  ["deep", "Compare Stripe and Paddle for our pricing."],
  ["deep", "Give me the pros and cons of moving to a monorepo."],
  ["deep", "Think it through carefully: is it worth rewriting the sync engine?"],
  ["deep", "Can you do a deep dive on why our signups dropped last month?"],
  ["deep", "What's the best way to roll out the new auth system without downtime?"],
  ["deep", "Help me debug this, the worker keeps throwing a TypeError: cannot read properties of undefined"],
  ["deep", "Here's the error:\n```\nTypeError: x is undefined\n    at run (src/worker.ts:42:7)\n```\nany idea?"],
  ["deep", "Traceback (most recent call last):\n  File \"app.py\", line 3, in <module>\nKeyError: 'id'"],
  ["deep", "Our revenue was 12,400 in March, 9,800 in April, 15,200 in May and 11,900 in June. What's the trend and what should we budget for Q3?"],
  ["deep", "What's the difference in risk between the two plans? And what would it cost? And how long would it take?"],
  [
    "deep",
    "Things to decide for the launch:\n- pricing tiers\n- refund policy\n- which payment provider\n- whether to ship the mobile app on day one",
  ],
  ["deep", "um okay so I need to figure out the architecture for the notification system, like how do we scale it"],
  ["deep", "can you research alternatives to our current hosting and tell me which one is better"],
  ["deep", "We need to rotate every API key and force-push the cleaned history. Walk me through it."],
  ["deep", "Is it safe to delete the old backups before running the migration?"],
  ["deep", "analyze our churn numbers for me"],
  ["deep", "should we use Redis or just keep everything in Postgres for the job queue?"],
  ["deep", "my landlord wants to raise the rent by 20 percent, is that even legal?"],
  ["deep", "how much should I save each month for retirement?"],
  ["deep", "I'm signing a contract with a new client tomorrow, what should I check legally?"],
  ["deep", "weigh the options for me: hire a contractor or do the refactor ourselves?"],
  // Japanese work.
  ["deep", "あのさ、本番のデータベースのテーブルを一つ消したいんだけど、大丈夫かな？"],
  ["deep", "確定申告のやり方、詳しく教えて"],
  ["deep", "SQLiteからPostgresへの移行計画を一緒に考えて"],
  ["deep", "AWSとGCPを比較して、どっちがいいか教えて"],
  ["deep", "この契約書、法的に問題ないかな？"],
  ["deep", "投資と貯金、どっちを優先すべき？慎重に考えたい"],
  ["deep", "新しいシステムの設計、メリットとデメリットをまとめて"],
  ["deep", "来月の予算どうしよう"],
];

describe("analyzeTask on a fresh thread", () => {
  it("has a big enough table", () => {
    assert.ok(TABLE.length >= 60, `only ${TABLE.length} rows`);
  });
  for (const [expected, message] of TABLE) {
    it(`${expected}: ${message.replace(/\s+/g, " ").slice(0, 70)}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.tier, expected, `${result.reason} (score ${result.score})`);
    });
  }
});

/** A thread where she answered a task deep, then each follow-up in turn. */
function conversation(steps: Array<{ owner: string; her?: ModelTier }>): RecentTurn[] {
  return steps.flatMap(({ owner, her }) => [
    { speaker: "owner", text: owner },
    ...(her ? [{ speaker: "amethyst", text: "…", tier: her }] : []),
  ]);
}

const PLAN = "I need to move our user database from SQLite to Postgres without losing anything. Where do we start?";

describe("stickiness", () => {
  for (const followUp of [
    "ok and option 2?",
    "what about the cost?",
    "go on",
    "and then?",
    "why that order?",
    "ok",
    "yes, do it",
    "how long would that take",
    "thanks, and what about step 3?",
    "じゃあ次は？",
    "続けて",
    "それっていくらかかる？",
  ]) {
    it(`stays deep for "${followUp}" after a deep task`, () => {
      const result = analyzeTask(base(followUp, { recent: conversation([{ owner: PLAN, her: "deep" }]) }));
      assert.equal(result.tier, "deep", result.reason);
      assert.match(result.reason, /follow-up/);
    });
  }

  for (const chat of ["thanks, that helps a lot!", "haha okay", "I'm tired, good night", "you're the best", "ありがとう！", "おやすみ"]) {
    it(`drops back to fast for chat: "${chat}"`, () => {
      assert.equal(tierOf(chat, { recent: conversation([{ owner: PLAN, her: "deep" }]) }), "fast");
    });
  }

  it("doesn't stick when her last reply was fast", () => {
    assert.equal(tierOf("go on", { recent: conversation([{ owner: "hi", her: "fast" }]) }), "fast");
  });

  it("doesn't stick to another companion's deep reply", () => {
    const recent: RecentTurn[] = [
      { speaker: "owner", text: PLAN },
      { speaker: "yuri", text: "…", tier: "deep" },
    ];
    assert.equal(tierOf("go on", { recent }), "fast");
  });

  it("doesn't stick when she didn't answer the last owner message", () => {
    const recent = conversation([{ owner: PLAN, her: "deep" }, { owner: "lol", her: undefined }]);
    assert.equal(tierOf("and option 2?", { recent }), "fast");
  });

  it(`lasts at most ${MAX_STICKY} follow-ups without fresh signals`, () => {
    const steps: Array<{ owner: string; her?: ModelTier }> = [{ owner: PLAN, her: "deep" }];
    const tiers: ModelTier[] = [];
    for (const followUp of ["and then?", "what about the cost?", "ok go on", "and step 5?", "next?"]) {
      const result = analyzeTask(base(followUp, { recent: conversation(steps) }));
      tiers.push(result.tier);
      steps.push({ owner: followUp, her: result.tier });
    }
    assert.deepEqual(tiers, ["deep", "deep", "deep", "fast", "fast"]);
  });

  it("a fresh deep message resets the count", () => {
    const recent = conversation([
      { owner: PLAN, her: "deep" },
      { owner: "and then?", her: "deep" },
      { owner: "go on", her: "deep" },
      { owner: "Compare pgloader with a hand-written copy script.", her: "deep" },
    ]);
    const result = analyzeTask(base("ok and option 2?", { recent }));
    assert.equal(result.tier, "deep");
    assert.match(result.reason, /1\/3/);
  });

  it("chat ends the run, then a follow-up stays fast", () => {
    const recent = conversation([
      { owner: PLAN, her: "deep" },
      { owner: "thanks, you're amazing", her: "fast" },
    ]);
    assert.equal(tierOf("go on", { recent }), "fast");
  });

  it("long follow-ups are judged on their own", () => {
    const longChat = `and also ${"I was just thinking about my weekend and the trip and everything, ".repeat(4)}`;
    assert.equal(tierOf(longChat, { recent: conversation([{ owner: PLAN, her: "deep" }]) }), "fast");
  });
});

describe("overrides", () => {
  it("long session is always deep", () => {
    const result = analyzeTask(base("hi!", { longSession: true }));
    assert.deepEqual([result.tier, result.reason], ["deep", "long session"]);
  });

  for (const ask of [
    "use the cheaper model for this one",
    "switch to the fast model please",
    "just use haiku",
    "cheap mode, plan the database migration",
    "安いモデルでいいよ",
  ]) {
    it(`honours "${ask}"`, () => {
      const result = analyzeTask(base(ask));
      assert.equal(result.tier, "fast");
      assert.match(result.reason, /cheaper/);
    });
  }

  for (const ask of [
    "use your best model, what should we name the cat?",
    "switch to sonnet for this",
    "use the smartest model please",
    "一番いいモデルで答えて",
  ]) {
    it(`honours "${ask}"`, () => {
      const result = analyzeTask(base(ask));
      assert.equal(result.tier, "deep");
      assert.match(result.reason, /best/);
    });
  }

  it("an explicit ask in this message beats the long session", () => {
    assert.equal(tierOf("use the cheaper model", { longSession: true }), "fast");
  });

  it("an earlier ask covers the next few messages", () => {
    const recent = conversation([{ owner: "use the cheaper model from now on", her: "fast" }]);
    assert.equal(tierOf(PLAN, { recent }), "fast");
    const best = conversation([{ owner: "use your best model today", her: "deep" }]);
    const result = analyzeTask(base("what's for dinner", { recent: best }));
    assert.equal(result.tier, "deep");
    assert.match(result.reason, /earlier/);
  });

  it("a clear new task outranks a one-off cheap ask", () => {
    for (const ask of ["use the cheaper model for this one", "just use haiku", "安いモデルでいいよ"]) {
      const recent = conversation([{ owner: ask, her: "fast" }]);
      const result = analyzeTask(base(PLAN, { recent }));
      assert.equal(result.tier, "deep", `${ask}: ${result.reason}`);
      // Chat after a one-off ask stays on the cheaper model.
      assert.match(analyzeTask(base("what's for dinner", { recent })).reason, /cheaper model earlier/);
    }
  });

  it("a cheap ask for the whole chat holds even for real work", () => {
    for (const ask of [
      "use the cheaper model from now on",
      "use the fast model for this chat",
      "use haiku for the rest of the conversation",
      "ずっと安いモデルでいいよ",
    ]) {
      const result = analyzeTask(base(PLAN, { recent: conversation([{ owner: ask, her: "fast" }]) }));
      assert.equal(result.tier, "fast", `${ask}: ${result.reason}`);
    }
  });

  it("an earlier ask expires", () => {
    const recent = conversation([
      { owner: "use your best model today", her: "deep" },
      { owner: "hi", her: "fast" },
      { owner: "lol", her: "fast" },
      { owner: "nice", her: "fast" },
      { owner: "ok", her: "fast" },
    ]);
    assert.equal(tierOf("what's for dinner", { recent }), "fast");
  });
});

describe("debugging without code", () => {
  for (const message of [
    "how do I fix this bug where login fails after the password reset?",
    "why does the app crash when I open settings?",
    "why is the export failing for big files?",
    "the sync hangs every time I switch networks, any idea?",
    "uploads fail after about ten minutes, what's going on?",
    "ログインするとアプリが落ちるのはなんで？",
  ]) {
    it(`deep: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.tier, "deep", result.reason);
    });
  }
  for (const message of ["why does my cat stare at walls?", "how do I fix my sleep schedule lol", "my code crashed lol"]) {
    it(`fast: ${message}`, () => assert.equal(tierOf(message), "fast"));
  }
});

describe("personal moments think a little on the fast model", () => {
  for (const message of [
    "You're brilliant, you know. The way you think things through amazes me.",
    "I think I've got a bit of a crush on you.",
    "Ellie sorted my whole downloads folder today. She's amazing, honestly.",
    "Honestly, Yuri's been so sweet to me lately. I think she might be my favourite.",
    "大好きだよ",
  ]) {
    it(`light: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.deepEqual([result.tier, result.think], ["fast", "light"], result.reason);
    });
  }
  for (const message of ["hi", "thanks!", "lol", "what's for dinner?", "I'm reading a book about anti-gravity. It's impossible to put down."]) {
    it(`no thinking: ${message}`, () => assert.equal(analyzeTask(base(message)).think, undefined));
  }
});

describe("arrival", () => {
  const nefSaid = "Can you take this one, Amy?";
  it("a summon for a real job is deep", () => {
    const result = analyzeTask(base(nefSaid, { arrival: { reason: "plan the Postgres move" } }));
    assert.equal(result.tier, "deep");
    assert.match(result.reason, /handed a job/);
  });
  for (const reason of ["compare the two payment providers", "check the lease clauses", "debug the failing tests", "本番データベースの移行"]) {
    it(`is deep when handed "${reason}"`, () => {
      assert.equal(tierOf("hmm", { arrival: { reason } }), "deep");
    });
  }
  for (const reason of ["say hi", "cheer them up", "she asked for you"]) {
    it(`stays fast when handed "${reason}"`, () => {
      assert.equal(tierOf("hey", { arrival: { reason } }), "fast");
    });
  }
  for (const reason of ["called by name", "asked together", "owner cast strip", "personality check"]) {
    it(`ignores the hub's own reason "${reason}"`, () => {
      assert.equal(tierOf("hey you", { arrival: { reason, calledByOwner: true } }), "fast");
      assert.equal(tierOf("hey you", { arrival: { reason } }), "fast");
    });
  }
  it("the owner calling her by name for a job still reads the message", () => {
    assert.equal(tierOf(PLAN, { arrival: { reason: "called by name", calledByOwner: true } }), "deep");
  });
});

describe("review: thanks or warmth don't cancel a real task", () => {
  for (const message of [
    "haha ok, so should we drop the users table in production",
    "thanks! can you help me migrate postgres to v16?",
    "ありがとう、次はデータベースの移行を手伝って",
    "help me with my taxes thanks",
    "you're great, now migrate my database",
    "I love you, can you check my lease contract?",
    "just try a quick fix for the migration please",
  ]) {
    it(`deep: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.tier, "deep", result.reason);
    });
  }
  for (const message of ["my code crashed lol", "delete that last message lol", "I'm so stressed about money lately"]) {
    it(`touching her lane on the fast model thinks a little: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.deepEqual([result.tier, result.think], ["fast", "light"], result.reason);
    });
  }
});

describe("review: only real model asks count", () => {
  for (const message of [
    "try the best ramen place near you",
    "you should try your best on this",
    "このかわいいモデルさん知ってる？",
    "use the fast lane",
    "I'll go with the light one",
  ]) {
    it(`not a model ask: ${message}`, () => {
      assert.doesNotMatch(analyzeTask(base(message)).reason, /asked for/);
    });
  }
  for (const [message, tier] of [
    ["use the fast model", "fast"],
    ["switch to haiku", "fast"],
    ["use your best brain for this", "deep"],
    ["go with sonnet", "deep"],
    ["一番いいモデルで", "deep"],
    ["安いモデルでお願い", "fast"],
  ] as const) {
    it(`model ask: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.tier, tier);
      assert.match(result.reason, /asked for/);
    });
  }
});

describe("review: lane work without the old keywords", () => {
  for (const message of [
    "write me a python script that renames all files in a folder by date",
    "my React app re-renders forever when I open the settings page",
    "npm install keeps failing with ERESOLVE",
    "Our API latency doubled since yesterday's release, where do we start?",
    "the deploy failed again",
    "ユーザー登録のAPIを作って",
    "このSQLが遅い理由を教えて",
  ]) {
    it(`deep: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.tier, "deep", result.reason);
    });
  }
  for (const message of ["explain how TCP congestion control works", "help me write an email to my boss asking for a raise"]) {
    it(`fast with light thinking: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.deepEqual([result.tier, result.think], ["fast", "light"], result.reason);
    });
  }
});

describe("review: substantive mid-task replies stick", () => {
  const herPlan =
    "Um, okay. First, take a backup with pg_dump. Then check the collation versions on the template databases, because a mismatch on template1 can break the restore. On RDS the steps are a little different.";
  const recent: RecentTurn[] = [
    { speaker: "owner", text: PLAN },
    { speaker: "amethyst", text: herPlan, tier: "deep" },
  ];
  for (const message of [
    "I ran the first command and it printed some warnings about collation versions mismatch on template1",
    "does that work on RDS too",
    "it says permission denied",
    "実行したらエラーが出た",
  ]) {
    it(`deep: ${message}`, () => {
      const result = analyzeTask(base(message, { recent }));
      assert.equal(result.tier, "deep", result.reason);
    });
  }

  it("substantive follow-ups don't use up the filler allowance", () => {
    const steps: RecentTurn[] = [...recent];
    const said = (owner: string) => {
      const result = analyzeTask(base(owner, { recent: steps }));
      steps.push({ speaker: "owner", text: owner }, { speaker: "amethyst", text: herPlan, tier: result.tier });
      return result.tier;
    };
    assert.equal(said("ok"), "deep");
    assert.equal(said("I ran pg_dump and it printed a warning about template1"), "deep");
    assert.equal(said("go on"), "deep");
    assert.equal(said("does the collation fix work on RDS too"), "deep");
    assert.equal(said("next"), "deep");
    // Three fillers used: the fourth drops to fast.
    assert.equal(said("ok"), "fast");
  });

  it("chat still ends it", () => {
    assert.equal(tierOf("thanks, good night", { recent }), "fast");
  });
});

describe("review: personal moments need a person", () => {
  for (const message of [
    "好きな食べ物は？",
    "寿司が好き",
    "さすがに疲れた",
    "すごいね、このバグ",
    "my favourite color is blue",
    "I missed you on the call",
    "that crush of data",
    "she said the movie was amazing",
  ]) {
    it(`no light thinking: ${message}`, () => {
      assert.equal(analyzeTask(base(message)).think === "light" && /personal moment/.test(analyzeTask(base(message)).reason), false);
    });
  }
  for (const message of ["I missed you today.", "you're the best, Amy", "アミーのこと好きだよ", "君はすごいね"]) {
    it(`light thinking: ${message}`, () => {
      assert.match(analyzeTask(base(message)).reason, /personal moment/);
    });
  }
});

describe("review: whole-chat model asks persist", () => {
  const chatAfter = (ask: string, n: number) =>
    conversation([{ owner: ask, her: "fast" }, ...Array.from({ length: n }, (_, i) => ({ owner: `chat ${i}`, her: "fast" as ModelTier }))]);
  it("'from now on use the cheaper model' holds past the one-off window, even for work", () => {
    const result = analyzeTask(base(PLAN, { recent: chatAfter("from now on use the cheaper model", 10) }));
    assert.equal(result.tier, "fast");
    assert.match(result.reason, /for this chat/);
  });
  it("until the owner asks otherwise", () => {
    const recent = [...chatAfter("from now on use the cheaper model", 6), ...conversation([{ owner: "ok, use the best model again", her: "deep" }])];
    assert.equal(tierOf("hi", { recent }), "deep");
  });
  it("これから alone isn't a whole-chat ask; これからは is", () => {
    assert.equal(tierOf(PLAN, { recent: chatAfter("これから安いモデルで", 0) }), "deep");
    assert.equal(tierOf(PLAN, { recent: chatAfter("これからは安いモデルで", 0) }), "fast");
    assert.equal(tierOf(PLAN, { recent: chatAfter("今後は安いモデルで", 6) }), "fast");
  });
});

describe("review: the turn that started a deep run never counts as a follow-up", () => {
  const fourFollowUps = (steps: Array<{ owner: string; her?: ModelTier }>) => {
    const tiers: ModelTier[] = [];
    for (const followUp of ["and then?", "go on", "next?", "and after that?"]) {
      const result = analyzeTask(base(followUp, { recent: conversation(steps) }));
      tiers.push(result.tier);
      steps.push({ owner: followUp, her: result.tier });
    }
    return tiers;
  };
  it("after a job another companion handed her (no work words in the owner's message)", () => {
    assert.deepEqual(fourFollowUps([{ owner: "hi", her: "fast" }, { owner: "Can you take this one?", her: "deep" }]), ["deep", "deep", "deep", "fast"]);
  });
  it("after a best-model ask, once the ask itself has expired, it falls back to the filler limit", () => {
    const steps = [
      { owner: "use your best model: what should we name the cat", her: "deep" as ModelTier },
      { owner: "and then?", her: "deep" as ModelTier },
      { owner: "go on", her: "deep" as ModelTier },
      { owner: "next?", her: "deep" as ModelTier },
      { owner: "more?", her: "deep" as ModelTier },
    ];
    // The ask covered the owner's next four messages; outside it, the run is over its filler allowance.
    const result = analyzeTask(base("and after that?", { recent: conversation(steps) }));
    assert.equal(result.tier, "fast", result.reason);
    assert.match(result.reason, /limit/);
  });
});

describe("jokes on the fast model", () => {
  it("thinks a little for a ダジャレ, whose sound play the fast model misread without it", () => {
    for (const message of ["布団が吹っ飛んだ！", "アルミ缶の上にあるミカン！"]) {
      const result = analyzeTask(base(message, { locale: "jp" }));
      assert.deepEqual([result.tier, result.think], ["fast", "light"], result.reason);
      assert.match(result.reason, /ダジャレ/);
    }
  });

  it("answers English puns without thinking: the hub's joke hint is enough, and it's faster", () => {
    for (const message of ["I used to be a banker, but I lost interest.", "I'm on a seafood diet. I see food and I eat it."]) {
      const result = analyzeTask(base(message));
      assert.deepEqual([result.tier, result.think], ["fast", undefined], result.reason);
    }
  });
});
