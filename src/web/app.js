const els = {
  list: document.getElementById("thread-list"),
  messages: document.getElementById("messages"),
  title: document.getElementById("thread-title"),
  longSession: document.getElementById("long-session"),
  form: document.getElementById("composer"),
  prompt: document.getElementById("prompt"),
  send: document.getElementById("send"),
  sayThat: document.getElementById("say-that"),
  status: document.getElementById("status"),
  health: document.getElementById("health"),
  newThread: document.getElementById("new-thread"),
};

/** @type {string | null} */
let activeId = localStorage.getItem("nef.activeThread");
/** @type {string | null} */
let lastAssistantId = null;
/** @type {"idle" | "pending" | "ready" | "error"} */
let speechStatus = "idle";
/** @type {ReturnType<typeof setInterval> | null} */
let speechPoll = null;
let streaming = false;
let speaking = false;
/** @type {AudioContext | null} */
let audioCtx = null;
/** @type {AudioBufferSourceNode | null} */
let currentSource = null;

function setStatus(text, isError = false) {
  els.status.textContent = text || "";
  els.status.classList.toggle("error", Boolean(isError));
}

async function api(path, options) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json", ...(options?.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  if (res.status === 204) return null;
  return res.json();
}

async function refreshHealth() {
  try {
    const data = await api("/api/health");
    const modelOk = data.model?.ok;
    const voiceOk = data.voice?.ok;
    const modelLine = `Model: ${data.model?.detail || "unreachable"}`;
    const voiceLine = `Voice: ${data.voice?.detail || "unreachable"}`;
    els.health.textContent = `${modelLine} · ${voiceLine}`;
    els.health.className = `health ${modelOk && voiceOk ? "ok" : "bad"}`;
  } catch (error) {
    els.health.textContent = error instanceof Error ? error.message : String(error);
    els.health.className = "health bad";
  }
}

function setSayEnabled(enabled) {
  els.sayThat.disabled = !enabled || streaming || speaking;
}

function stopSpeechPoll() {
  if (speechPoll) {
    clearInterval(speechPoll);
    speechPoll = null;
  }
}

function speechLabel() {
  if (speechStatus === "pending") return "Preparing voice…";
  if (speechStatus === "ready") return "Voice ready";
  if (speechStatus === "error") return "Voice prep failed — Say that will retry";
  return "";
}

async function refreshSpeechStatus(messageId, { announce = true } = {}) {
  if (!messageId) return;
  try {
    const data = await api(`/api/messages/${messageId}/speech`);
    speechStatus = data.status || "idle";
    if (announce && !speaking && !streaming) {
      const label = speechLabel();
      if (label) setStatus(label, speechStatus === "error");
    }
    if (speechStatus === "ready" || speechStatus === "error") {
      stopSpeechPoll();
    }
  } catch {
    // keep last known status
  }
}

function watchSpeech(messageId) {
  stopSpeechPoll();
  lastAssistantId = messageId;
  speechStatus = "pending";
  if (!speaking && !streaming) setStatus("Preparing voice…");
  void api(`/api/messages/${messageId}/prepare-speech`, { method: "POST", body: "{}" }).catch(
    () => {},
  );
  void refreshSpeechStatus(messageId);
  speechPoll = setInterval(() => {
    void refreshSpeechStatus(messageId);
  }, 1000);
}

function renderThreads(threads) {
  els.list.innerHTML = "";
  for (const thread of threads) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = `thread-item${thread.id === activeId ? " active" : ""}`;
    button.innerHTML = `<span>${escapeHtml(thread.title)}</span>`;
    button.addEventListener("click", () => selectThread(thread.id));
    li.appendChild(button);
    els.list.appendChild(li);
  }
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderMessages(messages) {
  els.messages.innerHTML = "";
  const assistants = messages.filter((m) => m.role === "assistant");
  const newest = assistants.length ? assistants[assistants.length - 1] : null;
  lastAssistantId = newest ? newest.id : null;
  setSayEnabled(Boolean(lastAssistantId));
  if (newest) watchSpeech(newest.id);
  else {
    stopSpeechPoll();
    speechStatus = "idle";
  }
  if (!messages.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "Start a conversation. Nef keeps this thread for reload.";
    els.messages.appendChild(empty);
    return;
  }
  for (const message of messages) {
    els.messages.appendChild(bubbleFor(message));
  }
  els.messages.scrollTop = els.messages.scrollHeight;
}

