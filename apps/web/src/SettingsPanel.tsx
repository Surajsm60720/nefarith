import { useCallback, useEffect, useState } from "react";
import { nativePlatform, postNative } from "./nativeBridge.ts";
import { type HubSettings, VOICE_SETS, chatLabel, sourceNote } from "./settings.ts";

type Props = {
  refreshKey?: number;
};

/**
 * Settings every surface shares, kept by the hub (/api/settings): the voice set
 * today. Keys, shortcuts and permissions belong to the machine, so they stay in
 * the Mac app; inside it, a button opens its Settings window.
 */
export function SettingsPanel({ refreshKey }: Props) {
  const [settings, setSettings] = useState<HubSettings | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const native = nativePlatform() === "macos";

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

  async function choose(speech: string) {
    if (!settings || saving || settings.speech.value === speech) return;
    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ speech }),
      });
      const body = (await res.json().catch(() => ({}))) as { settings?: HubSettings; error?: string };
      if (!res.ok || !body.settings) throw new Error(body.error || `That didn't save (${res.status}).`);
      setSettings(body.settings);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="settings-panel" aria-label="Settings">
      <div className="logs-head">
        <div>
          <p className="logs-title">Settings</p>
          <p className="logs-sub">Shared by every device that opens this hub.</p>
        </div>
      </div>

      <fieldset className="settings-group" disabled={!settings || saving}>
        <legend className="settings-legend">Voices</legend>
        <div className="settings-choices" role="radiogroup" aria-label="Voices">
          {VOICE_SETS.map((set) => {
            const selected = settings?.speech.value === set.id;
            return (
              <button
                key={set.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`settings-choice${selected ? " active" : ""}`}
                onClick={() => void choose(set.id)}
              >
                <span className="settings-choice-title">{set.title}</span>
                <span className="settings-choice-body">{set.body}</span>
              </button>
            );
          })}
        </div>
        {settings ? <p className="logs-note">{sourceNote(settings.speech.source)} Changes apply to the next line she says.</p> : null}
      </fieldset>

      {error ? (
        <p className="logs-error" role="alert">
          {error}
        </p>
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

      <div className="settings-group">
        <p className="settings-legend">Chat model, keys, shortcuts and permissions</p>
        {native ? (
          <button type="button" className="ghost" onClick={() => postNative({ type: "open", view: "settings" })}>
            Open Mac Settings
          </button>
        ) : (
          <p className="logs-note">These stay on the Mac that runs the hub, in the Nefarith app's Settings.</p>
        )}
      </div>
    </section>
  );
}
