import { z } from "zod";
import { macRequests, MacUnavailable, type MacReply } from "../../mac-requests.ts";
import { withAliases } from "../params.ts";
import type { AdapterContext, ConnectorAdapter } from "../types.ts";
import { bodyReason, clip, requestJson, type FetchLike } from "./http.ts";
import { AIR_CURRENT, AIR_HOURLY, shapeAir } from "./weather-air.ts";
import { CURRENT_VARS, DAILY_VARS, FIELDS, HOURLY_VARS, localNow, shapeCompare, shapeForecast, type Field, type Forecast, type Place } from "./weather-shape.ts";
import { MAX_DAYS, MAX_HOURS, parseWhen, WHEN_HELP } from "./weather-window.ts";

export type { Place } from "./weather-shape.ts";

/**
 * Weather (id `weather`): any weather question, from Open-Meteo (https://open-meteo.com/en/docs),
 * no account. Where: the Mac's current location by default (asked over the hub → Mac channel,
 * family `location`; CoreLocation on the Mac, nothing else), else the first saved place; or any
 * saved place by its label; or any other place by name, looked up with Open-Meteo's geocoding
 * (https://open-meteo.com/en/docs/geocoding-api) and not saved.
 *
 * Three flexible reads (forecast for a window with the fields asked for, air quality and pollen,
 * a comparison of two places or two windows) and `places`. One forecast call per place (current,
 * hourly and daily, 16 days) answers every question about it for 5 minutes; air quality is kept
 * 10 minutes; a looked-up town is kept while the hub runs. Open-Meteo's free API is for
 * non-commercial use under 10,000 calls a day, data CC BY 4.0 (https://open-meteo.com/en/terms).
 * Coordinates go out rounded to 2 decimals (about 1 km). Metric: °C, km/h, mm, cm of snow.
 */

export const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";
export const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
export const AIR_URL = "https://air-quality-api.open-meteo.com/v1/air-quality";
export const FORECAST_CACHE_MS = 5 * 60_000;
export const AIR_CACHE_MS = 10 * 60_000;
/** A location fix is good for this long; a "no" from the Mac is believed for a minute. */
export const LOCATION_CACHE_MS = 10 * 60_000;
export const LOCATION_RETRY_MS = 60_000;
/** The Mac gets this long to say where it is; one that doesn't answer isn't asked again for 10 minutes (or until it reconnects). */
export const LOCATION_TIMEOUT_MS = 2_800;
export const LOCATION_SILENT_MS = 10 * 60_000;
/** A location fix is named after a saved place this close. */
export const NEAR_KM = 10;
export const MAX_SAVED_PLACES = 10;

/** A saved place as the owner typed it: "Home = Pune, India" → label Home, town "Pune, India". */
export type SavedPlace = { label: string; town: string };

/** The `places` config value: entries split by ";" or new lines, each "Label = town" or just a town. */
export function parsePlaces(raw: string | undefined): SavedPlace[] {
  const out: SavedPlace[] = [];
  for (const entry of (raw ?? "").split(/[;\n]/)) {
    const text = entry.trim();
    if (!text) continue;
    const [left, ...right] = text.split("=");
    const town = (right.length ? right.join("=") : left!).trim();
    const label = (right.length ? left! : town.split(",")[0]!).trim();
    if (town && label && !out.some((place) => place.label.toLowerCase() === label.toLowerCase())) out.push({ label: clip(label, 40), town: clip(town, 100) });
    if (out.length >= MAX_SAVED_PLACES) break;
  }
  return out;
}

/** The places list back as one config value (what the Mac page writes). */
export const formatPlaces = (places: SavedPlace[]) => places.map((place) => (place.label === place.town.split(",")[0]!.trim() ? place.town : `${place.label} = ${place.town}`)).join("; ");