function bubbleFor(message) {
  const div = document.createElement("div");
  div.className = `bubble ${message.role}`;
  div.dataset.id = message.id;
  const meta = document.createElement("span");
  meta.className = "meta";
  if (message.role === "assistant") {
    const bits = ["Nef"];
    if (message.emotion && message.emotion !== "default") bits.push(message.emotion);
    if (message.model) bits.push(message.model.replace(/^claude-/, ""));
    meta.textContent = bits.join(" · ");
  } else {
    meta.textContent = "You";
  }
  const body = document.createElement("div");
  body.className = "body";
  body.textContent = message.content;
  div.append(meta, body);
  return div;
}

async function loadThreads() {
  const data = await api("/api/threads");
  if (!data.threads.length) {
    const created = await api("/api/threads", {
      method: "POST",
      body: JSON.stringify({ title: "New chat" }),
    });
    activeId = created.thread.id;
    localStorage.setItem("nef.activeThread", activeId);
    renderThreads([created.thread]);
    await loadActive();
    return;
  }
  if (!activeId || !data.threads.some((t) => t.id === activeId)) {
    activeId = data.threads[0].id;
    localStorage.setItem("nef.activeThread", activeId);
  }
  renderThreads(data.threads);
  await loadActive();
}

async function loadActive() {
  if (!activeId) return;
  const data = await api(`/api/threads/${activeId}`);
  els.title.textContent = data.thread.title;
  els.longSession.checked = Boolean(data.thread.long_session);
  renderMessages(data.messages);
}

async function selectThread(id) {
  if (streaming) return;
  activeId = id;
  localStorage.setItem("nef.activeThread", id);
  await loadThreads();
}

els.newThread.addEventListener("click", async () => {
  if (streaming) return;
  const created = await api("/api/threads", {
    method: "POST",
    body: JSON.stringify({ title: "New chat" }),
  });
  activeId = created.thread.id;
  localStorage.setItem("nef.activeThread", activeId);
  await loadThreads();
  els.prompt.focus();
});

els.longSession.addEventListener("change", async () => {
  if (!activeId) return;
  try {
    await api(`/api/threads/${activeId}`, {
      method: "PATCH",
      body: JSON.stringify({ longSession: els.longSession.checked }),
    });
    setStatus(
      els.longSession.checked
        ? "Long session on — next turns use Sonnet."
        : "Long session off — next turns use Haiku.",
    );
  } catch (error) {
    els.longSession.checked = !els.longSession.checked;
    setStatus(error instanceof Error ? error.message : String(error), true);
  }
});

