import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { MacUnavailable, type MacReply } from "../../mac-requests.ts";
import { createConnectors, wrapResult } from "../gateway.ts";
import { paramsHint } from "../params.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import type { AdapterContext } from "../types.ts";
import { createWeatherConnector, formatPlaces, parsePlaces, weatherConnector, type LocationChannel } from "./weather.ts";
import { DAILY_VARS, FIELDS, HOURLY_VARS } from "./weather-shape.ts";
import { addDays, addHours, hourKey, parseWhen } from "./weather-window.ts";

/**
 * Weather with a stubbed fetch and a stubbed Mac. The forecast fixture follows Open-Meteo's
 * documented shape (https://open-meteo.com/en/docs): `current`, then `hourly` and `daily` as
 * parallel arrays on the place's own clock ("2026-12-10T09:00"), metric units.
 *
 * The week it describes (Thu 10 Dec 2026, 09:20 local):
 * - Thu: mild and dry. Fri 11: very windy (30 km/h, gusts 55), dry, sunny: the laundry day.
 * - Sat 12: rain from 15:00 (80%, 2 mm an hour until 18:00). Sun 13: dry and cold.
 * - Tue 15: the wettest (90%, 12 mm). Snow on Fri 18 night. Every other day dry.
 */

const NOW_LOCAL = "2026-12-10T09:20";
const TODAY = "2026-12-10";
const NOW = Date.parse("2026-12-10T03:50:00Z"); // 09:20 in Pune (UTC+5:30)

type HourSpec = { chance: number; mm: number; snow?: number; code: number; wind: number; gusts: number; temp: number };
function hourSpec(date: string, hour: number): HourSpec {
  const base = 14 + 6 * Math.sin(((hour - 9) / 24) * 2 * Math.PI); // coldest about 03:00, warmest about 15:00
  const day = { "2026-12-13": -6, "2026-12-11": 2 }[date] ?? 0;
  const spec: HourSpec = { chance: 5, mm: 0, code: 1, wind: 8, gusts: 15, temp: Math.round((base + day) * 10) / 10 };
  if (date === "2026-12-11") Object.assign(spec, { wind: 30, gusts: 55, code: 0 });
  if (date === "2026-12-12" && hour >= 15 && hour < 19) Object.assign(spec, { chance: 80, mm: 2, code: 63 });
  if (date === "2026-12-12" && hour === 14) Object.assign(spec, { chance: 30, mm: 0, code: 3 });
  if (date === "2026-12-15" && hour >= 6 && hour < 18) Object.assign(spec, { chance: 90, mm: 1, code: 65 });
  if (date === "2026-12-18" && hour >= 20) Object.assign(spec, { chance: 70, mm: 0.5, snow: 1, code: 73, temp: -1 });
  return spec;
}

function fixture() {
  const hourly: Record<string, unknown[]> = Object.fromEntries(["time", ...HOURLY_VARS].map((key) => [key, []]));
  const daily: Record<string, unknown[]> = Object.fromEntries(["time", ...DAILY_VARS].map((key) => [key, []]));
  for (let d = 0; d < 16; d += 1) {
    const date = addDays(TODAY, d);
    const specs = Array.from({ length: 24 }, (_, hour) => hourSpec(date, hour));
    specs.forEach((spec, hour) => {
      const push = (key: string, value: unknown) => hourly[key]!.push(value);
      push("time", hourKey(date, hour));
      push("temperature_2m", spec.temp);
      push("apparent_temperature", spec.temp - (spec.wind > 20 ? 4 : 1));
      push("precipitation_probability", spec.chance);
      push("precipitation", spec.mm);
      push("snowfall", spec.snow ?? 0);
      push("weather_code", spec.code);
      push("cloud_cover", spec.mm ? 95 : spec.code === 0 ? 5 : 30);
      push("relative_humidity_2m", spec.mm ? 92 : date === "2026-12-11" ? 40 : 60);
      push("wind_speed_10m", spec.wind);
      push("wind_gusts_10m", spec.gusts);
      push("wind_direction_10m", 225);
      push("uv_index", hour >= 7 && hour <= 17 ? Math.max(0, 7 - Math.abs(hour - 12)) : 0);
      push("visibility", spec.mm ? 4000 : 24000);
      push("pressure_msl", 1015 - d);
      push("is_day", hour >= 7 && hour < 18 ? 1 : 0);
    });
    const push = (key: string, value: unknown) => daily[key]!.push(value);
    const temps = specs.map((spec) => spec.temp);
    push("time", date);
    push("weather_code", Math.max(...specs.map((spec) => spec.code)));
    push("temperature_2m_max", Math.max(...temps));
    push("temperature_2m_min", Math.min(...temps));
    push("apparent_temperature_max", Math.max(...temps) - 1);
    push("apparent_temperature_min", Math.min(...temps) - 2);
    push("precipitation_sum", Math.round(specs.reduce((sum, spec) => sum + spec.mm, 0) * 10) / 10);
    push("snowfall_sum", specs.reduce((sum, spec) => sum + (spec.snow ?? 0), 0));
    push("precipitation_probability_max", Math.max(...specs.map((spec) => spec.chance)));
    push("precipitation_hours", specs.filter((spec) => spec.mm > 0).length);
    push("sunrise", `${date}T06:55`);
    push("sunset", `${date}T17:58`);
    push("daylight_duration", 39_780);
    push("sunshine_duration", date === "2026-12-11" ? 38_000 : date === "2026-12-15" ? 2_000 : 30_000);
    push("uv_index_max", 7);
    push("wind_speed_10m_max", Math.max(...specs.map((spec) => spec.wind)));
    push("wind_gusts_10m_max", Math.max(...specs.map((spec) => spec.gusts)));
    push("wind_direction_10m_dominant", 225);
  }
  return {
    latitude: 18.52,
    longitude: 73.86,
    timezone: "Asia/Kolkata",
    utc_offset_seconds: 19_800,
    current: {
      time: NOW_LOCAL,
      interval: 900,
      temperature_2m: 12.4,
      apparent_temperature: 10.9,
      relative_humidity_2m: 61,
      precipitation: 0,
      weather_code: 1,
      cloud_cover: 20,
      wind_speed_10m: 8.2,
      wind_direction_10m: 225,
      wind_gusts_10m: 15,
      is_day: 1,
    },
    hourly,
    daily,
  };
}

