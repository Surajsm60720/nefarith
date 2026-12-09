import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { analyzeTask, asksForModel, type TaskAnalysisInput } from "./task-analyzer.ts";

/** "work": full thinking on the one model; "chat": no thinking or a little. Nothing picks another model. */
type Kind = "work" | "chat";

const base = (message: string, extra: Partial<TaskAnalysisInput> = {}): TaskAnalysisInput => ({
  message,
  arrival: null,
  locale: "en",
  ...extra,
});

const isJp = (text: string) => /[\u3040-\u30ff]/.test(text);
const kindOf = (message: string, extra: Partial<TaskAnalysisInput> = {}): Kind => (analyzeTask(base(message, extra)).think === "full" ? "work" : "chat");

/** One message on a fresh thread, as typed or as a voice transcript. */
const TABLE: Array<[Kind, string]> = [
  // Chat, feelings, jokes, romance, thanks: no full thinking.
  ["chat", "Hi. No work right now, I just wanted to talk to you for a bit."],
  ["chat", "I think I messed up. I pushed a change and some users lost their saved settings."],
  ["chat", "You apologise so much. Say sorry one more time today and you owe me a coffee."],
  ["chat", "That migration you planned last week went perfectly. You're really good at this."],
  ["chat", "Can you throw me a fun name for my new side project? Something quick, I don't need it perfect."],
  ["chat", "I'm reading a book about anti-gravity. It's impossible to put down."],
  ["chat", "You're brilliant, you know. The way you think things through amazes me."],
  ["chat", "I think I've got a bit of a crush on you."],
  ["chat", "You apologised four times in one sentence earlier. New record?"],
  ["chat", "I feel like I let everyone down today."],
  ["chat", "The doctor wants me to come back for more tests. They wouldn't say why."],
  ["chat", "Ellie sorted my whole downloads folder today. She's amazing, honestly."],
  ["chat", "hey amy"],
  ["chat", "good morning"],
  ["chat", "thanks so much, that really helped"],
  ["chat", "um so yeah I'm kinda tired today honestly"],
  ["chat", "what's your favourite colour?"],
  ["chat", "haha okay you got me"],
  ["chat", "good night, sleep well"],
  ["chat", "do you ever get nervous?"],
  ["chat", "can you tell me a joke"],
  ["chat", "what time is it in Tokyo right now?"],
  ["chat", "I made pasta tonight and it was actually good"],
  ["chat", "quick one, is it pronounced gif or jif?"],
  ["chat", "so like, what do you do when you're bored"],
  ["chat", "I missed you today."],
  ["chat", "yeah"],
  ["chat", "no that's fine"],
  ["chat", "How was your day?"],
  ["chat", "what do you think about my plan for the weekend?"],
  ["chat", "it's 2am and I'm this close on this bug. one more hour, right?"],
  ["chat", "I'm so stressed about money lately"],
  ["chat", "delete that last message lol"],
  ["chat", "help me write a birthday message for my mom"],
  ["chat", "can you help me with the script for my wedding speech?"],
  ["chat", "do you like my new git hoodie lol"],
  // Japanese chat.
  ["chat", "ねえ、今日なんか疲れた。ちょっと話そ？"],
  ["chat", "ありがとう、助かった！"],
  ["chat", "おやすみ"],
  ["chat", "好きな食べ物って何？"],
  ["chat", "今日はいい天気だね"],
  ["chat", "えっと、なんか面白い話して"],
  ["chat", "今日のご飯なにがいいかな？"],

  // Real work in her lane: full thinking.
  ["work", "I need to move our user database from SQLite to Postgres without losing anything. Where do we start?"],
  ["work", "Plan the migration of our billing tables to the new schema."],
  ["work", "Should I pay off my student loan early or invest the money instead?"],
  ["work", "How should I handle taxes on the freelance income this year?"],
  ["work", "Can you look over this lease before I sign it? The break clause worries me."],
  ["work", "I want to drop the users table in production, is that safe?"],
  ["work", "Compare Stripe and Paddle for our pricing."],
  ["work", "Give me the pros and cons of moving to a monorepo."],
  ["work", "Think it through carefully: is it worth rewriting the sync engine?"],
  ["work", "Can you do a deep dive on why our signups dropped last month?"],
  ["work", "What's the best way to roll out the new auth system without downtime?"],
  ["work", "Help me debug this, the worker keeps throwing a TypeError: cannot read properties of undefined"],
  ["work", "Here's the error:\n```\nTypeError: x is undefined\n    at run (src/worker.ts:42:7)\n```\nany idea?"],
  ["work", "Traceback (most recent call last):\n  File \"app.py\", line 3, in <module>\nKeyError: 'id'"],
  ["work", "Our revenue was 12,400 in March, 9,800 in April, 15,200 in May and 11,900 in June. What's the trend and what should we budget for Q3?"],
  ["work", "What's the difference in risk between the two plans? And what would it cost? And how long would it take?"],
  [
    "work",
    "Things to decide for the launch:\n- pricing tiers\n- refund policy\n- which payment provider\n- whether to ship the mobile app on day one",
  ],
  ["work", "um okay so I need to figure out the architecture for the notification system, like how do we scale it"],
  ["work", "can you research alternatives to our current hosting and tell me which one is better"],
  ["work", "We need to rotate every API key and force-push the cleaned history. Walk me through it."],
  ["work", "Is it safe to delete the old backups before running the migration?"],
  ["work", "analyze our churn numbers for me"],
  ["work", "should we use Redis or just keep everything in Postgres for the job queue?"],
  ["work", "my landlord wants to raise the rent by 20 percent, is that even legal?"],
  ["work", "how much should I save each month for retirement?"],
  ["work", "I'm signing a contract with a new client tomorrow, what should I check legally?"],
  ["work", "weigh the options for me: hire a contractor or do the refactor ourselves?"],
  // Japanese work.
  ["work", "あのさ、本番のデータベースのテーブルを一つ消したいんだけど、大丈夫かな？"],
  ["work", "確定申告のやり方、詳しく教えて"],
  ["work", "SQLiteからPostgresへの移行計画を一緒に考えて"],
  ["work", "AWSとGCPを比較して、どっちがいいか教えて"],
  ["work", "この契約書、法的に問題ないかな？"],
  ["work", "投資と貯金、どっちを優先すべき？慎重に考えたい"],
  ["work", "新しいシステムの設計、メリットとデメリットをまとめて"],
  ["work", "来月の予算どうしよう"],
];

