import { useEffect, useState } from "react";
import { MOODS, type Mood } from "./moods.ts";
import { setStageMood, stageMoodFor } from "./stageMood.ts";

/** Dev-only: shown with `?moods` in the URL, so every mood can be auditioned on every companion. */
export function moodPickerEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("moods");
}

type Props = {
  agentId: string;
  name: string;
  /** Pretend she is talking, to check moods against lip sync. */
  talking: boolean;
  onTalking: (next: boolean) => void;
};

export function MoodPicker({ agentId, name, talking, onTalking }: Props) {
  const [mood, setMood] = useState<Mood>(() => stageMoodFor(agentId)?.mood ?? "neutral");
  const [intensity, setIntensity] = useState(() => stageMoodFor(agentId)?.intensity ?? 0.8);
  // Folded on phones so it never sits over the stage controls; one tap opens it.
  const [open, setOpen] = useState(() => typeof window === "undefined" || window.innerWidth >= 600);

  useEffect(() => {
    const now = stageMoodFor(agentId);
    setMood(now?.mood ?? "neutral");
  }, [agentId]);

  function pick(next: Mood, level = intensity) {
    setMood(next);
    setStageMood({ agentId, mood: next, intensity: level });
  }

  return (
    <div
      role="group"
      aria-label={`Mood audition for ${name}`}
      style={{
        // Right edge, mid-height: clear of the cast tokens and the dialogue on phones.
        position: "absolute",
        top: "58%",
        right: 8,
        transform: "translateY(-50%)",
        zIndex: 30,
        display: "flex",
        flexDirection: "column",
        width: open ? 112 : "auto",
        gap: 4,
        alignItems: "stretch",
        padding: 6,
        borderRadius: 10,
        background: "rgba(10, 10, 16, 0.72)",
        color: "#fff",
        font: "12px/1.2 system-ui, sans-serif",
        pointerEvents: "auto",
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        style={{ minHeight: 28, padding: "4px 8px", border: 0, background: "transparent", color: "#fff", font: "inherit", fontWeight: 600, textAlign: "left", cursor: "pointer" }}
      >
        Moods {open ? "▾" : "▸"}
      </button>
      {open && MOODS.map((name) => (
        <button
          key={name}
          type="button"
          data-mood={name}
          aria-pressed={mood === name}
          onClick={() => pick(name)}
          style={{
            minHeight: 28,
            textAlign: "left",
            padding: "4px 8px",
            borderRadius: 7,
            border: "1px solid rgba(255,255,255,0.25)",
            background: mood === name ? "#fff" : "transparent",
            color: mood === name ? "#111" : "#fff",
            cursor: "pointer",
            font: "inherit",
          }}
        >
          {name}
        </button>
      ))}
      {open ? (
        <>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        Intensity
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          style={{ width: "100%" }}
          value={intensity}
          onChange={(event) => {
            const level = Number(event.currentTarget.value);
            setIntensity(level);
            pick(mood, level);
          }}
        />
        <output style={{ width: 28 }}>{intensity.toFixed(2)}</output>
      </label>
      <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <input type="checkbox" checked={talking} onChange={(event) => onTalking(event.currentTarget.checked)} />
        Talk
      </label>
        </>
      ) : null}
    </div>
  );
}
