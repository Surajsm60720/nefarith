import { dayLabel, hoursIn, relativeDay, type Window } from "./weather-window.ts";
import { clockOf, COMPASS, COMPASS_WORDS, compassIndex, conditions, cyclingWords, deg, hm, max, mean, min, present, sum, tenth, uvWords, wetCode, whole, windWords } from "./weather-words.ts";

export { conditions, cyclingWords, euAqiWords, pollenWords, usAqiWords, uvWords, windWords } from "./weather-words.ts";

/**
 * Weather's answers from one Open-Meteo forecast: hours and days pulled out of its parallel
 * arrays, then worked summaries first (warmest hour, umbrella, wettest days, best time to be
 * outside, best day for laundry, cycling wind) and compact rows after, sized to stay well under
 * the gateway's 4,000-character cap.
 */

// --- The forecast as hours and days ---------------------------------------------------------

export type Forecast = {
  timezone?: string;
  current?: Record<string, unknown>;
  hourly?: { time?: string[]; [key: string]: unknown };
  daily?: { time?: string[]; [key: string]: unknown };
};

export const CURRENT_VARS = ["temperature_2m", "apparent_temperature", "relative_humidity_2m", "precipitation", "weather_code", "cloud_cover", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m", "is_day"];
export const HOURLY_VARS = [
  "temperature_2m",
  "apparent_temperature",
  "precipitation_probability",
  "precipitation",
  "snowfall",
  "weather_code",
  "cloud_cover",
  "relative_humidity_2m",
  "wind_speed_10m",
  "wind_gusts_10m",
  "wind_direction_10m",
  "uv_index",
  "visibility",
  "pressure_msl",
  "is_day",
];
export const DAILY_VARS = [
  "weather_code",
  "temperature_2m_max",
  "temperature_2m_min",
  "apparent_temperature_max",
  "apparent_temperature_min",
  "precipitation_sum",
  "snowfall_sum",
  "precipitation_probability_max",
  "precipitation_hours",
  "sunrise",
  "sunset",
  "daylight_duration",
  "sunshine_duration",
  "uv_index_max",
  "wind_speed_10m_max",
  "wind_gusts_10m_max",
  "wind_direction_10m_dominant",
];

export type Series = { [key: string]: unknown } | undefined;
export const num = (series: Series, key: string, index: number): number | null => {
  const list = series?.[key];
  const value = Array.isArray(list) ? list[index] : undefined;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};
const str = (series: Series, key: string, index: number): string | null => {
  const list = series?.[key];
  return Array.isArray(list) && typeof list[index] === "string" ? (list[index] as string) : null;
};

export type Hour = {
  time: string;
  temp: number | null;
  feels: number | null;
  chance: number | null;
  mm: number;
  snowCm: number;
  code: number | null;
  cloud: number | null;
  humidity: number | null;
  wind: number | null;
  gusts: number | null;
  direction: number | null;
  uv: number | null;
  visibility: number | null;
  pressure: number | null;
  daylight: boolean;
};

export type Day = {
  date: string;
  code: number | null;
  high: number | null;
  low: number | null;
  feelsHigh: number | null;
  feelsLow: number | null;
  mm: number;
  snowCm: number;
  chance: number | null;
  wetHours: number | null;
  sunrise: string | null;
  sunset: string | null;
  daylight: number | null;
  sunshine: number | null;
  uv: number | null;
  wind: number | null;
  gusts: number | null;
  direction: number | null;
  /** From its hours. */
  humidity: number | null;
  cloud: number | null;
  visibility: number | null;
  pressure: number | null;
};

export function hoursOf(forecast: Forecast): Hour[] {
  const series = forecast.hourly;
  return (series?.time ?? []).map((time, index) => ({
    time,
    temp: num(series, "temperature_2m", index),
    feels: num(series, "apparent_temperature", index),
    chance: num(series, "precipitation_probability", index),
    mm: num(series, "precipitation", index) ?? 0,
    snowCm: num(series, "snowfall", index) ?? 0,
    code: num(series, "weather_code", index),
    cloud: num(series, "cloud_cover", index),
    humidity: num(series, "relative_humidity_2m", index),
    wind: num(series, "wind_speed_10m", index),
    gusts: num(series, "wind_gusts_10m", index),
    direction: num(series, "wind_direction_10m", index),
    uv: num(series, "uv_index", index),
    visibility: num(series, "visibility", index),
    pressure: num(series, "pressure_msl", index),
    daylight: num(series, "is_day", index) === 1,
  }));
}

export function daysOf(forecast: Forecast, hours: Hour[] = hoursOf(forecast)): Day[] {
  const series = forecast.daily;
  return (series?.time ?? []).map((date, index) => {
    const own = hours.filter((hour) => hour.time.startsWith(date));
    return {
      date,
      code: num(series, "weather_code", index),
      high: num(series, "temperature_2m_max", index),
      low: num(series, "temperature_2m_min", index),
      feelsHigh: num(series, "apparent_temperature_max", index),
      feelsLow: num(series, "apparent_temperature_min", index),
      mm: num(series, "precipitation_sum", index) ?? 0,
      snowCm: num(series, "snowfall_sum", index) ?? 0,
      chance: num(series, "precipitation_probability_max", index),
      wetHours: num(series, "precipitation_hours", index),
      sunrise: clockOf(str(series, "sunrise", index)),
      sunset: clockOf(str(series, "sunset", index)),
      daylight: num(series, "daylight_duration", index),
      sunshine: num(series, "sunshine_duration", index),
      uv: num(series, "uv_index_max", index),
      wind: num(series, "wind_speed_10m_max", index),
      gusts: num(series, "wind_gusts_10m_max", index),
      direction: num(series, "wind_direction_10m_dominant", index),
      humidity: mean(present(own.map((hour) => hour.humidity))),
      cloud: mean(present(own.map((hour) => hour.cloud))),
      visibility: min(present(own.map((hour) => hour.visibility))),
      pressure: mean(present(own.map((hour) => hour.pressure))),
    };
  });
}

/** The forecast's "now" on the place's clock ("2026-12-06T17:45"). */
export function localNow(forecast: Forecast): string {
  const time = forecast.current?.time;
  if (typeof time !== "string" || time.length < 16) throw new Error("Open-Meteo's answer had no current time");
  return time;
}

// --- Fields ---------------------------------------------------------------------------------

export const FIELDS = ["temperature", "feels_like", "rain", "snow", "cloud", "humidity", "wind", "uv", "visibility", "pressure", "sun", "daylight"] as const;
export type Field = (typeof FIELDS)[number];
export const DEFAULT_HOUR_FIELDS: Field[] = ["temperature", "rain", "wind"];
export const DEFAULT_DAY_FIELDS: Field[] = ["temperature", "rain", "wind", "sun"];

const rainText = (chance: number | null, mm: number) => {
  const amount = mm >= 0.1 ? ` ${tenth(mm)} mm` : "";
  return chance === null ? (amount ? `rain${amount}` : "dry") : `rain ${Math.round(chance)}%${amount}`;
};
const windText = (wind: number | null, gusts: number | null, direction: number | null) =>
  wind === null ? "" : `wind ${Math.round(wind)} km/h${direction !== null && wind >= 6 ? ` ${COMPASS[compassIndex(direction)]}` : ""}${gusts !== null && gusts >= wind + 10 ? `, gusts ${Math.round(gusts)}` : ""}`;

/** One hour as a short line, with the fields asked for. */
export function hourLine(hour: Hour, fields: readonly Field[]): string {
  const parts: string[] = [];
  for (const field of fields) {
    if (field === "temperature") parts.push(deg(hour.temp));
    if (field === "feels_like") parts.push(`feels ${deg(hour.feels)}`);
    if (field === "rain") parts.push(rainText(hour.chance, hour.mm));
    if (field === "snow" && hour.snowCm > 0) parts.push(`snow ${tenth(hour.snowCm)} cm`);
    if (field === "cloud" && hour.cloud !== null) parts.push(`cloud ${Math.round(hour.cloud)}%`);
    if (field === "humidity" && hour.humidity !== null) parts.push(`humidity ${Math.round(hour.humidity)}%`);
    if (field === "wind") parts.push(windText(hour.wind, hour.gusts, hour.direction));
    if (field === "uv" && hour.daylight && hour.uv !== null) parts.push(`UV ${tenth(hour.uv)}`);
    if (field === "visibility" && hour.visibility !== null) parts.push(`visibility ${tenth(hour.visibility / 1000)} km`);
    if (field === "pressure" && hour.pressure !== null) parts.push(`${Math.round(hour.pressure)} hPa`);
  }
  parts.push(conditions(hour.code));
  return parts.filter(Boolean).join(", ");
}

/** One day as a short line, with the fields asked for. */
export function dayLine(day: Day, fields: readonly Field[]): string {
  const parts: string[] = [];
  for (const field of fields) {
    if (field === "temperature") parts.push(`${deg(day.low)} to ${deg(day.high)}`);
    if (field === "feels_like") parts.push(`feels ${deg(day.feelsLow)} to ${deg(day.feelsHigh)}`);
    if (field === "rain") parts.push(rainText(day.chance, day.mm));
    if (field === "snow" && day.snowCm > 0) parts.push(`snow ${tenth(day.snowCm)} cm`);
    if (field === "cloud" && day.cloud !== null) parts.push(`cloud ${Math.round(day.cloud)}%`);
    if (field === "humidity" && day.humidity !== null) parts.push(`humidity ${Math.round(day.humidity)}%`);
    if (field === "wind") parts.push(`${windText(day.wind, day.gusts, day.direction)}`.replace(/^wind/, "wind up to"));
    if (field === "uv" && day.uv !== null) parts.push(`UV ${tenth(day.uv)} ${uvWords(day.uv)}`);
    if (field === "visibility" && day.visibility !== null) parts.push(`visibility down to ${tenth(day.visibility / 1000)} km`);
    if (field === "pressure" && day.pressure !== null) parts.push(`${Math.round(day.pressure)} hPa`);
    if (field === "sun" && day.sunrise && day.sunset) parts.push(`sun ${day.sunrise}–${day.sunset}`);
    if (field === "daylight" && day.daylight !== null) parts.push(`daylight ${hm(day.daylight)}${day.sunshine !== null ? `, sunshine ${hm(day.sunshine)}` : ""}`);
  }
  parts.push(conditions(day.code));
  return parts.filter(Boolean).join(", ");
}

// --- Worked summaries -----------------------------------------------------------------------

/** "today 18:00" / "Sat 12 Dec 18:00" on the place's clock. */
export const when = (time: string, today: string) => {
  const day = relativeDay(time.slice(0, 10), today);
  return day === "today" ? time.slice(11, 16) : `${day} ${time.slice(11, 16)}`;
};

/** Umbrella: yes (likely, or ≥0.5 mm in an hour), maybe (a fair chance), no. */
export function umbrella(hours: Hour[], today: string) {
  const likely = hours.find((hour) => (hour.chance ?? 0) >= 50 || hour.mm >= 0.5);
  const possible = hours.find((hour) => (hour.chance ?? 0) >= 25 || hour.mm >= 0.1);
  const peak = max(hours.map((hour) => hour.chance ?? 0)) ?? 0;
  const total = tenth(sum(hours.map((hour) => hour.mm))) ?? 0;
  if (likely) return { umbrella: "yes" as const, firstLikely: when(likely.time, today), chanceMax: Math.round(peak), totalMm: total };
  if (possible) return { umbrella: "maybe" as const, firstPossible: when(possible.time, today), chanceMax: Math.round(peak), totalMm: total };
  return { umbrella: "no" as const, chanceMax: Math.round(peak), totalMm: total };
}

/** Comfort for being outside, higher is better: dry, near 18 °C feels-like, light wind, daylight. */
function outsideScore(hour: Hour): number {
  const feels = hour.feels ?? hour.temp ?? 18;
  let score = 100 - Math.abs(feels - 18) * 3;
  score -= (hour.chance ?? 0) * 0.8 + hour.mm * 30;
  score -= Math.max(0, (hour.wind ?? 0) - 15) * 1.5;
  if (!hour.daylight) score -= 40;
  if ((hour.uv ?? 0) >= 8) score -= 10;
  return score;
}

/** The best two hours in a row to be outside (a walk, a run), in daylight. */
export function bestTimeOutside(hours: Hour[], today: string) {
  let best: { from: Hour; to: Hour; score: number } | null = null;
  for (let index = 0; index + 1 < hours.length; index += 1) {
    const [a, b] = [hours[index]!, hours[index + 1]!];
    if (!a.daylight || !b.daylight) continue;
    const score = (outsideScore(a) + outsideScore(b)) / 2;
    if (!best || score > best.score) best = { from: a, to: b, score };
  }
  if (!best) return null;
  const dry = (best.from.chance ?? 0) < 30 && best.from.mm < 0.1 && (best.to.chance ?? 0) < 30 && best.to.mm < 0.1;
  return {
    at: `${when(best.from.time, today)}–${String((Number(best.to.time.slice(11, 13)) + 1) % 24).padStart(2, "0")}:00`,
    about: `${deg(best.from.temp)}, ${dry ? "dry" : `rain ${Math.round(max([best.from.chance ?? 0, best.to.chance ?? 0])!)}%`}, ${windWords(best.from.wind ?? 0)}`,
  };
}

/** Summary over an hours window. */
export function summarizeHours(hours: Hour[], days: Day[], fields: readonly Field[], today: string) {
  const temps = hours.filter((hour) => hour.temp !== null);
  const warmest = temps.reduce<Hour | null>((best, hour) => (!best || hour.temp! > best.temp! ? hour : best), null);
  const coldest = temps.reduce<Hour | null>((best, hour) => (!best || hour.temp! < best.temp! ? hour : best), null);
  const windiest = hours.reduce<Hour | null>((best, hour) => (!best || (hour.gusts ?? hour.wind ?? 0) > (best.gusts ?? best.wind ?? 0) ? hour : best), null);
  const windMax = max(present(hours.map((hour) => hour.wind))) ?? 0;
  const gustMax = max(present(hours.map((hour) => hour.gusts))) ?? windMax;
  const daylightUv = present(hours.filter((hour) => hour.daylight).map((hour) => hour.uv));
  const snow = tenth(sum(hours.map((hour) => hour.snowCm))) ?? 0;
  const touched = days.filter((day) => hours.some((hour) => hour.time.startsWith(day.date)));
  const out: Record<string, unknown> = {
    temperature: {
      lowC: whole(coldest?.temp ?? null),
      highC: whole(warmest?.temp ?? null),
      ...(warmest && hours.length > 1 ? { warmest: when(warmest.time, today), coldest: when(coldest!.time, today) } : {}),
    },
    rain: umbrella(hours, today),
    ...(snow > 0 ? { snowCm: snow } : {}),
    wind: {
      maxKmh: Math.round(windMax),
      gustsKmh: Math.round(gustMax),
      words: windWords(windMax),
      cycling: cyclingWords(windMax, gustMax),
      ...(windiest && hours.length > 1 ? { windiest: when(windiest.time, today) } : {}),
    },
  };
  if (fields.includes("feels_like")) out.feelsLike = { lowC: whole(min(present(hours.map((hour) => hour.feels)))), highC: whole(max(present(hours.map((hour) => hour.feels)))) };
  if (daylightUv.length && (fields.includes("uv") || (max(daylightUv) ?? 0) >= 6)) out.uvMax = { index: tenth(max(daylightUv)), words: uvWords(max(daylightUv)!) };
  if (fields.includes("humidity")) out.humidity = { lowPercent: whole(min(present(hours.map((hour) => hour.humidity)))), highPercent: whole(max(present(hours.map((hour) => hour.humidity)))) };
  if (fields.includes("cloud")) out.cloudAveragePercent = whole(mean(present(hours.map((hour) => hour.cloud))));
  if (fields.includes("visibility")) out.visibilityLowestKm = tenth((min(present(hours.map((hour) => hour.visibility))) ?? 0) / 1000);
  if (fields.includes("pressure")) {
    const pressures = present(hours.map((hour) => hour.pressure));
    if (pressures.length) {
      const change = pressures.at(-1)! - pressures[0]!;
      out.pressure = { startHpa: Math.round(pressures[0]!), endHpa: Math.round(pressures.at(-1)!), trend: change > 1.5 ? "rising" : change < -1.5 ? "falling" : "steady" };
    }
  }
  if (hours.length >= 3) {
    const best = bestTimeOutside(hours, today);
    if (best) out.bestTimeOutside = best;
  }
  out.sun = touched.map((day) => ({
    day: relativeDay(day.date, today),
    sunrise: day.sunrise,
    sunset: day.sunset,
    ...(fields.includes("daylight") && day.daylight !== null ? { daylight: hm(day.daylight) } : {}),
  }));
  return out;
}

/** Laundry: dry, sunny, a breeze, not too humid. */
function laundryScore(day: Day): number {
  return 100 - (day.chance ?? 0) - day.mm * 10 + (day.sunshine ?? 0) / 1200 + Math.min(day.wind ?? 0, 25) * 0.6 - Math.max(0, (day.humidity ?? 60) - 60) * 0.5;
}
function outsideDayScore(day: Day): number {
  return 100 - Math.abs((day.high ?? 20) - 22) * 3 - (day.chance ?? 0) * 0.7 - day.mm * 5 - Math.max(0, (day.wind ?? 0) - 20) + (day.sunshine ?? 0) / 3600;
}

/** Summary over a days window. */
export function summarizeDays(days: Day[], fields: readonly Field[], today: string) {
  const name = (day: Day) => relativeDay(day.date, today);
  const warmest = days.reduce<Day | null>((best, day) => (day.high !== null && (!best || day.high > best.high!) ? day : best), null);
  const coldest = days.reduce<Day | null>((best, day) => (day.low !== null && (!best || day.low < best.low!) ? day : best), null);
  const wet = days.filter((day) => (day.chance ?? 0) >= 40 || day.mm >= 1).sort((a, b) => b.mm - a.mm || (b.chance ?? 0) - (a.chance ?? 0));
  const dry = days.filter((day) => (day.chance ?? 0) < 30 && day.mm < 1);
  const windiest = days.reduce<Day | null>((best, day) => ((day.gusts ?? day.wind ?? 0) > (best?.gusts ?? best?.wind ?? -1) ? day : best), null);
  const snow = tenth(sum(days.map((day) => day.snowCm))) ?? 0;
  const out: Record<string, unknown> = {
    temperature: {
      lowC: whole(coldest?.low ?? null),
      highC: whole(warmest?.high ?? null),
      ...(days.length > 1 && warmest ? { warmestDay: `${name(warmest)} (${deg(warmest.high)})` } : {}),
      ...(days.length > 1 && coldest ? { coldestNight: `${name(coldest)} (${deg(coldest.low)})` } : {}),
    },
    rain: {
      totalMm: tenth(sum(days.map((day) => day.mm))),
      wetDays: wet.length,
      ...(wet.length ? { wettest: wet.slice(0, 3).map((day) => `${name(day)} (${Math.round(day.chance ?? 0)}%, ${tenth(day.mm)} mm)`) } : {}),
      dryDays: dry.map(name).slice(0, 10),
    },
    ...(snow > 0 ? { snowCm: snow } : {}),
    ...(windiest && days.length > 1 ? { windiest: `${name(windiest)} (up to ${Math.round(windiest.wind ?? 0)} km/h, gusts ${Math.round(windiest.gusts ?? 0)})` } : {}),
  };
  if (days.length > 1) {
    const outside = [...days].sort((a, b) => outsideDayScore(b) - outsideDayScore(a))[0]!;
    out.bestDayOutside = name(outside);
    const laundry = [...days].sort((a, b) => laundryScore(b) - laundryScore(a))[0]!;
    out.bestDayForLaundry = (laundry.chance ?? 0) < 40 && laundry.mm < 1 ? name(laundry) : "none: every day has a fair chance of rain";
  }
  const uv = days.filter((day) => day.uv !== null).sort((a, b) => b.uv! - a.uv!)[0];
  if (uv && (fields.includes("uv") || uv.uv! >= 6)) out.uvMax = `${name(uv)} (${tenth(uv.uv)}, ${uvWords(uv.uv!)})`;
  return out;
}

// --- Answers --------------------------------------------------------------------------------

/** Where a forecast is for. `phrase` is how a sentence says it: "in Pune", "where you are". */
export type Place = { name: string; phrase: string; latitude: number; longitude: number; timezone: string };

/** The answer for "now": current values, then the next three hours' rain. */
export function shapeNow(place: Place, forecast: Forecast, fields: readonly Field[]) {
  const current = forecast.current ?? {};
  const value = (key: string) => (typeof current[key] === "number" && Number.isFinite(current[key]) ? (current[key] as number) : null);
  const temp = whole(value("temperature_2m"));
  const feels = whole(value("apparent_temperature"));
  const wind = value("wind_speed_10m") ?? 0;
  const gusts = value("wind_gusts_10m");
  const direction = value("wind_direction_10m");
  const code = value("weather_code");
  const mm = tenth(value("precipitation")) ?? 0;
  const raining = mm > 0 || wetCode(code);
  const now = localNow(forecast);
  const today = now.slice(0, 10);
  const hours = hoursOf(forecast);
  const next = hours.filter((hour) => hour.time.slice(0, 13) > now.slice(0, 13)).slice(0, 3);
  const days = daysOf(forecast, hours);
  const day = days.find((entry) => entry.date === today);
  const ahead = umbrella(next, today);
  const feelsSaid = feels !== null && temp !== null && Math.abs(feels - temp) >= 2 ? `, feels like ${deg(feels)}` : "";
  const windSaid = wind < 6 ? "calm" : direction === null ? windWords(wind) : `${windWords(wind)} from the ${COMPASS_WORDS[compassIndex(direction)]}`;
  const rainSaid = raining ? "raining" : ahead.umbrella === "yes" ? `dry now, rain likely by ${ahead.firstLikely}` : "not raining";
  return {
    place: place.name,
    at: clockOf(now),
    say: `${deg(temp)} ${place.phrase}${feelsSaid}, ${conditions(code)}, ${windSaid}, ${rainSaid}.`,
    temperatureC: temp,
    feelsLikeC: feels,
    conditions: conditions(code),
    humidityPercent: whole(value("relative_humidity_2m")),
    ...(fields.includes("cloud") ? { cloudPercent: whole(value("cloud_cover")) } : {}),
    wind: { kmh: Math.round(wind), ...(gusts !== null ? { gustsKmh: Math.round(gusts) } : {}), ...(direction !== null && wind >= 6 ? { from: COMPASS_WORDS[compassIndex(direction)] } : {}), words: windWords(wind) },
    rainNow: { raining, mm },
    nextHours: ahead,
    ...(day ? { today: { lowC: whole(day.low), highC: whole(day.high), sunrise: day.sunrise, sunset: day.sunset, ...(day.uv !== null ? { uvMax: tenth(day.uv) } : {}) } } : {}),
    daylight: value("is_day") === 1,
  };
}

/**
 * What an answer may take, measured the way the gateway writes it (JSON indented by 2, wrapped
 * and capped at 4,000 characters), with room for the wrapper.
 */
export const CAP = 3_700;
const ROWS_NOTE = "Some rows were left out to keep this short; the summary covers every hour or day.";
export const sizeOf = (answer: unknown) => JSON.stringify(answer, null, 2).length;

/** Rows past the cap are thinned (every other one), never cut off the end silently. */
function fit<T extends Record<string, unknown>>(answer: T, rowsKey: string): T {
  let rows = answer[rowsKey] as Record<string, string> | undefined;
  if (!rows || sizeOf(answer) <= CAP) return answer;
  let out: T = { ...answer, rowsNote: ROWS_NOTE };
  while (sizeOf(out) > CAP && Object.keys(rows).length > 2) {
    const entries: [string, string][] = Object.entries(rows).filter((_, index) => index % 2 === 0);
    rows = Object.fromEntries(entries);
    out = { ...out, [rowsKey]: rows };
  }
  return out;
}

/** What to pass for more than the default window, said in an answer that has no `when`. */
export const FOR_MORE =
  'This covers today, with a 7-day outlook in summary.outlook. For a closer look at other times pass "when": "next 7 days", "this weekend", "tomorrow", "Saturday 6pm", "next 15 days".';

/**
 * The week after today in a few words, for an answer asked with no `when`, so "any rain this
 * week?" is answered even when she leaves `when` out: rain days with their chance, and the range
 * of highs and lows.
 */
export function weekOutlook(allDays: Day[], today: string) {
  const days = allDays.filter((day) => day.date > today).slice(0, 7);
  if (!days.length) return undefined;
  const name = (day: Day) => relativeDay(day.date, today);
  const rainy = days.filter((day) => !((day.chance ?? 0) < 30 && day.mm < 1));
  const range = (values: number[]) => (values.length ? `${Math.round(min(values)!)}° to ${Math.round(max(values)!)}°` : "unknown");
  const highs = range(present(days.map((day) => day.high)));
  const lows = range(present(days.map((day) => day.low)));
  const rainSaid = rainy.length
    ? `a chance of rain on ${rainy.slice(0, 4).map((day) => `${name(day)} (${Math.round(day.chance ?? 0)}%)`).join(", ")}${rainy.length > 4 ? ` and ${rainy.length - 4} more` : ""}`
    : "dry all through";
  return {
    days: `${dayLabel(days[0]!.date)} to ${dayLabel(days.at(-1)!.date)}`,
    say: `The next ${days.length} days: ${rainSaid}; highs ${highs}, lows ${lows}.`,
    rainDays: rainy.map((day) => `${name(day)}: ${Math.round(day.chance ?? 0)}%${day.mm >= 0.1 ? `, ${tenth(day.mm)} mm` : ""}`),
    dryDays: days.length - rainy.length,
    highsC: highs,
    lowsC: lows,
  };
}

/** The answer for a window: summary and `say` first, then the rows. */
export function shapeForecast(
  place: Place,
  forecast: Forecast,
  window: Window,
  asked: readonly Field[] | undefined,
  placeNote?: string,
  opts: { outlook?: boolean } = {},
) {
  const now = localNow(forecast);
  const today = now.slice(0, 10);
  const noted = placeNote ? { placeNote } : {};
  if (window.kind === "now") return { ...shapeNow(place, forecast, asked ?? []), ...noted };
  const allHours = hoursOf(forecast);
  const allDays = daysOf(forecast, allHours);
  if (window.kind === "days") {
    const days = allDays.filter((day) => window.dates.includes(day.date));
    if (!days.length) throw new Error(`Open-Meteo forecasts ${allDays.length} days ahead, up to ${dayLabel(allDays.at(-1)?.date ?? today)}; ${window.label} is past that`);
    const fields = asked?.length ? asked : DEFAULT_DAY_FIELDS;
    const summary = summarizeDays(days, fields, today);
    const short = days.length < window.dates.length ? `Only ${days.length} of those days are forecast yet (to ${dayLabel(days.at(-1)!.date)}).` : undefined;
    return fit(
      {
        place: place.name,
        window: window.label,
        say: sayDays(place, window.label, days, summary, today),
        summary,
        ...(short ? { note: short } : {}),
        ...noted,
        days: Object.fromEntries(days.map((day) => [dayLabel(day.date), dayLine(day, fields)])),
      },
      "days",
    );
  }
  const keys = new Set(hoursIn(window));
  const hours = allHours.filter((hour) => keys.has(hour.time));
  if (!hours.length) throw new Error(`Open-Meteo has no hours for ${window.label} (it forecasts up to ${dayLabel(allDays.at(-1)?.date ?? today)})`);
  const fields = asked?.length ? asked : DEFAULT_HOUR_FIELDS;
  if (window.single) {
    const hour = hours[0]!;
    const before = allHours.find((entry) => entry.time === allHours[allHours.indexOf(hour) - 1]?.time);
    const after = allHours[allHours.indexOf(hour) + 1];
    return {
      place: place.name,
      window: window.label,
      say: `${capital(window.label)} ${place.phrase}: ${deg(hour.temp)}, ${conditions(hour.code)}, ${Math.round(hour.chance ?? 0)}% chance of rain${hour.mm >= 0.1 ? ` (${tenth(hour.mm)} mm)` : ""}, ${windWords(hour.wind ?? 0)}.`,
      hour: hourLine(hour, fields.includes("feels_like") ? fields : [...fields, "feels_like"]),
      ...(fields.includes("humidity") || hour.humidity === null ? {} : { humidityPercent: Math.round(hour.humidity) }),
      around: Object.fromEntries([before, after].filter((entry): entry is Hour => Boolean(entry)).map((entry) => [when(entry.time, today), hourLine(entry, fields)])),
      sun: allDays.filter((day) => day.date === hour.time.slice(0, 10)).map((day) => ({ sunrise: day.sunrise, sunset: day.sunset }))[0] ?? null,
      ...noted,
    };
  }
  const summary = summarizeHours(hours, allDays, fields, today);
  const outlook = opts.outlook ? weekOutlook(allDays, today) : undefined;
  if (outlook) summary.outlook = outlook;
  const step = hours.length <= 12 ? 1 : hours.length <= 24 ? 2 : 3;
  const shown = hours.filter((_, index) => index % step === 0);
  return fit(
    {
      place: place.name,
      window: window.label,
      say: sayHours(place, window.label, summary),
      ...(outlook ? { forMore: FOR_MORE } : {}),
      summary,
      ...(step > 1 ? { rowsEvery: `${step} hours` } : {}),
      ...noted,
      hours: Object.fromEntries(shown.map((hour) => [when(hour.time, today), hourLine(hour, fields)])),
    },
    "hours",
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function sayHours(place: Place, label: string, summary: Record<string, any>): string {
  const t = summary.temperature;
  const rain = summary.rain;
  const range = t.lowC === t.highC ? `${t.highC}°` : /night|overnight|evening/i.test(label) ? `${t.highC}° down to ${t.lowC}°` : `${t.lowC}° to ${t.highC}°`;
  // "tomorrow 15:00" inside "Tomorrow in Pune: …" says the day twice: keep the clock when the label names the day.
  const warmAt = typeof t.warmest === "string" && label.toLowerCase().startsWith(t.warmest.split(" ")[0]!.toLowerCase()) ? t.warmest.split(" ").at(-1) : t.warmest;
  const night = /night|overnight|evening/i.test(label);
  // A night runs past midnight: its coldest hour is said as a clock time ("around 05:00").
  const coldAt = typeof t.coldest === "string" && (night || label.toLowerCase().startsWith(t.coldest.split(" ")[0]!.toLowerCase())) ? t.coldest.split(" ").at(-1) : t.coldest;
  // At night the question is how cold: "Tonight: down to 10° by 03:00".
  const warm = t.lowC === t.highC || !t.warmest ? "" : night ? `, coldest around ${coldAt}` : `, warmest around ${warmAt}`;
  const rainSaid =
    rain.umbrella === "yes" ? `rain likely from about ${rain.firstLikely} (${rain.chanceMax}%${rain.totalMm ? `, ${rain.totalMm} mm` : ""})` : rain.umbrella === "maybe" ? `a ${rain.chanceMax}% chance of rain around ${rain.firstPossible}` : "dry";
  const snow = summary.snowCm ? `, ${summary.snowCm} cm of snow` : "";
  return `${capital(label)} ${place.phrase}: ${range}${warm}; ${rainSaid}${snow}; ${summary.wind.words}.`;
}

function sayDays(place: Place, label: string, days: Day[], summary: Record<string, any>, today: string): string {
  if (days.length <= 3) {
    const lines = days.map((day) => `${capital(relativeDay(day.date, today))} ${deg(day.low)} to ${deg(day.high)}, ${(day.chance ?? 0) >= 40 || day.mm >= 1 ? `${Math.round(day.chance ?? 0)}% rain${day.mm >= 0.5 ? ` (${tenth(day.mm)} mm)` : ""}` : conditions(day.code)}`);
    return `${capital(label)} ${place.phrase}: ${lines.join("; ")}.`;
  }
  const t = summary.temperature;
  const rain = summary.rain;
  // "Dry all through" only when every day is dry; a day with a small chance is said by name.
  const showery = days.filter((day) => !((day.chance ?? 0) < 30 && day.mm < 1)).map((day) => relativeDay(day.date, today));
  const rainSaid = rain.wetDays
    ? `rain on ${rain.wetDays} day${rain.wetDays === 1 ? "" : "s"}, wettest ${rain.wettest[0]}, ${rain.totalMm} mm in all`
    : showery.length
      ? `mostly dry, a chance of showers on ${showery.slice(0, 3).join(", ")}${showery.length > 3 ? " and more" : ""}`
      : "dry all through";
  return `${capital(label)} ${place.phrase}: ${t.lowC}° to ${t.highC}°, ${rainSaid}.`;
}

/** The numbers a comparison weighs, for one window. */
export function windowNumbers(forecast: Forecast, window: Window) {
  const hours = hoursOf(forecast);
  if (window.kind === "days") {
    const days = daysOf(forecast, hours).filter((day) => window.dates.includes(day.date));
    return {
      highC: whole(max(present(days.map((day) => day.high)))),
      lowC: whole(min(present(days.map((day) => day.low)))),
      rainChancePercent: whole(max(present(days.map((day) => day.chance)))) ?? 0,
      rainMm: tenth(sum(days.map((day) => day.mm))) ?? 0,
      windKmh: whole(max(present(days.map((day) => day.wind)))),
    };
  }
  const now = localNow(forecast);
  const picked =
    window.kind === "now"
      ? hours.filter((hour) => hour.time.slice(0, 13) >= now.slice(0, 13)).slice(0, 3)
      : (() => {
          const keys = new Set(hoursIn(window));
          return hours.filter((hour) => keys.has(hour.time));
        })();
  const current = forecast.current ?? {};
  const currentTemp = typeof current.temperature_2m === "number" ? current.temperature_2m : null;
  return {
    highC: window.kind === "now" ? whole(currentTemp) : whole(max(present(picked.map((hour) => hour.temp)))),
    lowC: window.kind === "now" ? whole(currentTemp) : whole(min(present(picked.map((hour) => hour.temp)))),
    rainChancePercent: whole(max(present(picked.map((hour) => hour.chance)))) ?? 0,
    rainMm: tenth(sum(picked.map((hour) => hour.mm))) ?? 0,
    windKmh: whole(max(present(picked.map((hour) => hour.wind)))),
  };
}

/** Two windows or two places side by side: each one's `say` and numbers, and the differences that matter. */
export function shapeCompare(sides: { label: string; place: Place; forecast: Forecast; window: Window }[]) {
  const [a, b] = sides.map((side) => ({
    label: side.label,
    say: (shapeForecast(side.place, side.forecast, side.window, undefined) as { say: string }).say,
    numbers: windowNumbers(side.forecast, side.window),
  })) as [{ label: string; say: string; numbers: ReturnType<typeof windowNumbers> }, { label: string; say: string; numbers: ReturnType<typeof windowNumbers> }];
  const diff = (x: number | null, y: number | null) => (x === null || y === null ? null : Math.round((x - y) * 10) / 10);
  const warmer = diff(a.numbers.highC, b.numbers.highC);
  const wetter = diff(a.numbers.rainChancePercent, b.numbers.rainChancePercent);
  const windier = diff(a.numbers.windKmh, b.numbers.windKmh);
  const parts: string[] = [];
  if (warmer !== null) parts.push(warmer === 0 ? "the same top temperature" : `${warmer > 0 ? a.label : b.label} is ${Math.abs(warmer)}° warmer at the top`);
  if (wetter !== null && Math.abs(wetter) >= 15) parts.push(`${wetter > 0 ? a.label : b.label} is more likely to see rain`);
  else parts.push("about the same chance of rain");
  if (windier !== null && Math.abs(windier) >= 10) parts.push(`${windier > 0 ? a.label : b.label} is windier`);
  const brief = (side: typeof a) =>
    `${side.label} ${side.numbers.lowC === side.numbers.highC ? `${side.numbers.highC}°` : `${side.numbers.lowC}° to ${side.numbers.highC}°`}, ${side.numbers.rainChancePercent >= 25 ? `${side.numbers.rainChancePercent}% rain` : "dry"}`;
  return {
    say: `${capital(brief(a))}; ${brief(b)}. So ${parts.join(", ")}.`,
    sides: [
      { label: a.label, say: a.say, ...a.numbers },
      { label: b.label, say: b.say, ...b.numbers },
    ],
    differences: { highC: warmer, lowC: diff(a.numbers.lowC, b.numbers.lowC), rainChancePercent: wetter, rainMm: diff(a.numbers.rainMm, b.numbers.rainMm), windKmh: windier, note: `positive means ${a.label} is higher` },
  };
}