const AIR = {
  timezone: "Asia/Kolkata",
  current: { time: "2026-12-10T09:00", us_aqi: 129, european_aqi: 70, pm2_5: 30.3, pm10: 32.6, ozone: 139, nitrogen_dioxide: 3.9, dust: 1 },
  hourly: {
    time: Array.from({ length: 72 }, (_, index) => addHours(hourKey(TODAY, 0), index)),
    // 03:00 today was the worst, but it's past by 09:00: answers look ahead only.
    us_aqi: Array.from({ length: 72 }, (_, index) => (index === 3 ? 300 : 100 + (index % 24 === 20 ? 60 : index % 24))),
    european_aqi: Array.from({ length: 72 }, () => 60),
    pm2_5: Array.from({ length: 72 }, () => 30),
    grass_pollen: Array.from({ length: 72 }, () => null),
  },
};
const PARIS_AIR = { ...AIR, hourly: { ...AIR.hourly, grass_pollen: Array.from({ length: 72 }, (_, index) => (index % 24 === 14 ? 45 : 2)), birch_pollen: Array.from({ length: 72 }, () => 0) } };

const GEO: Record<string, unknown> = {
  pune: { results: [{ name: "Pune", latitude: 18.51957, longitude: 73.85535, timezone: "Asia/Kolkata", country: "India", country_code: "IN", admin1: "Maharashtra" }] },
  "pune, india": { results: [{ name: "Pune", latitude: 18.51957, longitude: 73.85535, timezone: "Asia/Kolkata", country: "India", country_code: "IN", admin1: "Maharashtra" }] },
  mumbai: { results: [{ name: "Mumbai", latitude: 19.07283, longitude: 72.88261, timezone: "Asia/Kolkata", country: "India", country_code: "IN", admin1: "Maharashtra" }] },
  kochi: {
    results: [
      { name: "Kochi", latitude: 33.56, longitude: 133.53, timezone: "Asia/Tokyo", country: "Japan", country_code: "JP", admin1: "Kochi" },
      { name: "Kochi", latitude: 9.94, longitude: 76.26, timezone: "Asia/Kolkata", country: "India", country_code: "IN", admin1: "Kerala" },
    ],
  },
  paris: { results: [{ name: "Paris", latitude: 48.85341, longitude: 2.3488, timezone: "Europe/Paris", country: "France", country_code: "FR", admin1: "Île-de-France" }] },
};