describe("analyzeTask on a fresh thread", () => {
  it("has a big enough table", () => {
    assert.ok(TABLE.length >= 60, `only ${TABLE.length} rows`);
  });
  for (const [expected, message] of TABLE) {
    it(`${expected}: ${message.replace(/\s+/g, " ").slice(0, 70)}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.think === "full" ? "work" : "chat", expected, `${result.reason} (score ${result.score})`);
    });
  }
});

const PLAN = "I need to move our user database from SQLite to Postgres without losing anything. Where do we start?";

describe("model asks: one model, said plainly", () => {
  for (const ask of [
    "use your best model, what should we name the cat?",
    "switch to sonnet for this",
    "use opus for this one",
    "use the smartest model please",
    "use a bigger model",
    "一番いいモデルで答えて",
    "ソネットで答えて",
  ]) {
    it(`"${ask}": thinks fully and is flagged to say there is one model`, () => {
      const result = analyzeTask(base(ask));
      assert.equal(result.modelAsk, "best");
      assert.equal(result.think, "full");
      assert.match(result.reason, /one model/);
    });
  }
  for (const ask of ["use the cheaper model for this one", "switch to the fast model please", "just use haiku", "安いモデルでいいよ"]) {
    it(`"${ask}": flagged cheap, nothing else changes`, () => {
      const result = analyzeTask(base(ask));
      assert.equal(result.modelAsk, "cheap");
      assert.notEqual(result.think, "full");
    });
  }
  it("a cheap ask with real work still thinks fully on the one model", () => {
    const result = analyzeTask(base("cheap mode, plan the database migration"));
    assert.deepEqual([result.think, result.modelAsk], ["full", "cheap"]);
  });
  it("whichever is asked for last wins", () => {
    assert.equal(asksForModel("use the cheaper model, no wait, use your best model"), "best");
    assert.equal(asksForModel("use your best model, actually just use haiku"), "cheap");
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
    it(`work: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.think, "full", result.reason);
    });
  }
  for (const message of ["why does my cat stare at walls?", "how do I fix my sleep schedule lol", "my code crashed lol"]) {
    it(`chat: ${message}`, () => assert.equal(kindOf(message), "chat"));
  }
});