els.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeId || streaming) return;
  const content = els.prompt.value.trim();
  if (!content) return;

  streaming = true;
  els.send.disabled = true;
  setSayEnabled(false);
  els.prompt.value = "";
  setStatus("Thinking…");

  const empty = els.messages.querySelector(".empty");
  if (empty) empty.remove();

  try {
    const res = await fetch(`/api/threads/${activeId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content }),
    });
    if (!res.ok || !res.body) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    /** @type {HTMLElement | null} */
    let liveBubble = null;
    let liveBody = null;
    let raw = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() || "";
      for (const chunk of chunks) {
        const lines = chunk.split("\n");
        let eventName = "message";
        let dataLine = "";
        for (const line of lines) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          if (line.startsWith("data:")) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        const payload = JSON.parse(dataLine);
        if (eventName === "user") {
          els.messages.appendChild(bubbleFor(payload));
        } else if (eventName === "delta") {
          if (!liveBubble) {
            liveBubble = bubbleFor({
              id: "live",
              role: "assistant",
              content: "",
              emotion: "default",
              model: null,
            });
            liveBody = liveBubble.querySelector(".body");
            els.messages.appendChild(liveBubble);
          }
          raw += payload.text;
          if (liveBody) liveBody.textContent = stripEmotion(raw);
          els.messages.scrollTop = els.messages.scrollHeight;
        } else if (eventName === "done") {
          if (liveBubble) liveBubble.remove();
          els.messages.appendChild(bubbleFor(payload));
          lastAssistantId = payload.id;
          setSayEnabled(true);
          watchSpeech(payload.id);
        } else if (eventName === "error") {
          throw new Error(payload.error || "Model error");
        }
      }
    }
    await loadThreads();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    streaming = false;
    els.send.disabled = false;
    setSayEnabled(Boolean(lastAssistantId));
    els.prompt.focus();
  }
});

async function unlockAudioContext() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error("This browser cannot play audio here.");
  if (!audioCtx || audioCtx.state === "closed") {
    audioCtx = new AC();
  }
  if (audioCtx.state === "suspended") {
    await audioCtx.resume();
  }
  // Spend the click gesture immediately so playback still works after network wait.
  const silence = audioCtx.createBuffer(1, 1, audioCtx.sampleRate);
  const tick = audioCtx.createBufferSource();
  tick.buffer = silence;
  tick.connect(audioCtx.destination);
  tick.start(0);
  return audioCtx;
}

function stopCurrentSpeech() {
  if (currentSource) {
    try {
      currentSource.stop();
    } catch {
      // already stopped
    }
    currentSource.disconnect();
    currentSource = null;
  }
}

function playAudioBuffer(ctx, buffer) {
  return new Promise((resolve, reject) => {
    stopCurrentSpeech();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    currentSource = source;
    source.onended = () => {
      if (currentSource === source) currentSource = null;
      resolve();
    };
    try {
      source.start(0);
    } catch (error) {
      reject(error);
    }
  });
}

els.sayThat.addEventListener("click", async () => {
  if (!activeId || !lastAssistantId || streaming || speaking) return;
  speaking = true;
  setSayEnabled(false);
  const waitStarted = Date.now();
  setStatus(
    speechStatus === "ready"
      ? "Playing…"
      : "Finishing voice… usually a few more seconds.",
  );

  try {
    const ctx = await unlockAudioContext();
    const res = await fetch(`/api/threads/${activeId}/speak`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messageId: lastAssistantId }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Speech failed (${res.status})`);
    }
    const wallMs = Number(res.headers.get("X-Nef-Speech-Ms") || 0);
    const cache = res.headers.get("X-Nef-Speech-Cache") || "miss";
    const waitMs = Date.now() - waitStarted;
    const bytes = await res.arrayBuffer();
    const buffer = await ctx.decodeAudioData(bytes.slice(0));
    speechStatus = "ready";
    stopSpeechPoll();
    const synth = (wallMs / 1000).toFixed(1);
    const waited = (waitMs / 1000).toFixed(1);
    setStatus(
      cache === "hit"
        ? `Playing cached voice (synth ${synth}s, wait ${waited}s).`
        : `Playing… synth ${synth}s, wait ${waited}s.`,
    );
    await playAudioBuffer(ctx, buffer);
    setStatus(
      cache === "hit"
        ? `Played from cache. Synth was ${synth}s; click wait ${waited}s.`
        : `Spoken in ${synth}s on this Mac.`,
    );
  } catch (error) {
    const name = error && typeof error === "object" ? error.name : "";
    if (name === "NotAllowedError") {
      setStatus("Browser blocked playback. Click Say that once more.", true);
    } else {
      setStatus(error instanceof Error ? error.message : String(error), true);
    }
  } finally {
    speaking = false;
    setSayEnabled(Boolean(lastAssistantId));
  }
});

els.prompt.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    els.form.requestSubmit();
  }
});

function stripEmotion(text) {
  return text.replace(/\[emotion:(default|quiet|bright|concerned)\]/i, "").replace(/^\s+/, "");
}

await refreshHealth();
await loadThreads();
els.prompt.focus();