type Seen = { url: URL };
function stub(options: { mac?: LocationChannel; now?: () => number; forecast?: () => unknown; locationTimeoutMs?: number } = {}) {
  const seen: Seen[] = [];
  let clock = NOW;
  const fetch = async (raw: string) => {
    const url = new URL(raw);
    seen.push({ url });
    let body: unknown = { error: true, reason: "no route" };
    let status = 404;
    if (url.hostname === "geocoding-api.open-meteo.com") {
      const name = (url.searchParams.get("name") ?? "").toLowerCase();
      const count = Number(url.searchParams.get("count"));
      const hit = GEO[name] as { results: unknown[] } | undefined;
      body = hit ? { results: hit.results.slice(0, count) } : { generationtime_ms: 0.1 };
      status = 200;
    } else if (url.hostname === "api.open-meteo.com") {
      body = options.forecast ? options.forecast() : fixture();
      status = 200;
    } else if (url.hostname === "air-quality-api.open-meteo.com") {
      body = Number(url.searchParams.get("latitude")) > 40 ? PARIS_AIR : AIR;
      status = 200;
    }
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  const mac: LocationChannel = options.mac ?? { ask: async () => ({ id: "x", ok: true, data: { latitude: 18.5196123, longitude: 73.8553456, accuracyMeters: 65 } }) };
  const adapter = createWeatherConnector({ fetch, now: options.now ?? (() => clock), mac, locationTimeoutMs: options.locationTimeoutMs });
  return { adapter, seen, tick: (ms: number) => (clock += ms) };
}

const signal = new AbortController().signal;
const ctxOf = (places = "Home = Pune, India; Mumbai"): AdapterContext => ({ config: { places }, secret: () => undefined, secretFor: () => undefined, accounts: [], account: "default", signal });
type Answer = Record<string, any>;
const ask = async (adapter: ReturnType<typeof stub>["adapter"], action: string, params: unknown, ctx = ctxOf()) => (await adapter.invoke(action, params, ctx)) as Answer;

describe("Weather: when", () => {
  const at = (when?: string, opts?: { hours?: number; days?: number }) => parseWhen(when, NOW_LOCAL, opts);
  it("reads days, parts, times and spans on the place's clock", () => {
    assert.deepEqual(at("now"), { kind: "now", label: "now" });
    assert.deepEqual(at(), { kind: "hours", from: "2026-12-10T09:00", to: "2026-12-11T00:00", label: "today" });
    assert.deepEqual(at("tonight"), { kind: "hours", from: "2026-12-10T18:00", to: "2026-12-11T06:00", label: "tonight" });
    assert.deepEqual(at("tomorrow afternoon"), { kind: "hours", from: "2026-12-11T12:00", to: "2026-12-11T18:00", label: "tomorrow afternoon" });
    assert.deepEqual(at("6pm"), { kind: "hours", from: "2026-12-10T18:00", to: "2026-12-10T19:00", label: "today at 18:00", single: true });
    // A time already past today means tomorrow.
    assert.equal((at("7am") as { from: string }).from, "2026-12-11T07:00");
    assert.equal((at("saturday 07:30") as { from: string }).from, "2026-12-12T08:00");
    assert.deepEqual(at("this weekend"), { kind: "days", dates: ["2026-12-12", "2026-12-13"], label: "this weekend" });
    assert.deepEqual((at("next week") as { dates: string[] }).dates, ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    assert.equal((at("next 10 days") as { dates: string[] }).dates.length, 10);
    // Today and 15 more are forecast: from tomorrow that's 15 days.
    assert.deepEqual(at("next 30 days"), { kind: "days", dates: Array.from({ length: 15 }, (_, index) => addDays("2026-12-11", index)), label: "the next 15 days" });
    assert.equal((at("next 2 weeks") as { dates: string[] }).dates.length, 14);
    assert.deepEqual(at("next 6 hours"), { kind: "hours", from: "2026-12-10T09:00", to: "2026-12-10T15:00", label: "the next 6 hours" });
    assert.equal((at("Saturday") as { label: string }).label, "Sat 12 Dec");
    assert.equal((at("on Saturday evening") as { from: string }).from, "2026-12-12T18:00");
    assert.equal((at("12 dec") as { from: string }).from, "2026-12-12T00:00");
    assert.equal((at("2026-12-20") as { from: string }).from, "2026-12-20T00:00");
    assert.deepEqual((at("2026-12-12 to 2026-12-14") as { dates: string[] }).dates, ["2026-12-12", "2026-12-13", "2026-12-14"]);
    assert.equal((at(undefined, { hours: 36 }) as { to: string }).to, "2026-12-11T21:00");
    assert.equal((at(undefined, { days: 5 }) as { dates: string[] }).dates[0], "2026-12-11");
    // Today's part already under way starts now.
    assert.equal((at("this morning") as { from: string }).from, "2026-12-10T09:00");
  });
  it("refuses what it can't read, in words that say what it takes", () => {
    assert.throws(() => at("whenever"), /couldn't read when "whenever"\. Send now, today, tonight/);
    assert.throws(() => at("31 feb"), /no 31 Feb/);
    assert.throws(() => at("at 27"), /isn't a time/);
  });
});

describe("Weather: places", () => {
  it("reads and writes the saved places list", () => {
    assert.deepEqual(parsePlaces("Home = Pune, India; Mumbai\nOffice = Hinjewadi, Pune ;; home = dup"), [
      { label: "Home", town: "Pune, India" },
      { label: "Mumbai", town: "Mumbai" },
      { label: "Office", town: "Hinjewadi, Pune" },
    ]);
    assert.equal(formatPlaces(parsePlaces("Home = Pune, India; Mumbai")), "Home = Pune, India; Mumbai");
    assert.deepEqual(parsePlaces(""), []);
  });

  it("uses where the Mac is by default, rounded to about a kilometre, named after a saved place nearby", async () => {
    const asked: unknown[] = [];
    const { adapter, seen } = stub({ mac: { ask: async (family, op) => (asked.push([family, op]), { id: "x", ok: true, data: { latitude: 18.5196123, longitude: 73.8553456 } }) } });
    const plain = await ask(adapter, "forecast", { when: "now" }, ctxOf(""));
    // Never the coordinates: the name she says goes to the chat model.
    assert.equal(plain.place, "where you are");
    assert.equal(JSON.stringify(plain).includes("18.52"), false);
    assert.match(plain.say, /^12° where you are, mostly clear/);
    const forecastUrl = seen.find((entry) => entry.url.hostname === "api.open-meteo.com")!.url;
    assert.equal(forecastUrl.searchParams.get("latitude"), "18.52");
    assert.equal(forecastUrl.searchParams.get("longitude"), "73.86");
    assert.deepEqual(asked[0], ["location", "current"]);
    // Once Pune has been looked up (a Check does that), the fix is named after it.
    await adapter.check!(ctxOf());
    const named = await ask(adapter, "forecast", { when: "now" });
    assert.equal(named.place, "Home");
    assert.match(named.say, /in Pune/);
  });

  it("falls back to the first saved place when location is off or the Mac isn't there", async () => {
    const off = stub({ mac: { ask: async (): Promise<MacReply> => ({ id: "x", ok: false, status: "needs_access", error: "Location isn't allowed." }) } });
    const result = await ask(off.adapter, "forecast", { when: "now" });
    assert.equal(result.place, "Home (Pune, Maharashtra, India)");
    assert.equal(result.placeNote, "Location isn't allowed for Nefarith on this Mac, so this is for Home.");
    const gone = stub({ mac: { ask: async () => Promise.reject(new MacUnavailable("no Mac")) } });
    assert.match((await ask(gone.adapter, "forecast", {})).placeNote, /Mac app isn't connected/);
    await assert.rejects(gone.adapter.invoke("forecast", {}, ctxOf("")), /no places are saved\. In Settings › Connections › Weather, press Use My Location or add a place/);
  });

  it("asks the Mac again only after a while", async () => {
    let asks = 0;
    const { adapter, tick } = stub({ mac: { ask: async () => (asks++, { id: "x", ok: false, status: "needs_access" }) } });
    await ask(adapter, "forecast", { when: "now" });
    await ask(adapter, "forecast", { when: "now" });
    assert.equal(asks, 1);
    tick(61_000);
    await ask(adapter, "forecast", { when: "now" });
    assert.equal(asks, 2);
  });

  it("answers for a saved place by label, any town by name (not saved), and picks the country asked for", async () => {
    const { adapter, seen } = stub();
    assert.equal((await ask(adapter, "forecast", { place: "home", when: "now" })).place, "Home (Pune, Maharashtra, India)");
    assert.equal((await ask(adapter, "forecast", { place: "Paris", when: "now" })).place, "Paris, Île-de-France, France");
    const kochi = await ask(adapter, "forecast", { place: "Kochi, India", when: "now" });
    assert.equal(kochi.place, "Kochi, Kerala, India");
    // Each town is looked up once while the hub runs.
    await ask(adapter, "forecast", { place: "Paris", when: "today" });
    assert.equal(seen.filter((entry) => entry.url.hostname.startsWith("geocoding") && entry.url.searchParams.get("name") === "Paris").length, 1);
    await assert.rejects(adapter.invoke("forecast", { place: "Atlantis" }, ctxOf()), /doesn't know a place called "Atlantis"/);
  });

  it("keeps one forecast per place for 5 minutes", async () => {
    const { adapter, seen, tick } = stub();
    await ask(adapter, "forecast", { when: "now" });
    await ask(adapter, "forecast", { when: "this weekend" });
    await ask(adapter, "forecast", { when: "tomorrow", fields: ["humidity"] });
    const forecasts = () => seen.filter((entry) => entry.url.hostname === "api.open-meteo.com").length;
    assert.equal(forecasts(), 1);
    tick(5 * 60_000);
    await ask(adapter, "forecast", { when: "now" });
    assert.equal(forecasts(), 2);
    const url = seen.find((entry) => entry.url.hostname === "api.open-meteo.com")!.url;
    assert.equal(url.searchParams.get("forecast_days"), "16");
    assert.equal(url.searchParams.get("timezone"), "auto");
  });
});

/**
 * Real questions, each mapped to the call she makes and what the answer must carry. The point is
 * coverage: every question here is answered from one of four actions with plain params.
 */
const QUESTIONS: { q: string; action: string; params: Record<string, unknown>; check: (answer: Answer) => void }[] = [
  { q: "What's the weather like?", action: "forecast", params: { when: "now" }, check: (a) => assert.match(a.say, /^12° where you are, feels like 11°?|^12° where you are, mostly clear/) },
  { q: "Do I need a jacket right now?", action: "forecast", params: { when: "now", fields: ["feels_like"] }, check: (a) => assert.equal(a.feelsLikeC, 11) },
  { q: "Will it rain this weekend?", action: "forecast", params: { when: "this weekend", fields: ["rain"] }, check: (a) => assert.deepEqual([a.summary.rain.wettest[0], a.summary.rain.dryDays], ["Sat 12 Dec (80%, 8 mm)", ["Sun 13 Dec"]]) },
  { q: "Is it windy enough that cycling is a pain tomorrow?", action: "forecast", params: { when: "tomorrow", fields: ["wind"] }, check: (a) => assert.equal(a.summary.wind.cycling, "too windy to cycle comfortably") },
  { q: "Can I cycle to work today?", action: "forecast", params: { when: "today" }, check: (a) => assert.equal(a.summary.wind.cycling, "fine for cycling") },
  { q: "How cold will it get tonight?", action: "forecast", params: { when: "tonight" }, check: (a) => (assert.deepEqual([a.summary.temperature.lowC, a.summary.temperature.coldest], [10, "tomorrow 03:00"]), assert.match(a.say, /^Tonight where you are: 18° down to 10°, coldest around 03:00; dry; windy\.$/)) },
  { q: "What's the best day this week for laundry?", action: "forecast", params: { when: "this week" }, check: (a) => assert.equal(a.summary.bestDayForLaundry, "tomorrow") },
  { q: "What's the humidity in Pune tomorrow afternoon?", action: "forecast", params: { place: "Pune", when: "tomorrow afternoon", fields: ["humidity"] }, check: (a) => assert.deepEqual(a.summary.humidity, { lowPercent: 40, highPercent: 40 }) },
  { q: "What time is sunset on Saturday?", action: "forecast", params: { when: "saturday", fields: ["sun"] }, check: (a) => assert.equal(a.summary.sun[0].sunset, "17:58") },
  { q: "How much rain next week?", action: "forecast", params: { when: "next week", fields: ["rain"] }, check: (a) => assert.equal(a.summary.rain.totalMm, 14) },
  { q: "Do I need an umbrella?", action: "forecast", params: { when: "next 12 hours", fields: ["rain"] }, check: (a) => assert.equal(a.summary.rain.umbrella, "no") },
  { q: "Should I take an umbrella on Saturday?", action: "forecast", params: { when: "saturday", fields: ["rain"] }, check: (a) => assert.deepEqual([a.summary.rain.umbrella, a.summary.rain.firstLikely], ["yes", "Sat 12 Dec 15:00"]) },
  { q: "Will it rain at 6pm on Saturday?", action: "forecast", params: { when: "saturday 6pm" }, check: (a) => assert.match(a.say, /80% chance of rain \(2 mm\)/) },
  { q: "Will it rain at 6pm?", action: "forecast", params: { when: "6pm" }, check: (a) => assert.match(a.say, /^Today at 18:00 (?:where you are|in Pune): .*, 5% chance of rain/) },
  { q: "When's the best time for a run today?", action: "forecast", params: { when: "today" }, check: (a) => assert.match(a.summary.bestTimeOutside.at, /^\d\d:00–\d\d:00$/) },
  { q: "What's the hottest it'll be today, and when?", action: "forecast", params: { when: "today" }, check: (a) => assert.equal(a.summary.temperature.warmest, "15:00") },
  { q: "What's the UV like today?", action: "forecast", params: { when: "today", fields: ["uv"] }, check: (a) => assert.deepEqual(a.summary.uvMax, { index: 7, words: "high" }) },
  { q: "Is it going to snow?", action: "forecast", params: { when: "next 10 days", fields: ["snow"] }, check: (a) => assert.equal(a.summary.snowCm, 4) },
  { q: "Will it be foggy tomorrow morning?", action: "forecast", params: { when: "tomorrow morning", fields: ["visibility"] }, check: (a) => assert.equal(a.summary.visibilityLowestKm, 24) },
  { q: "Is the pressure dropping?", action: "forecast", params: { when: "next 48 hours", fields: ["pressure"] }, check: (a) => assert.equal(a.summary.pressure.trend, "falling") },
  { q: "How long is the day on Sunday?", action: "forecast", params: { when: "sunday", fields: ["daylight"] }, check: (a) => assert.equal(a.summary.sun[0].daylight, "11 h 3 min") },
  { q: "What's the forecast for the next two weeks?", action: "forecast", params: { when: "next 2 weeks" }, check: (a) => assert.equal(a.summary.rain.wetDays, 3) },
  { q: "Which day is warmest this week?", action: "forecast", params: { when: "this week" }, check: (a) => assert.equal(a.summary.temperature.warmestDay, "tomorrow (22°)") },
  { q: "Is it cloudy in Mumbai now?", action: "forecast", params: { place: "Mumbai", when: "now", fields: ["cloud"] }, check: (a) => assert.equal(a.cloudPercent, 20) },
  { q: "Hour by hour for the next 6 hours", action: "forecast", params: { hours: 6 }, check: (a) => assert.equal(Object.keys(a.hours).length, 6) },
  { q: "What's it like at home tomorrow?", action: "forecast", params: { place: "Home", when: "tomorrow" }, check: (a) => assert.match(a.say, /^Tomorrow in Pune: /) },
  { q: "What's the weather in Paris on 20 December?", action: "forecast", params: { place: "Paris", when: "20 dec" }, check: (a) => assert.equal(a.window, "Sun 20 Dec") },
  { q: "Is the air OK for a run?", action: "air", params: {}, check: (a) => assert.match(a.say, /^Air (?:where you are|in Pune) is unhealthy for sensitive groups now \(US AQI 129\)\.$/) },
  { q: "How bad is the air tomorrow?", action: "air", params: { when: "tomorrow" }, check: (a) => assert.deepEqual(a.worst, { at: "tomorrow 20:00", usAqi: 160, words: "unhealthy" }) },
  { q: "Is the pollen bad in Paris today?", action: "air", params: { place: "Paris", when: "today" }, check: (a) => assert.deepEqual(a.pollen, { grass: { peak: 45, words: "moderate" } }) },
  { q: "Is it warmer in Mumbai or Pune tomorrow?", action: "compare", params: { places: ["Pune", "Mumbai"], when: "tomorrow" }, check: (a) => assert.equal(a.differences.highC, 0) },
  { q: "Saturday or Sunday for a picnic?", action: "compare", params: { whens: ["saturday", "sunday"] }, check: (a) => assert.equal(a.say, "Sat 12 Dec 8° to 20°, 80% rain; Sun 13 Dec 2° to 14°, dry. So Sat 12 Dec is 6° warmer at the top, Sat 12 Dec is more likely to see rain.") },
  { q: "Which places do you know?", action: "places", params: {}, check: (a) => assert.deepEqual(a.saved.map((p: { label: string }) => p.label), ["Home", "Mumbai"]) },
];

describe("Weather: questions", () => {
  it(`answers ${QUESTIONS.length} real questions from four actions, each small enough to say`, async () => {
    const { adapter } = stub();
    for (const { q, action, params, check } of QUESTIONS) {
      const answer = await ask(adapter, action, params).catch((error: Error) => {
        throw new Error(`${q}: ${error.message}`);
      });
      try {
        check(answer);
      } catch (error) {
        throw new Error(`${q} → ${action} ${JSON.stringify(params)}: ${(error as Error).message}\n${JSON.stringify(answer).slice(0, 1500)}`);
      }
      assert.ok(JSON.stringify(answer).length < 3_600, `${q}: ${JSON.stringify(answer).length} characters`);
      if (action !== "places") assert.ok(typeof answer.say === "string" && answer.say.length < 260, `${q}: say is ${answer.say?.length}`);
    }
    assert.ok(QUESTIONS.length >= 25);
  });

  it("shows hour rows every 2 or 3 hours past 12, and the summary still covers every hour", async () => {
    const { adapter } = stub();
    const day = await ask(adapter, "forecast", { when: "saturday", fields: ["rain"] });
    assert.equal(day.rowsEvery, "2 hours");
    assert.equal(Object.keys(day.hours).length, 12);
    assert.equal(day.summary.rain.totalMm, 8);
    const two = await ask(adapter, "forecast", { hours: 48 });
    assert.equal(two.rowsEvery, "3 hours");
  });

  it("says plainly when a day is past the 16 days forecast", async () => {
    const { adapter } = stub();
    await assert.rejects(adapter.invoke("forecast", { when: "2027-01-20" }, ctxOf()), /no hours for Wed 20 Jan/);
  });

  it("checks: where it is now, and each saved place as found", async () => {
    const { adapter } = stub();
    assert.deepEqual(await adapter.check!(ctxOf()), { ok: true, detail: "12° in Pune now. Saved: Home: Pune, Maharashtra, India; Mumbai, Maharashtra, India." });
    await assert.rejects(adapter.check!(ctxOf("Nowhere = Atlantis")), /Nowhere: Open-Meteo doesn't know a place called "Atlantis"/);
  });
});

describe("Weather: manifest and gateway", () => {
  it("has a no-account manifest in the day group with flexible reads", () => {
    const { manifest } = weatherConnector;
    assert.equal(manifest.id, "weather");
    assert.equal(manifest.category, "day");
    assert.equal(manifest.icon, "cloud.sun.fill");
    assert.deepEqual(manifest.auth, { kind: "none" });
    assert.deepEqual(manifest.secrets, []);
    assert.deepEqual(manifest.config.map((field) => [field.key, field.type, field.required]), [["places", "text", false]]);
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [["forecast", "read"], ["air", "read"], ["compare", "read"], ["places", "read"]]);
    const forecast = manifest.actions[0]!.input;
    assert.deepEqual(forecast.safeParse({ city: "Pune", time: "tonight", include: "precipitation, gusts" }).data, { place: "Pune", when: "tonight", fields: ["rain", "wind"] });
    assert.equal(forecast.safeParse({ fields: ["sharks"] }).success, false);
    assert.equal(forecast.safeParse({ days: 17 }).success, false);
    const compare = manifest.actions[2]!.input;
    assert.equal(compare.safeParse({ places: ["Pune"] }).success, false);
    assert.equal(compare.safeParse({ places: ["Pune", "Mumbai"], whens: ["a", "b"] }).success, false);
    assert.deepEqual(compare.safeParse({ cities: ["Pune", "Mumbai"] }).data, { places: ["Pune", "Mumbai"] });
    assert.match(paramsHint(forecast, { fields: ["sharks"] }) ?? "", /"fields"\?: \["temperature"\|"feels_like"\|"rain"/);
  });

  it("runs through the gateway: refused while off, read once on, no address needed", async () => {
    const { adapter, seen } = stub();
    const connectors = createConnectors({ store: createConnectorStore(new DatabaseSync(":memory:")), secrets: createConnectorSecrets({}), adapters: [adapter], env: {}, master: () => ({ enabled: true, source: "default" }) });
    const off = await connectors.invoke({ connector: "weather", action: "forecast" });
    assert.equal(off.ok, false);
    assert.match(off.content, /Weather is off/);
    assert.equal(seen.length, 0);
    connectors.patch("weather", { enabled: true });
    assert.equal(connectors.view("weather")!.status, "ready");
    // No token: the places list can be saved from a page.
    assert.equal(connectors.patch("weather", { config: { places: "Home = Pune, India" } }).ok, true);
    const on = await connectors.invoke({ connector: "weather", action: "forecast", params: { when: "this weekend" } });
    assert.equal(on.ok, true);
    assert.match(on.content, /This weekend where you are/);
    const bad = await connectors.invoke({ connector: "weather", action: "forecast", params: { when: "whenever" } });
    assert.equal(bad.ok, false);
    assert.match(bad.content, /couldn't read when "whenever"/);
  });
});

describe("Weather: review fixes (6 Dec)", () => {
  it("reads bare clock times inside a part of the day, and tonight in the small hours, at 18:00 and 02:00", () => {
    const evening = (when: string) => parseWhen(when, "2026-12-10T18:00") as { from: string; to: string; label: string };
    assert.equal(evening("tonight at 9").from, "2026-12-10T21:00");
    assert.equal(evening("tonight at 2").from, "2026-12-11T02:00");
    assert.equal(evening("tonight at 11pm").from, "2026-12-10T23:00");
    assert.equal(evening("this evening at 7").from, "2026-12-10T19:00");
    assert.equal(evening("tomorrow afternoon at 3").from, "2026-12-11T15:00");
    assert.equal(evening("tomorrow morning at 7").from, "2026-12-11T07:00");
    assert.equal(evening("6pm").from, "2026-12-10T18:00");
    assert.equal(evening("5pm").from, "2026-12-11T17:00");
    // Rounding never crosses midnight into another day.
    assert.deepEqual(evening("tomorrow 11:45pm"), { kind: "hours", from: "2026-12-11T23:00", to: "2026-12-12T00:00", label: "tomorrow at 23:00", single: true });
    assert.equal(evening("tomorrow 10:40pm").from, "2026-12-11T23:00");
    assert.equal(evening("midnight").from, "2026-12-11T00:00");
    assert.deepEqual(evening("tonight"), { kind: "hours", from: "2026-12-10T18:00", to: "2026-12-11T06:00", label: "tonight" });

    const small = (when: string) => parseWhen(when, "2026-12-10T02:00") as { from: string; to: string; label: string };
    // At 2 in the morning, "tonight" is the night under way.
    assert.deepEqual(small("tonight"), { kind: "hours", from: "2026-12-10T02:00", to: "2026-12-10T06:00", label: "tonight" });
    assert.equal(small("tonight at 4").from, "2026-12-10T04:00");
    assert.equal(small("tomorrow night at 1").from, "2026-12-12T01:00");
    assert.equal(small("this morning").from, "2026-12-10T06:00");
    assert.equal(small("7am").from, "2026-12-10T07:00");
    assert.throws(() => small("13pm"), /isn't a time/);
  });

  it("stays under 4,000 characters once wrapped, even 48 hours with every field and a place note", async () => {
    const { adapter } = stub({ mac: { ask: async (): Promise<MacReply> => ({ id: "x", ok: false, status: "needs_access" }) } });
    for (const params of [{ hours: 48, fields: [...FIELDS] }, { when: "next 15 days", fields: [...FIELDS] }, { when: "tomorrow", fields: [...FIELDS] }]) {
      const result = await ask(adapter, "forecast", params);
      assert.ok(result.placeNote, "the note is kept");
      const wrapped = wrapResult("weather", "forecast", result);
      assert.equal(wrapped.includes("cut here"), false, JSON.stringify(params));
      assert.ok(JSON.stringify(result, null, 2).length <= 3_700, `${JSON.stringify(params)}: ${JSON.stringify(result, null, 2).length}`);
    }
    const two = await ask(adapter, "forecast", { hours: 48, fields: [...FIELDS] });
    assert.equal(two.rowsNote, "Some rows were left out to keep this short; the summary covers every hour or day.");
  });

  it("says dry all through only when every day is dry", async () => {
    const showery = () => {
      const body = fixture();
      (body.daily.precipitation_probability_max as number[])[10] = 35; // Sun 20 Dec
      return body;
    };
    const { adapter } = stub({ forecast: showery });
    const some = await ask(adapter, "forecast", { when: "2026-12-19 to 2026-12-22" });
    assert.match(some.say, /mostly dry, a chance of showers on Sun 20 Dec\.$/);
    const dry = await ask(stub().adapter, "forecast", { when: "2026-12-19 to 2026-12-22" });
    assert.match(dry.say, /dry all through\.$/);
  });

  it("picks the home country for a bare town name, and names the country when it's elsewhere", async () => {
    const { adapter } = stub();
    const kochi = await ask(adapter, "forecast", { place: "Kochi", when: "now" });
    assert.equal(kochi.place, "Kochi, Kerala, India");
    assert.match(kochi.say, / in Kochi, /);
    assert.doesNotMatch(kochi.say, /India/);
    const paris = await ask(adapter, "forecast", { place: "Paris", when: "now" });
    assert.match(paris.say, / in Paris, France, /);
    // No saved places: nearest to where the Mac is.
    const near = await ask(stub().adapter, "forecast", { when: "now" }, ctxOf(""));
    assert.equal(near.place, "where you are");
    const { adapter: bare } = stub();
    await ask(bare, "forecast", { when: "now" }, ctxOf(""));
    assert.equal((await ask(bare, "forecast", { place: "Kochi", when: "now" }, ctxOf(""))).place, "Kochi, Kerala, India");
  });

  it("gives the Mac a short while, remembers a silence for 10 minutes until it reconnects, and shares one ask", async () => {
    let asks = 0;
    let reconnect: () => void = () => undefined;
    const silent: LocationChannel = {
      ask: (_family, _op, _params, signal) => {
        asks += 1;
        return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("It was stopped."))));
      },
      onConnect: (listener) => ((reconnect = listener), () => undefined),
    };
    const { adapter, tick } = stub({ mac: silent, locationTimeoutMs: 20 });
    const first = await ask(adapter, "forecast", { when: "now" });
    assert.equal(first.placeNote, "The Mac didn't say where it is in time, so this is for Home.");
    tick(5 * 60_000);
    await ask(adapter, "forecast", { when: "now" });
    assert.equal(asks, 1);
    reconnect();
    await ask(adapter, "forecast", { when: "now" });
    assert.equal(asks, 2);
    // Check asks again whatever was remembered (right after the owner allows location).
    await adapter.check!(ctxOf());
    assert.equal(asks, 3);

    let shared = 0;
    const slow: LocationChannel = { ask: async () => (shared++, await new Promise((resolve) => setTimeout(resolve, 5)), { id: "x", ok: true, data: { latitude: 18.52, longitude: 73.86 } }) };
    const compare = await ask(stub({ mac: slow }).adapter, "compare", { whens: ["saturday", "sunday"] });
    assert.ok(compare.say);
    assert.equal(shared, 1);
  });

  it("air looks ahead only, and a missing wind direction isn't said", async () => {
    const { adapter } = stub();
    const air = await ask(adapter, "air", { when: "today" });
    assert.deepEqual(air.worst, { at: "20:00", usAqi: 160, words: "unhealthy" });
    const noDirection = () => {
      const body = fixture();
      Object.assign(body.current, { wind_direction_10m: null, wind_speed_10m: 25 });
      return body;
    };
    const now = await ask(stub({ forecast: noDirection }).adapter, "forecast", { when: "now" });
    assert.match(now.say, /, breezy, not raining\.$/);
    assert.equal(now.wind.from, undefined);
  });
});

describe("Weather: no when", () => {
  it("answers today plus a 7-day outlook, so a week question gets an answer, and says what to pass for more", async () => {
    const { adapter } = stub();
    const result = await ask(adapter, "forecast", {});
    assert.equal(result.window, "today");
    assert.match(result.forMore, /This covers today.*"when": "next 7 days"/);
    const outlook = result.summary.outlook;
    assert.equal(outlook.days, "Fri 11 Dec to Thu 17 Dec");
    assert.match(outlook.say, /^The next 7 days: (a chance of rain on .+|dry all through); highs -?\d+° to -?\d+°, lows -?\d+° to -?\d+°\.$/);
    assert.equal(outlook.rainDays.length + outlook.dryDays, 7);
    for (const line of outlook.rainDays) assert.match(line, /: \d+%/);
    // Every field, a place note and the outlook still fit the gateway's cap.
    const { adapter: noMac } = stub({ mac: { ask: async (): Promise<MacReply> => ({ id: "x", ok: false, status: "needs_access" }) } });
    const full = await ask(noMac, "forecast", { fields: [...FIELDS] });
    assert.ok(full.summary.outlook && full.placeNote);
    assert.equal(wrapResult("weather", "forecast", full).includes("cut here"), false);
    assert.ok(JSON.stringify(full, null, 2).length <= 3_700);
    // Any explicit window has no outlook.
    for (const params of [{ when: "today" }, { hours: 6 }, { days: 3 }, { when: "next week" }]) {
      const other = await ask(adapter, "forecast", params);
      assert.equal(other.forMore, undefined, JSON.stringify(params));
      assert.equal(other.summary?.outlook, undefined, JSON.stringify(params));
    }
  });
});
