import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import type { CastAgent } from "./cast.ts";
import { Face } from "./faces.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { useMoodWord } from "./moodWords.ts";

/*
 * The chips over the stage, after the iPhone's StageChrome (apps/ios/src/components/stage):
 * her face and name at the top left (open it for the cast), the time of day for a few seconds
 * when the page opens, and Listening with a timer while you talk.
 */

/** The time of day, by this device's clock, as the iPhone's TimeChip says it. */
export function timeOfDay(hour: number): { label: string; icon: IconName } {
  if (hour >= 5 && hour < 12) return { label: "Morning", icon: "sun" };
  if (hour >= 12 && hour < 17) return { label: "Afternoon", icon: "haze" };
  if (hour >= 17 && hour < 21) return { label: "Evening", icon: "sunset" };
  if (hour >= 21) return { label: "Night", icon: "moon" };
  return { label: "Late night", icon: "moonStars" };
}

/** Seconds as m:ss ("0:04"). */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** True for the first few seconds after the page opens (and again when it comes back into view), like the iPhone's opening moment. */
export function useOpeningMoment(ms = 8000): { showing: boolean; hour: number } {
  const [moment, setMoment] = useState(() => ({ showing: true, hour: new Date().getHours() }));
  useEffect(() => {
    let timer = window.setTimeout(() => setMoment((now) => ({ ...now, showing: false })), ms);
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      // Back after a real while away (not a quick switch): greet with the time again.
      if (hiddenAt && Date.now() - hiddenAt > 10 * 60_000) {
        window.clearTimeout(timer);
        setMoment({ showing: true, hour: new Date().getHours() });
        timer = window.setTimeout(() => setMoment((now) => ({ ...now, showing: false })), ms);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms]);
  return moment;
}

/** Whole seconds since listening began; 0 when not listening. */
export function useListenSeconds(listening: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!listening) return;
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds((Date.now() - started) / 1000), 1000);
    return () => window.clearInterval(timer);
  }, [listening]);
  return seconds;
}

export function TimeChip({ hour }: { hour: number }) {
  const time = timeOfDay(hour);
  return (
    <span className="chip glass-chip time-chip">
      <Icon name={time.icon} size={17} className="time-chip-icon" />
      <span>{time.label}</span>
    </span>
  );
}

export function ListeningChip({ seconds }: { seconds: number }) {
  return (
    <span className="chip glass-chip listening-chip">
      <span className="listening-dot" aria-hidden="true" />
      <span className="listening-label">Listening</span>
      <span className="listening-time" aria-hidden="true">
        {clock(seconds)}
      </span>
    </span>
  );
}

type NameChipProps = {
  agent: CastAgent;
  cast: CastAgent[];
  /** Picking someone (or opening the menu) waits while you talk. */
  listening: boolean;
  onPick: (id: CastAgent["id"]) => void;
  onInvite?: () => void;
  busy: boolean;
  voiceOn: boolean;
  onVoice: () => void;
  locale: "en" | "jp";
  onLocale: (locale: "en" | "jp") => void;
};

/**
 * Her face, name and mood on glass at the top left. It opens the cast as a glass menu (faces, a
 * check on whoever is here), then Invite everyone, then this chat's voice and reply language.
 */
/**
 * Open and close for a glass menu under a button: Escape and a press outside close it (focus back
 * on the button), the checked row (else the first) takes focus on open, it closes while listening,
 * and up and down move between its items.
 */
function useGlassMenu(
  open: boolean,
  setOpen: (open: boolean) => void,
  root: RefObject<HTMLDivElement | null>,
  button: RefObject<HTMLButtonElement | null>,
  listening: boolean,
) {
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key);
    const menu = root.current;
    (menu?.querySelector<HTMLElement>(".cast-row[aria-checked='true']") ?? menu?.querySelector<HTMLElement>(".cast-row:not([disabled]), .cast-row button"))?.focus();
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key);
    };
  }, [open, setOpen, root, button]);

  useEffect(() => {
    if (listening) setOpen(false);
  }, [listening, setOpen]);

  return (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...(root.current?.querySelectorAll<HTMLElement>(".glass-menu button:not([disabled])") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };
}

type VoiceProps = {
  voiceOn: boolean;
  onVoice: () => void;
  locale: "en" | "jp";
  onLocale: (locale: "en" | "jp") => void;
  busy: boolean;
};