describe("personal moments think a little", () => {
  for (const message of [
    "You're brilliant, you know. The way you think things through amazes me.",
    "I think I've got a bit of a crush on you.",
    "Ellie sorted my whole downloads folder today. She's amazing, honestly.",
    "Honestly, Yuri's been so sweet to me lately. I think she might be my favourite.",
    "大好きだよ",
  ]) {
    it(`light: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.think, "light", result.reason);
    });
  }
  for (const message of ["hi", "thanks!", "lol", "what's for dinner?", "I'm reading a book about anti-gravity. It's impossible to put down."]) {
    it(`no thinking: ${message}`, () => assert.equal(analyzeTask(base(message)).think, undefined));
  }
});

describe("arrival", () => {
  const nefSaid = "Can you take this one, Amy?";
  it("a summon for a real job thinks fully", () => {
    const result = analyzeTask(base(nefSaid, { arrival: { reason: "plan the Postgres move" } }));
    assert.equal(result.think, "full");
    assert.match(result.reason, /handed a job/);
  });
  for (const reason of ["compare the two payment providers", "check the lease clauses", "debug the failing tests", "本番データベースの移行"]) {
    it(`thinks fully when handed "${reason}"`, () => {
      assert.equal(kindOf("hmm", { arrival: { reason } }), "work");
    });
  }
  for (const reason of ["say hi", "cheer them up", "she asked for you"]) {
    it(`stays chat when handed "${reason}"`, () => {
      assert.equal(kindOf("hey", { arrival: { reason } }), "chat");
    });
  }
  for (const reason of ["called by name", "asked together", "owner cast strip", "personality check"]) {
    it(`ignores the hub's own reason "${reason}"`, () => {
      assert.equal(kindOf("hey you", { arrival: { reason, calledByOwner: true } }), "chat");
      assert.equal(kindOf("hey you", { arrival: { reason } }), "chat");
    });
  }
  it("the owner calling her by name for a job still reads the message", () => {
    assert.equal(kindOf(PLAN, { arrival: { reason: "called by name", calledByOwner: true } }), "work");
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
    it(`work: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.think, "full", result.reason);
    });
  }
  for (const message of ["my code crashed lol", "delete that last message lol", "I'm so stressed about money lately"]) {
    it(`touching her lane thinks a little: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.think, "light", result.reason);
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
      assert.equal(analyzeTask(base(message)).modelAsk, undefined);
    });
  }
  for (const [message, ask] of [
    ["use the fast model", "cheap"],
    ["switch to haiku", "cheap"],
    ["use your best brain for this", "best"],
    ["go with sonnet", "best"],
    ["一番いいモデルで", "best"],
    ["安いモデルでお願い", "cheap"],
  ] as const) {
    it(`model ask: ${message}`, () => {
      assert.equal(analyzeTask(base(message)).modelAsk, ask);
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
    it(`work: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.think, "full", result.reason);
    });
  }
  for (const message of ["explain how TCP congestion control works", "help me write an email to my boss asking for a raise"]) {
    it(`light thinking: ${message}`, () => {
      const result = analyzeTask(base(message));
      assert.equal(result.think, "light", result.reason);
    });
  }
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

describe("jokes", () => {
  it("never think: light thinking took a ダジャレ from ~0.8 s to ~6 s before the first word", () => {
    for (const message of ["布団が吹っ飛んだ！", "アルミ缶の上にあるミカン！", "I used to be a banker, but I lost interest.", "I'm on a seafood diet. I see food and I eat it."]) {
      const result = analyzeTask(base(message, { locale: isJp(message) ? "jp" : "en" }));
      assert.equal(result.think, undefined, result.reason);
    }
  });
});
