import { createAnthropic, createTranslator, type Translate } from "./anthropic.ts";
import type { Config } from "./config.ts";
import { createOpenAICompat, type CompatTarget } from "./openai-compat.ts";
import type { ChatChoice, ChatProvider } from "./settings.ts";

/**
 * The chat backend the turns run on, picked by the `chat` shared setting and
 * switched at runtime without a restart (like `createSwitchableVoice`). Keys
 * come only from the environment; the setting never holds one.
 */

type CompatProvider = Exclude<ChatProvider, "anthropic">;

const COMPAT: Record<CompatProvider, { baseUrl: string; keyEnv: string | null; keyOptional?: boolean }> = {
  openai: { baseUrl: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY" },
  gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyEnv: "GEMINI_API_KEY" },
  ollama: { baseUrl: "http://127.0.0.1:11434/v1", keyEnv: null },
  lmstudio: { baseUrl: "http://127.0.0.1:1234/v1", keyEnv: null },
  custom: { baseUrl: "", keyEnv: "NEF_CUSTOM_LLM_KEY", keyOptional: true },
};

/** Ollama's OpenAI API lives under /v1; an address given as just the server gets it added. */
function normalBaseUrl(provider: CompatProvider, baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (provider === "ollama" && !/\/v1$/.test(trimmed)) {
    try {
      if (new URL(trimmed).pathname.replace(/\/+$/, "") === "") return `${trimmed}/v1`;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

/** Where a compat choice goes and with which key. The named clouds ignore any address. */
export function compatTarget(choice: ChatChoice & { provider: CompatProvider }, env: NodeJS.ProcessEnv = process.env): CompatTarget {
  const spec = COMPAT[choice.provider];
  const addressable = choice.provider === "ollama" || choice.provider === "lmstudio" || choice.provider === "custom";
  const baseUrl = normalBaseUrl(choice.provider, (addressable && choice.baseUrl) || spec.baseUrl);
  let apiKey = spec.keyEnv ? (env[spec.keyEnv]?.trim() ?? "") : "";
  // The custom key goes only to the address the machine itself pinned (NEF_CUSTOM_LLM_BASE_URL): the
  // address in the shared setting can be changed from any device on the network, the key's home can't.
  if (choice.provider === "custom") {
    const pinned = env.NEF_CUSTOM_LLM_BASE_URL?.trim();
    if (!pinned || normalBaseUrl("custom", pinned) !== baseUrl) apiKey = "";
  }
  const model = choice.model ?? "";
  return {
    provider: choice.provider,
    baseUrl,
    apiKey,
    keyEnv: spec.keyOptional ? null : spec.keyEnv,
    modelFast: model,
    // One model for both tiers unless a deeper one is set.
    modelDeep: choice.deepModel ?? model,
  };
}

export type ChatClient = ReturnType<typeof createAnthropic> & {
  /** Who answers ("anthropic", "ollama", …), for the usage log. */
  readonly provider?: string;
  /** The model a reply on this tier runs on. */
  modelFor?(deep: boolean): string;
  /** Short calls (glosses, reminder wording) through the same backend. */
  translate?: Translate;
};

type Built = { client: ChatClient; describe: ChatDescription };
export type ChatDescription = { provider: ChatProvider; model: string; deepModel: string; baseUrl: string | null };

function build(cfg: Config, choice: ChatChoice, env: NodeJS.ProcessEnv, anthropicTranslate: () => Translate): Built {
  if (choice.provider === "anthropic") {
    // Same config object unless the owner picked other models, so what's sent stays byte-identical.
    const modelFast = choice.model ?? cfg.modelFast;
    const modelDeep = choice.deepModel ?? cfg.modelDeep;
    const tierCfg = modelFast === cfg.modelFast && modelDeep === cfg.modelDeep ? cfg : { ...cfg, modelFast, modelDeep };
    const client = createAnthropic(tierCfg);
    return {
      client: {
        ...client,
        provider: "anthropic",
        modelFor: (deep: boolean) => (deep ? tierCfg.modelDeep : tierCfg.modelFast),
        translate: anthropicTranslate(),
      },
      describe: { provider: "anthropic", model: modelFast, deepModel: modelDeep, baseUrl: null },
    };
  }
  const target = compatTarget(choice as ChatChoice & { provider: CompatProvider }, env);
  return {
    client: createOpenAICompat(target),
    describe: { provider: target.provider, model: target.modelFast, deepModel: target.modelDeep, baseUrl: target.baseUrl },
  };
}

export function createSwitchableChat(cfg: Config, choice: ChatChoice, env: NodeJS.ProcessEnv = process.env) {
  let anthropicTranslator: Translate | null = null;
  const anthropicTranslate = () => (anthropicTranslator ??= createTranslator(cfg));
  let currentChoice = choice;
  let current = build(cfg, choice, env, anthropicTranslate);

  const translate: Translate = (args) => current.client.translate!(args);

  return {
    get provider() {
      return current.client.provider ?? "anthropic";
    },
    modelFor(deep: boolean) {
      return current.client.modelFor?.(deep) ?? (deep ? cfg.modelDeep : cfg.modelFast);
    },
    /** Follows the active backend: Anthropic's translator, or the compat model. */
    translate,
    health: () => current.client.health(),
    streamReply: (args: Parameters<ChatClient["streamReply"]>[0]) => current.client.streamReply(args),
    /** What's active, for /api/health. Never a key. */
    describe: (): ChatDescription => current.describe,
    /** Switch for the next turn; a turn already streaming finishes on the old backend. */
    use(next: ChatChoice) {
      if (JSON.stringify(next) === JSON.stringify(currentChoice)) return;
      currentChoice = next;
      current = build(cfg, next, env, anthropicTranslate);
    },
  };
}

export type SwitchableChat = ReturnType<typeof createSwitchableChat>;
