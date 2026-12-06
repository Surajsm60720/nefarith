import { addDays, hoursIn, type Window } from "./weather-window.ts";
import { num, when, type Forecast, type Place } from "./weather-shape.ts";
import { euAqiWords, max, pollenWords, present, tenth, usAqiWords } from "./weather-words.ts";

/** Open-Meteo's air quality forecast (https://open-meteo.com/en/docs/air-quality-api): AQI, particles, gases, pollen (Europe only). */

// --- Air quality ----------------------------------------------------------------------------

export const AIR_CURRENT = ["us_aqi", "european_aqi", "pm2_5", "pm10", "ozone", "nitrogen_dioxide", "dust"];
export const AIR_HOURLY = ["us_aqi", "european_aqi", "pm2_5", "alder_pollen", "birch_pollen", "grass_pollen", "mugwort_pollen", "olive_pollen", "ragweed_pollen"];
const POLLEN = ["alder", "birch", "grass", "mugwort", "olive", "ragweed"];

export function shapeAir(place: Place, air: Forecast, window: Window) {
  const current = air.current ?? {};
  const value = (key: string) => (typeof current[key] === "number" && Number.isFinite(current[key]) ? (current[key] as number) : null);
  const series = air.hourly;
  const times = series?.time ?? [];
  const nowLocal = typeof current.time === "string" ? current.time : (times[0] ?? "");
  const today = nowLocal.slice(0, 10);
  // Only hours from now on: the morning's air is gone by the afternoon.
  const fromHour = `${nowLocal.slice(0, 13)}:00`;
  const keys = window.kind === "hours" ? new Set(hoursIn(window)) : window.kind === "days" ? null : new Set(hoursIn({ from: `${nowLocal.slice(0, 13)}:00`, to: `${addDays(today, 1)}T00:00` }));
  const indexes = times.flatMap((time, index) =>
    time < fromHour ? [] : keys ? (keys.has(time) ? [index] : []) : window.kind === "days" && window.dates.includes(time.slice(0, 10)) ? [index] : [],
  );
  if (window.kind !== "now" && !indexes.length) throw new Error(`Open-Meteo's air forecast goes ${Math.round(times.length / 24)} days ahead; ${window.label} is past that`);
  const worst = indexes.reduce<number | null>((best, index) => ((num(series, "us_aqi", index) ?? -1) > (best === null ? -1 : (num(series, "us_aqi", best) ?? -1)) ? index : best), null);
  const pollen = Object.fromEntries(
    POLLEN.flatMap((kind) => {
      const peak = max(present(indexes.map((index) => num(series, `${kind}_pollen`, index))));
      return peak !== null && peak >= 1 ? [[kind, { peak: Math.round(peak), words: pollenWords(peak) }]] : [];
    }),
  );
  const pollenKnown = indexes.some((index) => POLLEN.some((kind) => num(series, `${kind}_pollen`, index) !== null));
  const us = value("us_aqi");
  const eu = value("european_aqi");
  const worstUs = worst === null ? null : num(series, "us_aqi", worst);
  const nowSaid = us !== null ? `Air ${place.phrase} is ${usAqiWords(us)} now (US AQI ${Math.round(us)})` : `No air reading for ${place.name} now`;
  const worstSaid =
    window.kind !== "now" && worstUs !== null && worst !== null && (us === null || worstUs > us)
      ? `; ${window.label} it peaks around ${when(times[worst]!, today)} at ${Math.round(worstUs)}, ${usAqiWords(worstUs)}`
      : "";
  const pollenSaid = Object.keys(pollen).length
    ? `. Pollen: ${Object.entries(pollen)
        .map(([kind, level]) => `${kind} ${level.words}`)
        .join(", ")}`
    : "";
  return {
    place: place.name,
    window: window.label,
    say: `${nowSaid}${worstSaid}${pollenSaid}.`,
    now: {
      usAqi: us === null ? null : { value: Math.round(us), words: usAqiWords(us) },
      europeanAqi: eu === null ? null : { value: Math.round(eu), words: euAqiWords(eu) },
      pm2_5: tenth(value("pm2_5")),
      pm10: tenth(value("pm10")),
      ozone: tenth(value("ozone")),
      nitrogenDioxide: tenth(value("nitrogen_dioxide")),
      ...(value("dust") ? { dust: tenth(value("dust")) } : {}),
      units: "µg/m³",
    },
    ...(window.kind !== "now" && worst !== null && worstUs !== null ? { worst: { at: when(times[worst]!, today), usAqi: Math.round(worstUs), words: usAqiWords(worstUs) } } : {}),
    pollen: pollenKnown ? (Object.keys(pollen).length ? pollen : "none to speak of") : "not forecast here (Open-Meteo has pollen for Europe only)",
  };
}
