import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { lazyPanel, PanelBoundary, PanelLoading } from "./lazyPanel.tsx";
import type { CastAgent } from "./cast.ts";
import { ShortNamesEditor } from "./ShortNamesEditor.tsx";
import { TalkOverSetting } from "./TalkOverSetting.tsx";
import { GLASS_DEFAULT, GLASS_MAX, GLASS_MIN, storedGlass, storeGlass } from "./replyGlass.ts";
import { nativePlatform, postNative } from "./nativeBridge.ts";
import {
  type HubSettings,
  type ReplyLanguage,
  type VoiceFilesReport,
  LOOK_SWITCHES,
  REPLY_LANGUAGES,
  chatLabel,
  referencesLine,
  voiceFileLine,
} from "./settings.ts";

// Browsers only (the Mac app has its own Settings › Connections and › iPhone), so the Mac's page never loads them.
// They start loading with this panel, so they're usually there by the time it shows.
const ConnectorsPanel = lazyPanel(async () => (await import("./ConnectorsPanel.tsx")).ConnectorsPanel, { preload: !nativePlatform() });
const PhonesPanel = lazyPanel(async () => (await import("./PhonesPanel.tsx")).PhonesPanel, { preload: !nativePlatform() });

type Props = {
  refreshKey?: number;
  /** "Speak replies" changed here: the page's Voice switch follows. */
  onSpeakReplies?: (on: boolean) => void;
  /** Bumped when a connector changed anywhere (a `connectors` event): Connections reload. */
  connectorsKey?: number;
  /** Bumped to scroll Connections into view (open_view settings.connectors). */
  showConnections?: number;
  /** The cast, for "What you call them" (in a browser; the Mac app has it in Settings › Shortcuts). */
  cast?: readonly CastAgent[];
  /** A short name changed: the page reloads the cast. */
  onCastChanged?: () => void;
};

/** The last open_view settings.connectors already scrolled to, so reopening the tab doesn't jump again. */
let connectionsShownAt = 0;

/**
 * Settings every surface shares, kept by the hub (/api/settings): the voice set,
 * speaking replies and the reply language, and, in a browser, the connections. Keys, shortcuts and permissions
 * belong to the machine, so they stay in the Mac app; inside it, a button opens its Settings window.
 */
