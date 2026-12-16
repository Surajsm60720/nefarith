import { clockWords, dayOf } from "./calendar-shared.ts";
import type { IntentFields, IntentReminder, Whole } from "./lifeos-intents.ts";

/**
 * LifeOS read-backs in Japanese, for a chat in Japanese (16 Dec, a real-model run: her own Japanese read-back,
 * then the hub's English one after it). The same facts as `addReadBack` and `editReadBack`, in the same order.
 */

/** The owner wrote in Japanese: kana, or kanji with no Latin words around them. */
export function speaksJapanese(text: string): boolean {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return true;
  return /\p{Script=Han}/u.test(text) && !/[A-Za-z]{3,}/.test(text.replace(/LifeOS|Genshin|Honkai|Star\s?Rail|Wuthering|Waves|wuwa/gi, ""));
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
/** "12月17日(木)". */
function dayJa(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  const weekday = new Date(Date.parse(`${date}T12:00:00Z`)).getUTCDay();
  return `${month}月${day}日(${WEEKDAYS[weekday]})`;
}

/** "12月17日(木) 終日", "12月17日(木) 18:00〜19:00". */
function whenJa(whole: Pick<Whole, "startMs" | "isAllDay" | "durationSeconds">, timeZone: string): string {
  const seconds = whole.durationSeconds ?? 0;
  const first = dayOf(whole.startMs, timeZone);
  if (whole.isAllDay) {
    const last = seconds > 86_400 ? dayOf(whole.startMs + seconds * 1000 - 1, timeZone) : first;
    return last > first ? `${dayJa(first)}〜${dayJa(last)} 終日` : `${dayJa(first)} 終日`;
  }
  const start = `${dayJa(first)} ${clockWords(whole.startMs, timeZone)}`;
  if (seconds <= 0) return start;
  const endMs = whole.startMs + seconds * 1000;
  const endDay = dayOf(endMs, timeZone);
  return `${start}〜${endDay === first ? "" : `${dayJa(endDay)} `}${clockWords(endMs, timeZone)}`;
}

const GAMES: Record<string, string> = { "Genshin Impact": "原神", "Honkai Star Rail": "崩壊：スターレイル", "Wuthering Waves": "鳴潮" };
const KINDS: Record<string, string> = { Anime: "アニメ", Manga: "マンガ", Manhwa: "マンファ", Book: "本", Show: "番組" };
const TYPES: Record<string, string> = {
  bannerWindow: "ガチャ期間",
  updateRelease: "アップデート",
  inGameEvents: "ゲーム内イベント",
  livestream: "生放送",
  dailies: "デイリー",
  weeklies: "ウィークリー",
  preInstall: "事前ダウンロード",
};

function kindJa(whole: Pick<Whole, "category" | "subCategory" | "eventType">): string {
  if (whole.category === "irl") return "IRLの予定";
  const sub = whole.subCategory ? (GAMES[whole.subCategory] ?? KINDS[whole.subCategory] ?? whole.subCategory) : whole.category;
  return whole.eventType ? `${sub}・${TYPES[whole.eventType] ?? whole.eventType}` : sub;
}

function repeatJa(recurrence: Whole["recurrence"]): string {
  if (!recurrence) return "";
  const n = recurrence.interval > 1 ? recurrence.interval : 1;
  const unit = { daily: "日", weekly: "週", monthly: "月", everyNMonths: "月" }[recurrence.frequency] ?? recurrence.frequency;
  const base = n > 1 ? `${n}${unit === "月" ? "か月" : unit}ごと` : `毎${unit}`;
  const days = recurrence.daysOfWeek?.length ? `（${recurrence.daysOfWeek.map((day) => `${WEEKDAYS[day - 1] ?? day}曜`).join("・")}）` : "";
  return `${base}${days}に繰り返し`;
}

function reminderJa(reminders: readonly IntentReminder[] | undefined, timeZone: string): string {
  if (!reminders?.length) return "";
  const one = (reminder: IntentReminder) => {
    const at = reminder.triggerDate ? clockWords(Date.parse(reminder.triggerDate), timeZone) : "";
    switch (reminder.triggerKind) {
      case "relativeToStart": {
        const minutes = Math.round((reminder.triggerInterval ?? 0) / 60);
        if (minutes === 0) return "開始時";
        const size = Math.abs(minutes) % 60 === 0 ? `${Math.abs(minutes) / 60}時間` : `${Math.abs(minutes)}分`;
        return `開始${size}${minutes < 0 ? "前" : "後"}`;
      }
      case "fixedTime":
        return `${at}`;
      case "ifNotCompletedBy":
        return `${at}までに未完了なら`;
      case "fixedDateTime":
        return reminder.triggerDate ? `${dayJa(dayOf(Date.parse(reminder.triggerDate), timeZone))} ${at}` : "一度";
      case "relativeToEnd": {
        const days = Math.round(-(reminder.triggerInterval ?? 0) / 86_400);
        return `${days ? `終了${days}日前` : "最終日"}${at ? ` ${at}` : ""}`;
      }
    }
  };
  return `通知：${reminders.map(one).join("と")}`;
}

const quote = (text: string, max = 80) => `「${text.length > max ? `${text.slice(0, max - 1)}…` : text}」`;
const placesJa = (places: Whole["locations"]) => places.map((place) => place.name).join("と");
const expensesJa = (expenses: Whole["expenses"]) =>
  expenses ? [...expenses.lines.map((entry) => `${entry.title || "項目"} ${entry.amount}`), ...expenses.balances.map((entry) => `${entry.person}の立替 ${entry.amount}`)].join("、") : "";

/** 「海灯祭」を追加：12月17日(木) 終日、原神・ガチャ期間、一回きり、通知なし、メモなし */
export function addReadBackJa(whole: Whole, timeZone: string): string {
  const parts = [`${whenJa(whole, timeZone)}`, kindJa(whole)];
  const irl = whole.category === "irl";
  if (whole.locations.length) parts.push(`場所：${placesJa(whole.locations)}`);
  else if (irl) parts.push("場所なし");
  if (whole.expenses) parts.push(`費用：${expensesJa(whole.expenses)}`);
  else if (irl && !whole.recurrence) parts.push("費用なし");
  parts.push(whole.recurrence ? repeatJa(whole.recurrence) : "一回きり");
  parts.push(whole.notifications?.length ? reminderJa(whole.notifications, timeZone) : "通知なし");
  parts.push(whole.notes ? `メモ${quote(whole.notes.replace(/\s+/g, " ").trim())}` : "メモなし");
  return `${quote(whole.title)}を追加：${parts.join("、")}`;
}

/** 「海灯祭」(12月17日(木) 終日)を変更：18:00からに… */
export function editReadBackJa(fields: IntentFields, whole: Whole, before: Whole, timeZone: string): string {
  const changes: string[] = [];
  if (fields.title !== undefined) changes.push(`名前を${quote(whole.title)}に`);
  if (fields.start !== undefined || fields.isAllDay !== undefined || fields.durationSeconds !== undefined) changes.push(`日時を${whenJa(whole, timeZone)}に`);
  if (fields.category !== undefined || fields.subCategory !== undefined || fields.eventType !== undefined) changes.push(`種類を${kindJa(whole)}に`);
  if (fields.locations !== undefined) changes.push(whole.locations.length ? `場所を${placesJa(whole.locations)}に` : "場所なし");
  if (fields.expenses !== undefined) changes.push(whole.expenses ? `費用を${expensesJa(whole.expenses)}に` : "費用なし");
  if (fields.recurrence !== undefined) changes.push(whole.recurrence ? repeatJa(whole.recurrence) : "繰り返しなし");
  if (fields.notes !== undefined) changes.push(whole.notes ? `メモを${quote(whole.notes)}に` : "メモなし");
  if (fields.notifications !== undefined) changes.push(fields.notifications.length ? reminderJa(fields.notifications, timeZone) : "通知なし");
  return `${quote(before.title)}（${whenJa(before, timeZone)}）を変更：${changes.join("、")}`;
}