/** "38.72, -9.14" as coordinates. */
export function coordinates(text: string): { latitude: number; longitude: number } | null {
  const match = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const HERE = /^(?:here|current(?: location)?|my (?:current )?location|where i am|my area|nearby|local|location)$/i;

type GeoResult = { name?: unknown; latitude?: unknown; longitude?: unknown; timezone?: unknown; country?: unknown; country_code?: unknown; admin1?: unknown };
/** A looked-up town: its short name for sentences, and its full name to show. */
export type Found = { name: string; full: string; country: string; countryCode: string; latitude: number; longitude: number; timezone: string };

function foundOf(result: GeoResult): Found | null {
  if (typeof result.latitude !== "number" || typeof result.longitude !== "number") return null;
  const name = clip(result.name, 60);
  const parts = [name, clip(result.admin1, 60), clip(result.country, 60)].filter(Boolean);
  const full = parts.filter((part, index) => index === 0 || !part.toLowerCase().startsWith(name.toLowerCase())).join(", ");
  return {
    name: name || "there",
    full: full || "there",
    country: clip(result.country, 60),
    countryCode: typeof result.country_code === "string" ? result.country_code.toUpperCase() : "",
    latitude: result.latitude, longitude: result.longitude, timezone: typeof result.timezone === "string" && result.timezone ? result.timezone : "auto" };
}

/** Distance in km (haversine), to name a location fix after a saved place nearby. */
export function km(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export type LocationChannel = {
  ask(family: "location", op: "current", params: unknown, signal?: AbortSignal): Promise<MacReply>;
  /** Called when the Mac app (re)connects: a remembered failure is forgotten. */
  onConnect?(listener: () => void): () => void;
};
export type WeatherDeps = { fetch: FetchLike; now: () => number; mac: LocationChannel; locationTimeoutMs?: number };
const realDeps: WeatherDeps = { fetch: (url, init) => fetch(url, init), now: () => Date.now(), mac: macRequests };

/** What the Mac said about where it is. */
type Fix = { ok: true; latitude: number; longitude: number } | { ok: false; why: string; silent?: boolean };

const placeInput = z.string().trim().min(1).max(100);
const whenInput = z.string().trim().min(1).max(60);

/** The names she reaches for, mapped onto the fields. */
const FIELD_SYNONYMS: Record<string, Field> = {
  temp: "temperature",
  temperatures: "temperature",
  hot: "temperature",
  cold: "temperature",
  feels: "feels_like",
  feelslike: "feels_like",
  apparent_temperature: "feels_like",
  precipitation: "rain",
  rainfall: "rain",
  precip: "rain",
  showers: "rain",
  snowfall: "snow",
  clouds: "cloud",
  cloud_cover: "cloud",
  cloudy: "cloud",
  wind_speed: "wind",
  gusts: "wind",
  gust: "wind",
  wind_gusts: "wind",
  uv_index: "uv",
  sunrise: "sun",
  sunset: "sun",
  daylight_duration: "daylight",
  sunshine: "daylight",
  day_length: "daylight",
  fog: "visibility",
  air_pressure: "pressure",
  barometer: "pressure",
};
const fieldsInput = z.preprocess(
  (raw) => {
    const list = typeof raw === "string" ? raw.split(/[,\s]+/) : raw;
    if (!Array.isArray(list)) return raw;
    const mapped = list.map((entry) => (typeof entry === "string" ? (FIELD_SYNONYMS[entry.trim().toLowerCase().replace(/[\s-]+/g, "_")] ?? entry.trim().toLowerCase().replace(/[\s-]+/g, "_")) : entry));
    return [...new Set(mapped.filter((entry) => entry !== ""))];
  },
  z.array(z.enum(FIELDS)).max(FIELDS.length),
);

const ALIASES = { location: "place", city: "place", town: "place", where: "place", time: "when", window: "when", day: "when", date: "when", period: "when", include: "fields", details: "fields", variables: "fields" };

export const forecastInput = withAliases(
  z
    .object({
      place: placeInput.optional(),
      when: whenInput.optional(),
      hours: z.number().int().min(1).max(MAX_HOURS).optional(),
      days: z.number().int().min(1).max(MAX_DAYS - 1).optional(),
      fields: fieldsInput.optional(),
    })
    .strict(),
  ALIASES,
);
export const airInput = withAliases(z.object({ place: placeInput.optional(), when: whenInput.optional() }).strict(), ALIASES);
export const compareInput = withAliases(
  z
    .object({
      places: z.array(placeInput).length(2).optional(),
      whens: z.array(whenInput).length(2).optional(),
      place: placeInput.optional(),
      when: whenInput.optional(),
    })
    .strict()
    .refine((value) => Boolean(value.places) !== Boolean(value.whens), { message: 'send "places" (two places, same when) or "whens" (two windows, one place), not both' }),
  { ...ALIASES, locations: "places", cities: "places", towns: "places", times: "whens", days: "whens", dates: "whens", windows: "whens" },
);

export function createWeatherConnector(deps: WeatherDeps = realDeps): ConnectorAdapter {
  const found = new Map<string, Promise<Found>>();
  const forecasts = new Map<string, { at: number; data: Promise<Forecast> }>();
  const airs = new Map<string, { at: number; data: Promise<Forecast> }>();
  let fix: { at: number; value: Fix } | null = null;

  async function getJson(url: URL, signal: AbortSignal): Promise<unknown> {
    const { status, body } = await requestJson(deps.fetch, url.toString(), { method: "GET", headers: { Accept: "application/json" }, signal });
    if (status === 429) throw new Error("Open-Meteo says too many requests for now; try again in a while");
    if (status < 200 || status >= 300) {
      const reason = clip((body as { reason?: unknown })?.reason, 160) || bodyReason(body);
      throw new Error(`Open-Meteo answered ${status}${reason ? `: ${reason}` : ""}`);
    }
    return body;
  }

  /** Where "home" is, to pick between towns of the same name: the first saved place's country, else near the Mac's last fix. */
  type Home = { countryCode?: string; near?: { latitude: number; longitude: number } };
  async function homeOf(ctx: AdapterContext): Promise<Home> {
    const first = parsePlaces(ctx.config.places)[0];
    if (first) {
      const where = await lookUp(first.town, ctx.signal, {}).catch(() => null);
      if (where?.countryCode) return { countryCode: where.countryCode };
    }
    return fix?.value.ok ? { near: { latitude: fix.value.latitude, longitude: fix.value.longitude } } : {};
  }

  /**
   * A town, looked up once while the hub runs (per home). Of about 10 matches: one fitting a
   * "Town, Country" qualifier, else one in the home country, else the nearest to the Mac, else
   * Open-Meteo's first.
   */
  function lookUp(town: string, signal: AbortSignal, home: Home): Promise<Found> {
    const key = `${town.trim().toLowerCase()}|${home.countryCode ?? (home.near ? `${home.near.latitude},${home.near.longitude}` : "")}`;
    const kept = found.get(key);
    if (kept) return kept;
    const job = (async (): Promise<Found> => {
      const fixed = coordinates(town);
      if (fixed) return { name: `${fixed.latitude}, ${fixed.longitude}`, full: `${fixed.latitude}, ${fixed.longitude}`, country: "", countryCode: "", ...fixed, timezone: "auto" };
      const search = async (name: string, count: number) => {
        const url = new URL(GEOCODE_URL);
        url.searchParams.set("name", name);
        url.searchParams.set("count", String(count));
        url.searchParams.set("language", "en");
        url.searchParams.set("format", "json");
        const body = (await getJson(url, signal)) as { results?: unknown };
        return Array.isArray(body?.results) ? (body.results as GeoResult[]) : [];
      };
      const [name, ...rest] = town.split(",").map((part) => part.trim()).filter(Boolean);
      const hints = rest.map((part) => part.toLowerCase());
      const fits = (result: GeoResult) => [result.country, result.country_code, result.admin1].some((field) => typeof field === "string" && hints.some((hint) => field.toLowerCase().startsWith(hint)));
      let results = await search(town.trim(), 10);
      // Open-Meteo matches a qualifier only exactly ("Kochi, Kerala, India" finds nothing): search the name, filter here.
      if (!results.length && name && hints.length) results = (await search(name, 20)).filter(fits);
      const candidates = results.map(foundOf).filter((entry): entry is Found => entry !== null);
      if (!candidates.length) throw new Error(`Open-Meteo doesn't know a place called "${clip(town, 60)}". Try the town and country ("Kochi, India"), a postcode, or coordinates ("18.52, 73.86")`);
      if (hints.length) return candidates[results.findIndex(fits)] ?? candidates[0]!;
      if (home.countryCode) {
        const inHome = candidates.find((entry) => entry.countryCode === home.countryCode);
        if (inHome) return inHome;
      }
      if (home.near) return [...candidates].sort((a, b) => km(a, home.near!) - km(b, home.near!))[0]!;
      return candidates[0]!;
    })();
    found.set(key, job);
    job.catch(() => found.delete(key));
    if (found.size > 60) found.delete(found.keys().next().value!);
    return job;
  }

  /** Where the Mac is, from CoreLocation in the Mac app. Never prompts: the Mac answers needs_access until the owner allows it on the page. */
  let asking: Promise<Fix> | null = null;
  deps.mac.onConnect?.(() => {
    if (fix && !fix.value.ok) fix = null;
  });
  function locate(signal: AbortSignal, fresh = false): Promise<Fix> {
    const now = deps.now();
    const ttl = fix ? (fix.value.ok ? LOCATION_CACHE_MS : fix.value.silent ? LOCATION_SILENT_MS : LOCATION_RETRY_MS) : 0;
    if (fix && !fresh && now - fix.at < ttl) return Promise.resolve(fix.value);
    // One ask at a time: two places compared, or two calls at once, share it.
    if (asking) return asking;
    const job = (async (): Promise<Fix> => {
      const own = new AbortController();
      const timer = setTimeout(() => own.abort(), deps.locationTimeoutMs ?? LOCATION_TIMEOUT_MS);
      const stop = () => own.abort();
      signal.addEventListener("abort", stop, { once: true });
      let value: Fix;
      try {
        const reply = await deps.mac.ask("location", "current", {}, own.signal);
        const data = (reply.data ?? {}) as { latitude?: unknown; longitude?: unknown };
        if (reply.ok && typeof data.latitude === "number" && typeof data.longitude === "number" && Math.abs(data.latitude) <= 90 && Math.abs(data.longitude) <= 180) {
          value = { ok: true, latitude: round2(data.latitude), longitude: round2(data.longitude) };
        } else if (reply.status === "needs_access") value = { ok: false, why: "Location isn't allowed for Nefarith on this Mac" };
        else value = { ok: false, why: clip(reply.error, 160) || "The Mac couldn't find its location" };
      } catch (error) {
        if (signal.aborted) throw error;
        if (own.signal.aborted) value = { ok: false, why: "The Mac didn't say where it is in time", silent: true };
        else value = { ok: false, why: error instanceof MacUnavailable ? "No current location: the Mac app isn't connected" : "The Mac couldn't find its location" };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
      }
      fix = { at: deps.now(), value };
      return value;
    })();
    asking = job;
    job.finally(() => {
      if (asking === job) asking = null;
    }).catch(() => undefined);
    return job;
  }

  /** A saved place: the first one sets home, the rest are found with it. */
  async function savedLookup(entry: SavedPlace, ctx: AdapterContext): Promise<Found> {
    const first = parsePlaces(ctx.config.places)[0];
    const home = first && first.label === entry.label ? {} : await homeOf(ctx);
    return lookUp(entry.town, ctx.signal, home);
  }

  /** A saved place already looked up, without asking anything. */
  async function knownSaved(entry: SavedPlace): Promise<Found | null> {
    const prefix = `${entry.town.trim().toLowerCase()}|`;
    for (const [key, job] of found) if (key.startsWith(prefix)) return job.catch(() => null);
    return null;
  }

  /** A found town as a place; the country is said when it isn't home ("in Kochi, Japan"). */
  const placeOf = (where: Found, home: Home, label?: string): Place => {
    const abroad = Boolean(home.countryCode && where.countryCode && where.countryCode !== home.countryCode && where.country);
    return {
      name: label && label.toLowerCase() !== where.name.toLowerCase() ? `${label} (${where.full})` : where.full,
      phrase: `in ${where.name}${abroad ? `, ${where.country}` : ""}`,
      latitude: round2(where.latitude),
      longitude: round2(where.longitude),
      timezone: "auto",
    };
  };

  /** The place a call is for, and a note when it isn't the one she might expect. */
  async function resolve(name: string | undefined, ctx: AdapterContext, fresh = false): Promise<{ place: Place; note?: string }> {
    const saved = parsePlaces(ctx.config.places);
    const wanted = name?.trim();
    if (wanted && !HERE.test(wanted)) {
      const home = await homeOf(ctx);
      const match = saved.find((place) => place.label.toLowerCase() === wanted.toLowerCase() || place.town.toLowerCase() === wanted.toLowerCase());
      if (match) return { place: placeOf(await savedLookup(match, ctx), home, match.label) };
      return { place: placeOf(await lookUp(wanted, ctx.signal, home), home) };
    }
    const here = await locate(ctx.signal, fresh);
    if (here.ok) {
      // Named after a saved place within 10 km whose town was already looked up (no extra request);
      // never by its coordinates, since the name she says goes to the chat model.
      for (const entry of saved) {
        const known = await knownSaved(entry);
        if (known && km(known, here) <= NEAR_KM) return { place: { name: entry.label, phrase: `in ${known.name}`, latitude: here.latitude, longitude: here.longitude, timezone: "auto" } };
      }
      return { place: { name: "where you are", phrase: "where you are", latitude: here.latitude, longitude: here.longitude, timezone: "auto" } };
    }
    const first = saved[0];
    if (first) return { place: placeOf(await lookUp(first.town, ctx.signal, {}), {}, first.label), note: `${here.why}, so this is for ${first.label}.` };
    throw new Error(`${here.why}, and no places are saved. In Settings › Connections › Weather, press Use My Location or add a place; or ask about a town by name`);
  }

  function cached(map: Map<string, { at: number; data: Promise<Forecast> }>, key: string, ttl: number, load: () => Promise<Forecast>): Promise<Forecast> {
    const now = deps.now();
    const kept = map.get(key);
    if (kept && now - kept.at < ttl) return kept.data;
    const data = load();
    map.set(key, { at: now, data });
    data.catch(() => {
      if (map.get(key)?.data === data) map.delete(key);
    });
    for (const [other, entry] of map) if (now - entry.at >= ttl) map.delete(other);
    return data;
  }

  function forecastFor(place: Place, signal: AbortSignal): Promise<Forecast> {
    return cached(forecasts, `${place.latitude},${place.longitude}`, FORECAST_CACHE_MS, async () => {
      const url = new URL(FORECAST_URL);
      url.searchParams.set("latitude", String(place.latitude));
      url.searchParams.set("longitude", String(place.longitude));
      url.searchParams.set("current", CURRENT_VARS.join(","));
      url.searchParams.set("hourly", HOURLY_VARS.join(","));
      url.searchParams.set("daily", DAILY_VARS.join(","));
      url.searchParams.set("timezone", place.timezone);
      url.searchParams.set("forecast_days", String(MAX_DAYS));
      const body = (await getJson(url, signal)) as Forecast;
      if (!body || typeof body !== "object" || !body.current || !body.hourly) throw new Error("the answer wasn't an Open-Meteo forecast");
      return body;
    });
  }

  function airFor(place: Place, signal: AbortSignal): Promise<Forecast> {
    return cached(airs, `${place.latitude},${place.longitude}`, AIR_CACHE_MS, async () => {
      const url = new URL(AIR_URL);
      url.searchParams.set("latitude", String(place.latitude));
      url.searchParams.set("longitude", String(place.longitude));
      url.searchParams.set("current", AIR_CURRENT.join(","));
      url.searchParams.set("hourly", AIR_HOURLY.join(","));
      url.searchParams.set("timezone", place.timezone);
      url.searchParams.set("forecast_days", "5");
      const body = (await getJson(url, signal)) as Forecast;
      if (!body || typeof body !== "object" || !body.current) throw new Error("the answer wasn't an Open-Meteo air quality forecast");
      return body;
    });
  }

  const withNote = <T extends object>(answer: T, note: string | undefined) => (note ? { ...answer, placeNote: note } : answer);

  return {
    manifest: {
      id: "weather",
      name: "Weather",
      blurb: "Any weather question: now, by the hour, the next 16 days, rain, wind, UV, sunrise and air quality, where you are or anywhere. Forecasts by Open-Meteo.",
      kind: "builtin",
      version: 1,
      category: "day",
      icon: "cloud.sun.fill",
      docs: "weather.md",
      auth: { kind: "none" },
      actions: [
        {
          id: "forecast",
          tier: "read",
          description: `Any weather question. params {"place"?: a saved place's label, a town, or "here" (default: where the Mac is, else the first saved place), "when"?: ${WHEN_HELP} (default: the rest of today plus a short 7-day outlook; pass it for anything past today: "next week", "this weekend", "tomorrow", "Saturday 6pm", "next 15 days"), "hours"?: 1–48, "days"?: 1–15 from tomorrow, "fields"?: [${FIELDS.map((field) => `"${field}"`).join(", ")}]}. Returns \`say\` (one sentence) and a worked \`summary\` (warmest and coldest, umbrella yes/maybe/no with when rain starts, wettest and dry days, windiest, cycling, best time or day to be outside, best day for laundry, UV, sunrise and sunset), then rows per hour or day with the fields asked for.`,
          input: forecastInput,
        },
        {
          id: "air",
          tier: "read",
          description: 'Air quality and pollen: US and European AQI with words, PM2.5, PM10, ozone, NO2, the worst hour in the window, pollen (Europe only). params {"place"?, "when"?: now (default), today, tomorrow, … up to 5 days}.',
          input: airInput,
        },
        {
          id: "compare",
          tier: "read",
          description:
            'Two places or two windows side by side, with the differences (warmer, wetter, windier). params {"places": [a, b], "when"?} or {"whens": [a, b], "place"?}, e.g. {"places": ["Pune", "Mumbai"], "when": "tomorrow"} or {"whens": ["saturday", "sunday"]}.',
          input: compareInput,
        },
        { id: "places", tier: "read", description: "The saved places (labels and towns) and whether the Mac's current location can be used.", input: z.object({}).strict() },
      ],
      secrets: [],
      config: [{ key: "places", label: "Saved places", type: "text", placeholder: "Home = Pune, India; Office = Mumbai", required: false }],
    },
    async check(ctx) {
      const saved = parsePlaces(ctx.config.places);
      // Every saved place at once; a Check right after allowing location asks the Mac again.
      const named = await Promise.all(
        saved.map(async (entry) => {
          const where = await savedLookup(entry, ctx).catch((error: unknown) => {
            throw new Error(`${entry.label}: ${error instanceof Error ? error.message : String(error)}`);
          });
          return entry.label.toLowerCase() === where.name.toLowerCase() ? where.full : `${entry.label}: ${where.full}`;
        }),
      );
      const { place, note } = await resolve(undefined, ctx, true);
      const forecast = await forecastFor(place, ctx.signal);
      const temp = forecast.current?.temperature_2m;
      const nowSaid = `${typeof temp === "number" ? `${Math.round(temp)}° ` : ""}${place.phrase} now`;
      const placesSaid = named.length ? ` Saved: ${named.join("; ")}.` : "";
      return { ok: true, detail: `${nowSaid}.${note ? ` ${note}` : ""}${placesSaid}` };
    },
    async invoke(action, params, ctx) {
      switch (action) {
        case "forecast": {
          const input = forecastInput.parse(params ?? {});
          const { place, note } = await resolve(input.place, ctx);
          const forecast = await forecastFor(place, ctx.signal);
          const window = parseWhen(input.when, localNow(forecast), { hours: input.hours, days: input.days });
          // No when, hours or days: today, plus a 7-day outlook, so a week question still gets an answer.
          const bare = !input.when?.trim() && !input.hours && !input.days;
          return shapeForecast(place, forecast, window, input.fields, note, { outlook: bare });
        }
        case "air": {
          const input = airInput.parse(params ?? {});
          const { place, note } = await resolve(input.place, ctx);
          const air = await airFor(place, ctx.signal);
          const nowLocal = typeof air.current?.time === "string" ? air.current.time : new Date(deps.now()).toISOString().slice(0, 16);
          return withNote(shapeAir(place, air, parseWhen(input.when ?? "now", nowLocal)), note);
        }
        case "compare": {
          const input = compareInput.parse(params ?? {});
          const sides = input.places
            ? await Promise.all(input.places.map(async (name) => ({ label: name, ...(await resolve(name, ctx)), when: input.when })))
            : await Promise.all(input.whens!.map(async (when) => ({ label: when, ...(await resolve(input.place, ctx)), when })));
          const shaped = await Promise.all(
            sides.map(async (side) => {
              const forecast = await forecastFor(side.place, ctx.signal);
              const window = parseWhen(side.when, localNow(forecast));
              return { label: input.places ? side.label : window.label, place: side.place, forecast, window };
            }),
          );
          return withNote(shapeCompare(shaped), sides.find((side) => side.note)?.note);
        }
        case "places": {
          const here = await locate(ctx.signal);
          const saved = parsePlaces(ctx.config.places);
          return {
            currentLocation: here.ok ? "available (the default)" : `not available: ${here.why}`,
            saved: saved.map((place) => ({ label: place.label, town: place.town })),
            default: here.ok ? "where the Mac is" : (saved[0]?.label ?? "none: ask the owner for a town, or to add one in Settings › Connections › Weather"),
          };
        }
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

export const weatherConnector = createWeatherConnector();
