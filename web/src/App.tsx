import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  agentById,
  isCastAgentId,
  loadCastManifest,
  shortNameFor,
  type CastAgent,
  type CastAgentId,
  type CastManifest,
} from "./cast.ts";
import { LogsPanel } from "./LogsPanel.tsx";
import { MemoryPanel } from "./MemoryPanel.tsx";
import { emotionAt, type PacedSentence } from "./pace.ts";
import type { StageStatus } from "./VrmStage.tsx";

const VrmStage = lazy(async () => {
  const mod = await import("./VrmStage.tsx");
  return { default: mod.VrmStage };
});

type Role = "user" | "assistant";

type ChatMessage = {
  id: string;
  role: Role;
  content: string;
  emotion: string | null;
  model: string | null;
  sentences: PacedSentence[] | null;
  agent_id?: string | null;
  sample?: boolean;
};

type VoiceLocale = "en" | "jp";

type Thread = {
  id: string;
  title: string;
  long_session: number;
  active_agent_id?: string;
  voice_locale?: string;
};

type PresenceState = {
  state: "idle" | "thinking" | "speaking" | "sample";
  emotion: string;
  line: string;
  amp: number;
};

const SAMPLE: PacedSentence[] = [
  { emotion: "quiet", text: "I'm here." },
  { emotion: "default", text: "Ask in the box. The answer stays on the page." },
  { emotion: "bright", text: "Say that when you want to hear it." },
];

async function api(path: string, options?: RequestInit) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json", ...(options?.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const message = body && typeof body.error === "string" ? body.error : `Request failed (${res.status})`;
    throw new Error(message);
  }
  if (res.status === 204) return null;
  return res.json();
}