export function SettingsPanel({ refreshKey = 0, onSpeakReplies, connectorsKey = 0, showConnections = 0, cast, onCastChanged }: Props) {
  const [settings, setSettings] = useState<HubSettings | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const native = nativePlatform() === "macos";
  const panelRef = useRef<HTMLElement | null>(null);

  // Asked for by name: bring Connections up once the section is there (once per ask, not on every reopen).
  useEffect(() => {
    if (showConnections <= connectionsShownAt) return;
    connectionsShownAt = showConnections;
    const frame = requestAnimationFrame(() => {
      const section = panelRef.current?.querySelector<HTMLElement>("#settings-connections");
      section?.scrollIntoView({ block: "start", behavior: "auto" });
      section?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [showConnections]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      if (!res.ok) throw new Error(`Settings didn't load (${res.status}).`);
      setSettings((await res.json()) as HubSettings);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  // Which voice files are on the hub's machine (read-only; downloads happen on that machine).
  const [files, setFiles] = useState<VoiceFilesReport | null>(null);
  const [filesError, setFilesError] = useState("");
  const [checking, setChecking] = useState(false);
  const loadFiles = useCallback(async (again = false) => {
    setChecking(again);
    try {
      const res = await fetch(`/api/voice/models${again ? "?refresh=1" : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`Voice files didn't load (${res.status}).`);
      setFiles((await res.json()) as VoiceFilesReport);
      setFilesError("");
    } catch (failure) {
      setFilesError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles, refreshKey]);

  async function chooseSpeakReplies(on: boolean) {
    if (!settings?.speakReplies || saving) return;
    // Already the house choice: nothing to save, but this page still follows it (its Voice switch may differ).
    if (settings.speakReplies.value === on && settings.speakReplies.source === "owner") {
      onSpeakReplies?.(on);
      return;
    }
    if (await save({ speakReplies: on })) onSpeakReplies?.(on);
  }

  async function chooseLanguage(replyLanguage: ReplyLanguage) {
    if (!settings?.replyLanguage || saving || settings.replyLanguage.value === replyLanguage) return;
    await save({ replyLanguage });
  }

  async function save(patch: Record<string, string | boolean>): Promise<boolean> {
    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      const body = (await res.json().catch(() => ({}))) as { settings?: HubSettings; error?: string };
      if (!res.ok || !body.settings) throw new Error(body.error || `That didn't save (${res.status}).`);
      setSettings(body.settings);
      setError("");
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <section ref={panelRef} className="settings-panel" aria-label="Settings">
      <div className="logs-head">
        <div>
          <p className="logs-title">Settings</p>
          <p className="logs-sub">Shared by every device that opens this hub.</p>
        </div>
      </div>

      {settings?.speakReplies ? (
        <fieldset className="settings-group" disabled={saving}>
          <legend className="settings-legend">Replies</legend>
          <div className="settings-choices" role="radiogroup" aria-label="Replies">
            {[
              { on: true, title: "Speak them", body: "She says each reply out loud." },
              { on: false, title: "Text only", body: "Play any reply when you want to hear it." },
            ].map((choice) => {
              const selected = settings.speakReplies?.value === choice.on;
              return (
                <button
                  key={choice.title}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`settings-choice${selected ? " active" : ""}`}
                  onClick={() => void chooseSpeakReplies(choice.on)}
                >
                  <span className="settings-choice-title">{choice.title}</span>
                  <span className="settings-choice-body">{choice.body}</span>
                </button>
              );
            })}
          </div>
          <p className="logs-note">How every device starts. Speak replies here, in the menu under her name on the stage, changes this device until the page reloads.</p>
        </fieldset>
      ) : null}

      {settings?.replyLanguage ? (
        <fieldset className="settings-group" disabled={saving}>
          <legend className="settings-legend">Reply language</legend>
          <div className="settings-choices" role="radiogroup" aria-label="Reply language">
            {REPLY_LANGUAGES.map((language) => {
              const selected = settings.replyLanguage?.value === language.id;
              return (
                <button
                  key={language.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`settings-choice${selected ? " active" : ""}`}
                  onClick={() => void chooseLanguage(language.id)}
                >
                  <span className="settings-choice-title">{language.title}</span>
                  <span className="settings-choice-body">{language.body}</span>
                </button>
              );
            })}
          </div>
          <p className="logs-note">Replies in, in the menu under her name on the stage, changes one chat.</p>
        </fieldset>
      ) : null}

      {error ? (
        <p className="logs-error" role="alert">
          {error}
        </p>
      ) : null}

      {native ? null : <TalkOverSetting />}

      {native ? null : <ReplyGlassSetting />}

      <VoiceFiles
        report={files}
        error={filesError}
        native={native}
        checking={checking}
        onCheck={() => void loadFiles(true)}
      />

      {settings?.lookScreen && settings.lookCamera ? (
        <fieldset className="settings-group" disabled={saving}>
          <legend className="settings-legend">Screen and camera</legend>
          <ul className="look-switches">
            {LOOK_SWITCHES.map((item) => {
              const on = settings[item.key]?.value === "on";
              return (
                <li key={item.key} className="look-switch">
                  <span className="settings-choice-title">
                    {item.title}: {on ? "on" : "off"}
                  </span>
                  <span className="settings-choice-body">{item.body}</span>
                  {on ? (
                    <button type="button" className="btn" onClick={() => void save({ [item.key]: "off" })}>
                      Turn off
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p className="logs-note">
            Only when you ask in the Nefarith app on the Mac, never from a phone. The picture goes to your chat model
            {settings.chat ? ` (${chatLabel(settings.chat.value)})` : ""}
            {settings.lookTo ? (
              <>
                {" "}at <code>{settings.lookTo.host}</code>
                {settings.lookTo.viaGateway ? " (your gateway, which passes it on to Anthropic and may keep it in its cache for up to an hour)" : ""}
              </>
            ) : null}{" "}
            for that one answer; Nefarith doesn't keep it. Changing the chat model here turns both off. Turn them on in the Mac app's Settings, under
            Permissions.
          </p>
        </fieldset>
      ) : null}

      {settings?.chat ? (
        <div className="settings-group">
          <p className="settings-legend">Chat</p>
          <p className="settings-value">{chatLabel(settings.chat.value)}</p>
          {settings.chat.value.provider !== "anthropic" ? (
            <p className="logs-note">The companions are written for Claude, so they may feel a little different on this model.</p>
          ) : null}
        </div>
      ) : null}

      {/* The Mac app has this in its own Settings › Shortcuts. */}
      {native || !cast?.length ? null : <ShortNamesEditor cast={cast} onChanged={onCastChanged} />}

      {native ? null : (
        <PanelBoundary
          what="Connections"
          onRetry={() => {
            ConnectorsPanel.reload();
            PhonesPanel.reload();
          }}
        >
          <Suspense fallback={<PanelLoading />}>
            <ConnectorsPanel refreshKey={refreshKey + connectorsKey} native={false} />
            <PhonesPanel />
          </Suspense>
        </PanelBoundary>
      )}

      <div className="settings-group">
        <p className="settings-legend">Chat model, keys, shortcuts and permissions</p>
        {native ? (
          <button type="button" className="btn" onClick={() => postNative({ type: "open", view: "settings" })}>
            Open Mac Settings
          </button>
        ) : (
          <p className="logs-note">These stay on the Mac that runs the hub, in the Nefarith app's Settings.</p>
        )}
      </div>
    </section>
  );
}

/** The voice files, as the voice CLI sees them on the hub's machine. */
function VoiceFiles({
  report,
  error,
  native,
  checking,
  onCheck,
}: {
  report: VoiceFilesReport | null;
  error: string;
  native: boolean;
  checking: boolean;
  onCheck: () => void;
}) {
  const command = "npm run voices:download";
  const items = report?.available ? report.items : [];
  const lines = items.map((item) => ({ item, ...voiceFileLine(item) }));
  const allReady = report?.available === true && lines.every((line) => line.ok);

  return (
    <div className="settings-group">
      <p className="settings-legend">Voice files</p>
      {error ? <p className="logs-error">{error}</p> : null}
      {!report && !error ? <p className="logs-note">Looking…</p> : null}
      {report && !report.available ? (
        <>
          <p className="logs-note">{report.reason} Set it up once, in the Nefarith folder:</p>
          <code className="settings-command">{report.setup}</code>
          <p className="logs-note">Then download the voices:</p>
          <code className="settings-command">{command}</code>
        </>
      ) : null}
      {report?.available ? (
        <>
          <ul className="voice-files">
            {lines.map(({ item, text, ok }) => (
              <li key={item.key} className="voice-file">
                <span className="voice-file-title">{item.title}</span>
                <span className={`voice-file-state${ok ? "" : " warn"}`}>{text}</span>
              </li>
            ))}
          </ul>
          <p className="logs-note">{referencesLine(report.references)}</p>
          {allReady ? null : native ? (
            <p className="logs-note">Download or repair them in the Mac app's Settings, under Voice.</p>
          ) : (
            <>
              <p className="logs-note">To download or repair what's missing, run this in the Nefarith folder on the hub's machine:</p>
              <code className="settings-command">{command}</code>
            </>
          )}
          <button type="button" className="btn" onClick={onCheck} disabled={checking} aria-busy={checking || undefined}>
            {checking ? "Checking…" : "Check again"}
          </button>
        </>
      ) : null}
    </div>
  );
}

/**
 * Settings › Appearance › Reply box, for this browser (the Mac app has its own slider): how much
 * of her shows through the glass behind her words and the message box (replyGlass.ts).
 */
function ReplyGlassSetting() {
  const [glass, setGlass] = useState(() => storedGlass() ?? GLASS_DEFAULT);
  return (
    <fieldset className="settings-group">
      <legend className="settings-legend">Reply box</legend>
      <label className="glass-setting">
        <span className="glass-setting-label">How much of her shows through behind her words and the message box.</span>
        <span className="glass-setting-row">
          <span className="glass-setting-end" aria-hidden="true">Clearer</span>
          <input
            type="range"
            min={GLASS_MIN}
            max={GLASS_MAX}
            step={5}
            value={glass}
            aria-valuetext={`${glass} percent`}
            onChange={(event) => {
              const next = Number(event.target.value);
              setGlass(next);
              storeGlass(next);
            }}
          />
          <span className="glass-setting-end" aria-hidden="true">Solid</span>
          <output className="glass-setting-value">{glass} %</output>
        </span>
      </label>
      <p className="logs-note">On this device only.</p>
    </fieldset>
  );
}
