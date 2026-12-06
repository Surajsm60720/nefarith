import { useEffect, useState } from "react";
import type { CastAgent } from "./cast.ts";
import { checkShortName, defaultNameOf, SHORT_NAME_MAX, shortNameKey, shortNameMemory } from "./shortNames.ts";

type Props = {
  cast: readonly CastAgent[];
  /** A name was saved: the page reloads the cast. */
  onChanged?: () => void;
};

/**
 * What you call them: one row per companion, her full name and the short
 * name you use for her. Each is a `name.<id>` memory on the hub (her default
 * until you pick another), which the Mac app's Settings › Shortcuts edits too.
 */
export function ShortNamesEditor({ cast, onChanged }: Props) {
  return (
    <div className="settings-group">
      <p className="settings-legend" id="short-names-legend">
        What you call them
      </p>
      <ul className="short-names" aria-labelledby="short-names-legend">
        {cast.map((agent) => (
          <ShortNameRow key={agent.id} agent={agent} cast={cast} onChanged={onChanged} />
        ))}
      </ul>
      <p className="logs-note">Say or type it to call her in. Her full name still works.</p>
    </div>
  );
}

function ShortNameRow({ agent, cast, onChanged }: { agent: CastAgent; cast: readonly CastAgent[]; onChanged?: () => void }) {
  const defaultName = defaultNameOf(agent);
  const saved = agent.shortName;
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(saved), [saved]);

  const dirty = draft.trim() !== saved;
  const custom = saved.toLowerCase() !== defaultName.toLowerCase();
  const inputId = `short-name-${agent.id}`;

  async function apply(typed: string) {
    const check = checkShortName(agent, typed, cast);
    if (!check.ok) {
      setError(check.why);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/memories", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "preference", key: shortNameKey(agent.id), content: shortNameMemory(agent, check.name) }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `That didn't save (${res.status}).`);
      }
      setDraft(check.name);
      setError("");
      onChanged?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="short-name">
      <form
        className="short-name-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty) void apply(draft);
        }}
      >
        <label className="short-name-full" htmlFor={inputId}>
          {agent.displayName}
        </label>
        <input
          id={inputId}
          className="short-name-input"
          value={draft}
          placeholder={defaultName}
          maxLength={SHORT_NAME_MAX}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          aria-describedby={error ? `${inputId}-error` : undefined}
          aria-invalid={error ? true : undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            setError("");
          }}
        />
        {dirty ? (
          <button type="submit" className="btn" disabled={busy} aria-busy={busy || undefined}>
            Save
          </button>
        ) : custom ? (
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void apply(defaultName)}>
            Use “{defaultName}”
          </button>
        ) : null}
      </form>
      {error ? (
        <p className="logs-error" id={`${inputId}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}