function readSentences(message: { sentences?: unknown }): PacedSentence[] {
  if (Array.isArray(message.sentences)) return message.sentences as PacedSentence[];
  if (typeof message.sentences === "string" && message.sentences) {
    try {
      const parsed = JSON.parse(message.sentences) as unknown;
      return Array.isArray(parsed) ? (parsed as PacedSentence[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export default function App() {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [activeId, setActiveId] = useState<string | null>(() => localStorage.getItem("nef.activeThread"));
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [title, setTitle] = useState("New chat");
  const [longSession, setLongSession] = useState(false);
  const [voiceLocale, setVoiceLocale] = useState<VoiceLocale>("en");
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("");
  const [statusError, setStatusError] = useState(false);
  const [health, setHealth] = useState("Checking…");
  const [healthOk, setHealthOk] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [railTab, setRailTab] = useState<"chats" | "memory" | "logs">("chats");
  const [memoryTick, setMemoryTick] = useState(0);
  const [logsTick, setLogsTick] = useState(0);
  const [manifest, setManifest] = useState<CastManifest | null>(null);
  const [activeAgentId, setActiveAgentId] = useState<CastAgentId>(() => {
    const saved = localStorage.getItem("nef.activeAgent");
    return saved && isCastAgentId(saved) ? saved : "nef";
  });
  /** Who is currently being heard — may differ from activeAgentId after a handoff. */
  const [speakingAgentId, setSpeakingAgentId] = useState<CastAgentId | null>(null);
  const [voiceOn, setVoiceOn] = useState(() => {
    try {
      return localStorage.getItem("nef.voice") !== "off";
    } catch {
      return true;
    }
  });
  const [stageDetail, setStageDetail] = useState("Stage ready");
  const [presence, setPresence] = useState<PresenceState>({
    state: "idle",
    emotion: "default",
    line: "I'm here.",
    amp: 0,
  });

  const clock = useRef<{ line: string; emotion: string; lines?: Record<string, string> }>({
    line: "I'm here.",
    emotion: "default",
  });
  /** Who is on stage right now, readable from async handlers without stale closures. */
  const stageAgentRef = useRef<string>(activeAgentId);
  const presenceMode = useRef(presence.state);
  const lastAssistantId = useRef<string | null>(null);
  const lastSentences = useRef<PacedSentence[]>([]);
  const messagesBox = useRef<HTMLElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const audioCtx = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const frameRef = useRef<number | null>(null);
  /** Live clips play one reply after another; bumping the token cancels the queue. */
  const speechQueue = useRef<Promise<void>>(Promise.resolve());
  const speechToken = useRef(0);
  const sampleToken = useRef(0);
  const activeIdRef = useRef(activeId);
  const statusRef = useRef("");
  activeIdRef.current = activeId;

  const activeAgent: CastAgent | null = manifest ? agentById(manifest, activeAgentId) : null;
  const stageAgent: CastAgent | null =
    manifest && speakingAgentId ? agentById(manifest, speakingAgentId) : activeAgent;

  function showPresence(next: PresenceState) {
    presenceMode.current = next.state;
    setPresence(next);
  }

  function setStatusText(text: string, isError = false) {
    statusRef.current = text;
    setStatus(text);
    setStatusError(isError);
  }

  /** The on-stage companion's own idle line for this time of day. */
  function idleLine(): string {
    return clock.current.lines?.[stageAgentRef.current] ?? clock.current.line;
  }

  function applyActiveAgent(id: string | null | undefined, detail?: string) {
    if (!id || !isCastAgentId(id)) return;
    stageAgentRef.current = id;
    setActiveAgentId(id);
    if (presenceMode.current === "idle") {
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
    }
    localStorage.setItem("nef.activeAgent", id);
    if (detail) setStageDetail(detail);
  }

  async function selectAgent(id: CastAgentId) {
    const agent = manifest ? agentById(manifest, id) : null;
    if (agent) setStageDetail(`Summoning ${agent.shortName}…`);
    applyActiveAgent(id);
    if (!activeId) return;
    try {
      const data = await api(`/api/threads/${activeId}/handoff`, {
        method: "POST",
        body: JSON.stringify({ agentId: id }),
      });
      applyActiveAgent(data.thread?.active_agent_id || id, `${data.agent?.shortName || id} on stage`);
      setLogsTick((tick) => tick + 1);
    } catch (error) {
      setStatusText(error instanceof Error ? error.message : String(error), true);
    }
  }

  function onStageStatus(next: StageStatus, detail: string) {
    setStageDetail(detail);
    if (next === "error") setStatusText(detail, true);
  }

  useEffect(() => {
    let gone = false;
    void loadCastManifest().then((data) => {
      if (!gone) setManifest(data);
    });
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    const box = messagesBox.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages, streaming]);

  useEffect(() => {
    let gone = false;
    async function refreshHealth() {
      try {
        const data = await api("/api/health");
        if (gone) return;
        const modelOk = Boolean(data.model?.ok);
        const voiceOk = Boolean(data.voice?.ok);
        setHealth(`Model: ${data.model?.detail || "unreachable"} · Voice: ${data.voice?.detail || "unreachable"}`);
        setHealthOk(modelOk && voiceOk);
        if (data.presence?.line) {
          clock.current = {
            line: data.presence.line,
            emotion: data.presence.emotion || "default",
            lines: data.presence.lines,
          };
          if (presenceMode.current === "idle") {
            showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
          }
        }
      } catch (error) {
        if (gone) return;
        setHealth(error instanceof Error ? error.message : String(error));
        setHealthOk(false);
      }
    }
    void refreshHealth();
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    let gone = false;
    async function boot() {
      const data = await api("/api/threads");
      if (gone) return;
      let list = data.threads as Thread[];
      let id = activeIdRef.current;
      if (!list.length) {
        const created = await api("/api/threads", {
          method: "POST",
          body: JSON.stringify({ title: "New chat" }),
        });
        list = [created.thread];
        id = created.thread.id;
      } else if (!id || !list.some((thread) => thread.id === id)) {
        id = list[0]?.id ?? null;
      }
      if (id) localStorage.setItem("nef.activeThread", id);
      if (gone) return;
      setThreads(list);
      setActiveId(id);
      if (id) await openThread(id, gone);
    }
    void boot().catch((error) => {
      if (!gone) setStatusText(error instanceof Error ? error.message : String(error), true);
    });
    promptRef.current?.focus();
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    if (streaming || speaking || messages.some((message) => message.sample)) return;
    const newest = [...messages].reverse().find((message) => message.role === "assistant" && message.id !== "live");
    if (!newest) return;
    lastAssistantId.current = newest.id;
    lastSentences.current = readSentences(newest);
    let stop = false;
    const look = async () => {
      try {
        await api(`/api/messages/${newest.id}/prepare-speech`, { method: "POST", body: "{}" });
        const data = await api(`/api/messages/${newest.id}/speech`);
        if (stop || presenceMode.current === "speaking" || presenceMode.current === "sample") return;
        const quiet = ["", "Thinking…", "Preparing voice…", "Voice ready"];
        if (!quiet.includes(statusRef.current)) return;
        if (data.status === "pending") setStatusText("Preparing voice…");
        else if (data.status === "ready" && statusRef.current !== "Voice ready") setStatusText("Voice ready");
        else if (data.status === "error") {
          setStatusText(data.error || "Voice prep failed. Say that will retry.", true);
        }
      } catch {
        // The next Say that still speaks from the saved reply.
      }
    };
    void look();
    const timer = window.setInterval(() => void look(), 1000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [messages, streaming, speaking, voiceLocale]);

  async function openThread(id: string, gone = false) {
    const data = await api(`/api/threads/${id}`);
    if (gone) return;
    setTitle(data.thread.title);
    setLongSession(Boolean(data.thread.long_session));
    setVoiceLocale(data.thread.voice_locale === "jp" ? "jp" : "en");
    applyActiveAgent(data.thread.active_agent_id || "nef");
    const next = (data.messages as ChatMessage[]).map((message) => ({
      ...message,
      sentences: readSentences(message),
    }));
    setMessages(next);
    const newest = [...next].reverse().find((message) => message.role === "assistant");
    lastAssistantId.current = newest?.id ?? null;
    lastSentences.current = newest?.sentences ?? [];
    if (presenceMode.current !== "speaking" && presenceMode.current !== "sample") {
      showPresence({
        state: "idle",
        emotion: newest?.emotion || clock.current.emotion,
        line: idleLine(),
        amp: 0,
      });
    }
  }

  async function reloadThreads(id = activeIdRef.current) {
    const data = await api("/api/threads");
    setThreads(data.threads);
    if (id) await openThread(id);
  }

  function stopSpeechFrame() {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }

  function stopCurrentSpeech() {
    stopSpeechFrame();
    if (sourceRef.current) {
      try {
        sourceRef.current.stop();
      } catch {
        // already stopped
      }
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }
  }

  function stopSample() {
    sampleToken.current += 1;
    setMessages((current) => current.filter((message) => !message.sample));
    if (presenceMode.current === "sample") {
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
    }
  }

  async function selectThread(id: string) {
    if (streaming || speaking) return;
    stopSample();
    stopCurrentSpeech();
    setStatusText("");
    localStorage.setItem("nef.activeThread", id);
    setActiveId(id);
    setRailOpen(false);
    await openThread(id);
  }

  async function createThread() {
    if (streaming || speaking) return;
    stopSample();
    setStatusText("");
    const created = await api("/api/threads", {
      method: "POST",
      body: JSON.stringify({ title: "New chat" }),
    });
    const id = created.thread.id as string;
    localStorage.setItem("nef.activeThread", id);
    setActiveId(id);
    setRailOpen(false);
    await reloadThreads(id);
    promptRef.current?.focus();
  }

  async function toggleSession(checked: boolean) {
    if (!activeId) return;
    setLongSession(checked);
    try {
      await api(`/api/threads/${activeId}`, {
        method: "PATCH",
        body: JSON.stringify({ longSession: checked }),
      });
      setStatusText(checked ? "Long session on. Next turns use Sonnet." : "Long session off. Next turns use Haiku.");
    } catch (error) {
      setLongSession(!checked);
      setStatusText(error instanceof Error ? error.message : String(error), true);
    }
  }

  async function setLocale(next: VoiceLocale) {
    if (!activeId || next === voiceLocale || streaming || speaking) return;
    const previous = voiceLocale;
    setVoiceLocale(next);
    try {
      await api(`/api/threads/${activeId}`, {
        method: "PATCH",
        body: JSON.stringify({ voiceLocale: next }),
      });
      setStatusText(
        next === "jp"
          ? "Japanese voices on. New replies speak Japanese; Say that uses JP presets."
          : "English voices on. New replies speak English; Say that uses EN presets.",
      );
    } catch (error) {
      setVoiceLocale(previous);
      setStatusText(error instanceof Error ? error.message : String(error), true);
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    if (!activeId || streaming || !content) return;
    stopSample();
    stopAllSpeech();
    if (voiceOn) {
      // Unlock sound inside the click/Enter so autoplay is allowed later.
      void unlockAudio().catch(() => undefined);
    }
    setStreaming(true);
    setDraft("");
    setStatusText("Thinking…");
    showPresence({ state: "thinking", emotion: "default", line: "Thinking…", amp: 0 });
    let raw = "";
    let liveSentences: PacedSentence[] = [];
    // A summon can bring a second speaker into the same stream.
    let liveAgentId: string = activeAgentId;
    try {
      const res = await fetch(`/api/threads/${activeId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content, speak: voiceOn }),
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";
        for (const chunk of chunks) {
          let eventName = "message";
          let dataLine = "";
          for (const line of chunk.split("\n")) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            if (line.startsWith("data:")) dataLine += line.slice(5).trim();
          }
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine) as ChatMessage & { text?: string; error?: string; emotion?: string };
          if (eventName === "user") {
            setMessages((current) => [...current.filter((message) => !message.sample), payload]);
          } else if (eventName === "agent") {
            const arriving = payload as {
              id?: string;
              shortName?: string;
              arriving?: boolean;
              speechId?: string | null;
            };
            if (arriving.id) liveAgentId = arriving.id;
            if (arriving.speechId) queueLive(arriving.speechId, arriving.id ?? null);
            raw = "";
            liveSentences = [];
            if (arriving.arriving && arriving.id) {
              applyActiveAgent(arriving.id, `${arriving.shortName ?? arriving.id} is coming in`);
              setStatusText(`${arriving.shortName ?? arriving.id} is coming in…`);
              showPresence({ state: "thinking", emotion: "default", line: "Thinking…", amp: 0 });
            }
          } else if (eventName === "delta") {
            raw += payload.text || "";
            const shown = raw;
            setMessages((current) => {
              const without = current.filter((message) => message.id !== "live");
              return [
                ...without,
                {
                  id: "live",
                  role: "assistant",
                  content: shown,
                  emotion: "default",
                  model: null,
                  sentences: null,
                  agent_id: liveAgentId,
                },
              ];
            });
          } else if (eventName === "sentence") {
            liveSentences = [...liveSentences, payload];
            showPresence({
              state: "thinking",
              emotion: payload.emotion || "default",
              line: "Thinking…",
              amp: 0,
            });
          } else if (eventName === "done") {
            const sentences = readSentences(payload);
            lastAssistantId.current = payload.id;
            lastSentences.current = sentences.length ? sentences : liveSentences;
            const donePayload = payload as ChatMessage & { activeAgentId?: string };
            if (donePayload.activeAgentId) {
              applyActiveAgent(
                donePayload.activeAgentId,
                `Now talking with ${shortNameFor(manifest, donePayload.activeAgentId)}`,
              );
            }
            const usage = (payload as { usage?: { latencyMs?: number | null; ttftMs?: number | null } }).usage;
            if (usage?.latencyMs != null) {
              const ttft = usage.ttftMs != null ? ` · ttft ${(usage.ttftMs / 1000).toFixed(2)}s` : "";
              setStatusText(`Reply in ${(usage.latencyMs / 1000).toFixed(2)}s${ttft}`);
            }
            setLogsTick((tick) => tick + 1);
            const remembered = (payload as { remembered?: { content: string }[] }).remembered ?? [];
            if (remembered.length) {
              setStatusText(`Remembered: ${remembered.map((memory) => memory.content).join(" · ")}`);
              setMemoryTick((tick) => tick + 1);
            }
            setMessages((current) => [
              ...current.filter((message) => message.id !== "live"),
              { ...payload, sentences: lastSentences.current },
            ]);
            showPresence({
              state: "idle",
              emotion: payload.emotion || clock.current.emotion,
              line: idleLine(),
              amp: 0,
            });
          } else if (eventName === "error") {
            throw new Error(payload.error || "Model error");
          }
        }
      }
      await reloadThreads(activeId);
    } catch (error) {
      setMessages((current) => current.filter((message) => message.id !== "live"));
      setStatusText(error instanceof Error ? error.message : String(error), true);
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
      try {
        await reloadThreads(activeId);
      } catch {
        // Keep the model error on screen.
      }
    } finally {
      setStreaming(false);
      promptRef.current?.focus();
    }
  }

  function onDraftKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function unlockAudio() {
    const Ctx = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) throw new Error("This browser cannot play audio here.");
    if (!audioCtx.current || audioCtx.current.state === "closed") audioCtx.current = new Ctx();
    if (audioCtx.current.state === "suspended") await audioCtx.current.resume();
    const silence = audioCtx.current.createBuffer(1, 1, audioCtx.current.sampleRate);
    const tick = audioCtx.current.createBufferSource();
    tick.buffer = silence;
    tick.connect(audioCtx.current.destination);
    tick.start(0);
    return audioCtx.current;
  }

  function playBuffer(
    ctx: AudioContext,
    buffer: AudioBuffer,
    sentences: PacedSentence[],
    opts: { holdAfter?: boolean } = {},
  ) {
    return new Promise<void>((resolve, reject) => {
      stopCurrentSpeech();
      const source = ctx.createBufferSource();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      const levels = new Uint8Array(analyser.fftSize);
      source.buffer = buffer;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      sourceRef.current = source;
      const started = performance.now();
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const tick = () => {
        if (sourceRef.current !== source) return;
        analyser.getByteTimeDomainData(levels);
        let sum = 0;
        for (const level of levels) {
          const centered = (level - 128) / 128;
          sum += centered * centered;
        }
        const amp = Math.min(1, Math.sqrt(sum / levels.length) * 4);
        const elapsed = (performance.now() - started) / 1000;
        showPresence({
          state: "speaking",
          emotion: emotionAt(sentences, elapsed, buffer.duration),
          line: "Speaking…",
          amp: reduced ? 0 : amp,
        });
        frameRef.current = requestAnimationFrame(tick);
      };
      source.onended = () => {
        if (sourceRef.current === source) sourceRef.current = null;
        stopSpeechFrame();
        // Between live clips, stay in the speaking pose instead of flashing idle.
        if (opts.holdAfter) {
          resolve();
          return;
        }
        showPresence({
          state: "idle",
          emotion: sentences.at(-1)?.emotion || clock.current.emotion,
          line: idleLine(),
          amp: 0,
        });
        resolve();
      };
      try {
        source.start(0);
        tick();
      } catch (error) {
        reject(error);
      }
    });
  }

  /** Stop whatever is speaking and drop queued replies. */
  function stopAllSpeech() {
    speechToken.current += 1;
    speechQueue.current = Promise.resolve();
    stopCurrentSpeech();
    setSpeaking(false);
    setSpeakingAgentId(null);
  }

  /**
   * Play a reply's live clips in order, fetching the next while the current
   * one plays. Returns false if the hub has no live clips for this id.
   */
  async function playLive(id: string, agentId: string | null, token: number): Promise<boolean> {
    const ctx = await unlockAudio();
    const fetchClip = (index: number) => fetch(`/api/speech/${id}/${index}`, { cache: "no-store" });
    let next = fetchClip(0);
    let played = false;
    for (let index = 0; ; index += 1) {
      const res = await next;
      if (token !== speechToken.current) return true;
      if (res.status === 404) return played;
      if (res.status === 204) break;
      next = fetchClip(index + 1);
      if (!res.ok) continue; // one clip failed; keep going
      const emotion = res.headers.get("X-Nef-Emotion") || "default";
      const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
      if (token !== speechToken.current) return true;
      if (!played) {
        played = true;
        setSpeaking(true);
        if (agentId && isCastAgentId(agentId)) setSpeakingAgentId(agentId);
      }
      await playBuffer(ctx, buffer, [{ emotion }], { holdAfter: true });
    }
    if (token === speechToken.current && played) {
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
      setSpeaking(false);
      setSpeakingAgentId(null);
      setLogsTick((tick) => tick + 1);
    }
    return played;
  }

  /** Queue a reply's live speech behind anything already speaking. */
  function queueLive(id: string, agentId: string | null) {
    const token = speechToken.current;
    speechQueue.current = speechQueue.current
      .then(() => playLive(id, agentId, token))
      .then(
        () => undefined,
        (error) => {
          const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
          setStatusText(
            name === "NotAllowedError" ? "The browser blocked sound. Click anywhere, then send again." : String(error),
            true,
          );
        },
      );
  }

  function toggleVoice() {
    const next = !voiceOn;
    setVoiceOn(next);
    try {
      localStorage.setItem("nef.voice", next ? "on" : "off");
    } catch {
      // Remembering is a convenience only.
    }
    if (!next) stopAllSpeech();
  }

  async function sayThat() {
    const threadId = activeId;
    const messageId = lastAssistantId.current;
    const sentences = [...lastSentences.current];
    if (!threadId || !messageId || streaming || speaking) return;
    stopSample();
    setSpeaking(true);
    const prior = messages.find((message) => message.id === messageId);
    if (prior?.agent_id && isCastAgentId(prior.agent_id)) {
      setSpeakingAgentId(prior.agent_id);
      setStageDetail(`Hearing ${shortNameFor(manifest, prior.agent_id)}…`);
    }
    const waitStarted = Date.now();
    setStatusText("Finishing voice…");
    // Replies spoken live keep their clips; replay those instead of rendering again.
    stopAllSpeech();
    const token = speechToken.current;
    setSpeaking(true);
    try {
      if (await playLive(messageId, prior?.agent_id ?? null, token)) {
        setStatusText("");
        return;
      }
    } catch {
      // Fall back to the whole-reply path below.
    }
    try {
      const ctx = await unlockAudio();
      const res = await fetch(`/api/threads/${threadId}/speak`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId, voiceLocale }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Speech failed (${res.status})`);
      }
      const wallMs = Number(res.headers.get("X-Nef-Speech-Ms") || 0);
      const cache = res.headers.get("X-Nef-Speech-Cache") || "miss";
      const spokenAgent = res.headers.get("X-Nef-Agent-Id");
      if (spokenAgent && isCastAgentId(spokenAgent)) {
        setSpeakingAgentId(spokenAgent);
        setStageDetail(`Hearing ${shortNameFor(manifest, spokenAgent)}…`);
      }
      const waitMs = Date.now() - waitStarted;
      const bytes = await res.arrayBuffer();
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      const synth = (wallMs / 1000).toFixed(1);
      const waited = (waitMs / 1000).toFixed(1);
      const who = shortNameFor(manifest, spokenAgent || prior?.agent_id);
      setStatusText(
        cache === "hit"
          ? `Playing ${who} (cached). Synth ${synth}s, wait ${waited}s.`
          : `Playing ${who}. Synth ${synth}s, wait ${waited}s.`,
      );
      await playBuffer(ctx, buffer, sentences);
      setStatusText(
        cache === "hit" ? `${who} from cache. Synth was ${synth}s.` : `${who} spoke in ${synth}s on this Mac.`,
      );
      setLogsTick((tick) => tick + 1);
    } catch (error) {
      const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
      if (name === "NotAllowedError") setStatusText("Browser blocked playback. Click Say that once more.", true);
      else setStatusText(error instanceof Error ? error.message : String(error), true);
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
      setLogsTick((tick) => tick + 1);
    } finally {
      setSpeakingAgentId(null);
      setSpeaking(false);
    }
  }

  async function playSample() {
    if (streaming || speaking || presenceMode.current === "sample") return;
    const token = sampleToken.current + 1;
    sampleToken.current = token;
    setMessages((current) => [
      ...current.filter((message) => !message.sample),
      { id: "sample-user", role: "user", content: "Show me.", emotion: null, model: null, sentences: null, sample: true },
      { id: "sample-assistant", role: "assistant", content: "", emotion: "quiet", model: null, sentences: null, sample: true },
    ]);
    showPresence({ state: "sample", emotion: "quiet", line: "A sample. Nothing is saved.", amp: 0 });
    setStatusText("Sample. Nothing is saved.");
    await wait(320);
    if (token !== sampleToken.current) return;
    let shown = "";
    for (const sentence of SAMPLE) {
      shown = shown ? `${shown} ${sentence.text}` : sentence.text || "";
      const emotion = sentence.emotion || "default";
      setMessages((current) =>
        current.map((message) =>
          message.id === "sample-assistant" ? { ...message, content: shown, emotion } : message,
        ),
      );
      showPresence({ state: "sample", emotion, line: "A sample. Nothing is saved.", amp: 0 });
      await wait(700);
      if (token !== sampleToken.current) return;
    }
    showPresence({ state: "idle", emotion: "bright", line: idleLine(), amp: 0 });
    setStatusText("Sample finished. Send a message when you want a real reply.");
  }

  const canSay = Boolean(lastAssistantId.current) && !streaming && !speaking;
  const markState = presence.state === "sample" ? "idle" : presence.state;
  const speakerName = stageAgent?.shortName || activeAgent?.shortName || "Nef";

  return (
    <div className={`shell${railOpen ? " rail-open" : ""}`}>
      <button
        type="button"
        className="rail-toggle"
        aria-expanded={railOpen}
        aria-controls="thread-rail"
        onClick={() => setRailOpen((open) => !open)}
      >
        {railOpen ? "Close chats" : "Chats"}
      </button>

      <aside className="rail" id="thread-rail" aria-label="Sidebar">
        <div className="rail-head">
          <p className="brand">Nefarith</p>
          {railTab === "chats" ? (
            <button type="button" className="ghost" onClick={() => void createThread()} disabled={streaming || speaking}>
              New
            </button>
          ) : null}
        </div>
        <div className="rail-tabs" role="tablist" aria-label="Sidebar sections">
          <button
            type="button"
            role="tab"
            className={`rail-tab${railTab === "chats" ? " active" : ""}`}
            aria-selected={railTab === "chats"}
            onClick={() => setRailTab("chats")}
          >
            Chats
          </button>
          <button
            type="button"
            role="tab"
            className={`rail-tab${railTab === "memory" ? " active" : ""}`}
            aria-selected={railTab === "memory"}
            onClick={() => {
              setRailTab("memory");
              setMemoryTick((tick) => tick + 1);
            }}
          >
            Memory
          </button>
          <button
            type="button"
            role="tab"
            className={`rail-tab${railTab === "logs" ? " active" : ""}`}
            aria-selected={railTab === "logs"}
            onClick={() => {
              setRailTab("logs");
              setLogsTick((tick) => tick + 1);
            }}
          >
            Logs
          </button>
        </div>
        {railTab === "chats" ? (
          <>
            <ul className="thread-list">
              {threads.map((thread) => (
                <li key={thread.id}>
                  <button
                    type="button"
                    className={`thread-item${thread.id === activeId ? " active" : ""}`}
                    onClick={() => void selectThread(thread.id)}
                    disabled={streaming || speaking}
                  >
                    <span>{thread.title}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className={`health ${healthOk ? "ok" : "bad"}`} aria-live="polite">
              {health}
            </p>
          </>
        ) : railTab === "memory" ? (
          <MemoryPanel refreshKey={memoryTick} nameFor={(id) => shortNameFor(manifest, id)} />
        ) : (
          <LogsPanel refreshKey={logsTick} />
        )}
      </aside>

      <main className="stage">
        <header className="stage-head">
          <div>
            <p className="cast-kicker">On stage</p>
            <h1>{stageAgent?.displayName || activeAgent?.displayName || "Nefarith"}</h1>
            <p className="hint">{title}. Text first. Say that plays the voice.</p>
          </div>
          <div className="stage-controls">
            <button
              type="button"
              className={`voice-toggle${voiceOn ? " on" : ""}`}
              aria-pressed={voiceOn}
              onClick={toggleVoice}
            >
              {voiceOn ? "Voice on" : "Voice off"}
            </button>
            <div className="locale-switch" role="group" aria-label="Voice language">
              <button
                type="button"
                className={`locale-btn${voiceLocale === "en" ? " active" : ""}`}
                aria-pressed={voiceLocale === "en"}
                disabled={streaming || speaking}
                onClick={() => void setLocale("en")}
              >
                EN
              </button>
              <button
                type="button"
                className={`locale-btn${voiceLocale === "jp" ? " active" : ""}`}
                aria-pressed={voiceLocale === "jp"}
                disabled={streaming || speaking}
                onClick={() => void setLocale("jp")}
              >
                JP
              </button>
            </div>
            <label className="session-switch">
              <input
                type="checkbox"
                checked={longSession}
                onChange={(event) => void toggleSession(event.target.checked)}
              />
              <span>Long session</span>
            </label>
          </div>
        </header>

        <div className="stage-body">
          <section
            className="presence"
            data-state={markState}
            data-emotion={presence.emotion}
            style={{
              ["--amp" as string]: presence.amp.toFixed(3),
              ["--agent-accent" as string]: stageAgent?.accent || activeAgent?.accent || "#0a5c5c",
            }}
            aria-live="polite"
          >
            <div className="presence-frame">
              {stageAgent ? (
                <Suspense
                  fallback={
                    <div className="vrm-stage" data-status="loading">
                      <div className="vrm-fallback">
                        <div className="presence-mark">
                          <span className="ring" />
                          <span className="core" />
                        </div>
                        <p className="vrm-fallback-label">Loading stage…</p>
                      </div>
                    </div>
                  }
                >
                  <VrmStage
                    agent={stageAgent}
                    emotion={presence.emotion}
                    amp={presence.amp}
                    activity={presence.state}
                    onStatus={onStageStatus}
                  />
                </Suspense>
              ) : (
                <div className="vrm-stage" data-status="loading">
                  <div className="vrm-fallback">
                    <div className="presence-mark">
                      <span className="ring" />
                      <span className="core" />
                    </div>
                  </div>
                </div>
              )}
            </div>
            <div className="presence-copy">
              <p className="presence-name">{speakerName}</p>
              <p className="presence-line">{presence.line}</p>
              <p className="stage-detail">{stageDetail}</p>
            </div>
            {manifest && (
              <div className="cast-strip" role="tablist" aria-label="Companions">
                {manifest.agents.map((agent) => (
                  <button
                    key={agent.id}
                    type="button"
                    role="tab"
                    aria-selected={agent.id === activeAgentId}
                    className={`cast-chip${agent.id === activeAgentId ? " active" : ""}`}
                    style={{ ["--chip-accent" as string]: agent.accent }}
                    onClick={() => selectAgent(agent.id)}
                  >
                    {agent.shortName}
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="messages" ref={messagesBox} aria-live="polite">
            {messages.length === 0 && !streaming ? (
              <p className="empty">
                Talk with {speakerName}, or tap another companion to bring them on stage. Drop licensed VRMs into
                assets/vrm to replace the mark.
              </p>
            ) : (
              messages.map((message) => (
                <div key={message.id} className={`bubble ${message.role}${message.sample ? " sample" : ""}`}>
                  <span className="meta">
                    {message.role === "assistant"
                      ? [
                          shortNameFor(manifest, message.agent_id) || speakerName,
                          message.emotion && message.emotion !== "default" ? message.emotion : "",
                          message.model?.replace(/^claude-/, ""),
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "You"}
                  </span>
                  <div className="body">{message.content}</div>
                </div>
              ))
            )}
          </section>
        </div>

        <form className="composer" onSubmit={(event) => void send(event)}>
          <label className="sr-only" htmlFor="prompt">
            Message
          </label>
          <textarea
            id="prompt"
            ref={promptRef}
            rows={2}
            placeholder={`Ask ${speakerName}…`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onDraftKey}
            required
          />
          <div className="composer-actions">
            <button type="button" className="ghost" onClick={() => void playSample()} disabled={streaming || speaking}>
              Sample
            </button>
            <button type="button" className="ghost say-that" onClick={() => void sayThat()} disabled={!canSay}>
              Say that
            </button>
            <button type="submit" id="send" disabled={streaming}>
              Send
            </button>
          </div>
        </form>
        <p className={`status${statusError ? " error" : ""}`} role="status">
          {status}
        </p>
      </main>
    </div>
  );
}