/** Speak replies here, and the reply language: in the name chip's menu, or the voice menu. */
function VoiceRows({ voiceOn, onVoice, locale, onLocale, busy }: VoiceProps) {
  return (
    <>
      <button type="button" role="menuitemcheckbox" aria-checked={voiceOn} className="cast-row cast-row-quiet" onClick={onVoice}>
        <span className="cast-row-glyph">
          <Icon name="speaker" size={17} />
        </span>
        <span className="cast-row-name">Speak replies here</span>
        <span className={`mini-switch${voiceOn ? " on" : ""}`} aria-hidden="true" />
      </button>
      <div className="cast-row cast-row-quiet cast-row-static" role="group" aria-label="Reply language for this chat">
        <span className="cast-row-name">Replies in</span>
        <span className="mini-seg">
          <button type="button" role="menuitemradio" aria-checked={locale === "en"} disabled={busy} onClick={() => onLocale("en")}>
            English
          </button>
          <button type="button" role="menuitemradio" aria-checked={locale === "jp"} disabled={busy} onClick={() => onLocale("jp")}>
            日本語
          </button>
        </span>
      </div>
    </>
  );
}

/**
 * The same voice and language rows behind a round speaker button in the top bar, for when the name
 * chip isn't there (at a roundtable, or before the cast has loaded).
 */
export function VoiceMenu({ listening, ...voice }: VoiceProps & { listening: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const onMenuKey = useGlassMenu(open, setOpen, root, button, listening);
  return (
    <div className="voice-menu-wrap" ref={root}>
      <button
        ref={button}
        type="button"
        className="round-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="voice-menu"
        aria-label="Voice and reply language"
        title="Voice and reply language"
        onClick={() => setOpen(!open)}
      >
        <Icon name="speaker" size={19} />
      </button>
      {open ? (
        <div className="cast-menu glass-menu voice-menu" id="voice-menu" role="menu" aria-label="Voice and reply language" onKeyDown={onMenuKey}>
          <VoiceRows {...voice} />
        </div>
      ) : null}
    </div>
  );
}

export function NameChip({ agent, cast, listening, onPick, onInvite, busy, voiceOn, onVoice, locale, onLocale }: NameChipProps) {
  const [open, setOpen] = useState(false);
  const mood = useMoodWord(agent.id);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const onMenuKey = useGlassMenu(open, setOpen, root, button, listening);

  return (
    <div className="name-chip-wrap" ref={root}>
      <button
        ref={button}
        type="button"
        className="chip glass-chip name-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="cast-menu"
        aria-label={`${agent.displayName}${mood ? `, ${mood.en.toLowerCase()}` : ""}. Choose who's here`}
        disabled={listening}
        onClick={() => setOpen((was) => !was)}
      >
        <Face agent={agent} size={30} />
        <span className="name-chip-name">{agent.displayName}</span>
        {mood ? (
          <span className="name-chip-mood" style={{ color: mood.caption }}>
            {mood.en}
          </span>
        ) : null}
        <Icon name={open ? "chevronUp" : "chevronDown"} size={13} className="name-chip-chevron" />
      </button>
      {open ? (
        <div className="cast-menu glass-menu" id="cast-menu" role="menu" aria-label="Who's here" onKeyDown={onMenuKey}>
          {cast.map((member) => {
            const here = member.id === agent.id;
            return (
              <button
                key={member.id}
                type="button"
                role="menuitemradio"
                aria-checked={here}
                className="cast-row"
                onClick={() => {
                  setOpen(false);
                  if (!here) onPick(member.id);
                }}
              >
                <Face agent={member} size={28} />
                <span className="cast-row-name">{member.displayName}</span>
                {here ? <Icon name="check" size={16} className="cast-row-check" /> : null}
              </button>
            );
          })}
          {onInvite ? (
            <>
              <span className="glass-menu-rule" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="cast-row cast-row-quiet"
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  onInvite();
                }}
              >
                <span className="cast-row-glyph">
                  <Icon name="people" size={17} />
                </span>
                <span className="cast-row-name">Invite everyone</span>
              </button>
            </>
          ) : null}
          <span className="glass-menu-rule" role="separator" />
          <VoiceRows voiceOn={voiceOn} onVoice={onVoice} locale={locale} onLocale={onLocale} busy={busy} />
        </div>
      ) : null}
    </div>
  );
}
