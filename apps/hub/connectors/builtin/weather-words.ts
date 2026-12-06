/**
 * Weather's words and small number helpers: WMO codes, wind, cycling, UV, air quality and pollen
 * bands, rounding.
 */

/** WMO weather interpretation codes (Open-Meteo's `weather_code`) in plain words. */
const WMO: Record<number, string> = {
  0: "clear",
  1: "mostly clear",
  2: "partly cloudy",
  3: "cloudy",
  45: "foggy",
  48: "foggy with frost",
  51: "light drizzle",
  53: "drizzle",
  55: "heavy drizzle",
  56: "freezing drizzle",
  57: "heavy freezing drizzle",
  61: "light rain",
  63: "rain",
  65: "heavy rain",
  66: "freezing rain",
  67: "heavy freezing rain",
  71: "light snow",
  73: "snow",
  75: "heavy snow",
  77: "snow grains",
  80: "light showers",
  81: "showers",
  82: "heavy showers",
  85: "snow showers",
  86: "heavy snow showers",
  95: "thunderstorms",
  96: "thunderstorms with hail",
  99: "thunderstorms with heavy hail",
};
export const conditions = (code: number | null) => (code !== null && WMO[code] ? WMO[code]! : "unknown");
/** Codes that mean something is falling (drizzle, rain, snow, showers, storms). */
export const wetCode = (code: number | null) => code !== null && code >= 51;

export const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const COMPASS_WORDS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
export const compassIndex = (degrees: number) => Math.round((((degrees % 360) + 360) % 360) / 45) % 8;

/** Wind speed (km/h) in words, roughly the Beaufort scale. */
export function windWords(kmh: number): string {
  if (kmh < 6) return "calm";
  if (kmh < 20) return "light wind";
  if (kmh < 30) return "breezy";
  if (kmh < 50) return "windy";
  if (kmh < 75) return "very windy";
  return "gale-force wind";
}

/** Whether a bike ride is pleasant, from steady wind and gusts (km/h). */
export function cyclingWords(wind: number, gusts: number): string {
  if (wind < 15 && gusts < 30) return "fine for cycling";
  if (wind < 25 && gusts < 40) return "OK for cycling, a bit of headwind";
  if (wind < 35 && gusts < 55) return "hard going on a bike";
  return "too windy to cycle comfortably";
}

/** UV index in the WHO's words. */
export function uvWords(index: number): string {
  if (index < 3) return "low";
  if (index < 6) return "moderate";
  if (index < 8) return "high";
  if (index < 11) return "very high";
  return "extreme";
}

/** US AQI bands (EPA). */
export function usAqiWords(aqi: number): string {
  if (aqi <= 50) return "good";
  if (aqi <= 100) return "moderate";
  if (aqi <= 150) return "unhealthy for sensitive groups";
  if (aqi <= 200) return "unhealthy";
  if (aqi <= 300) return "very unhealthy";
  return "hazardous";
}

/** European AQI bands (EEA). */
export function euAqiWords(aqi: number): string {
  if (aqi <= 20) return "good";
  if (aqi <= 40) return "fair";
  if (aqi <= 60) return "moderate";
  if (aqi <= 80) return "poor";
  if (aqi <= 100) return "very poor";
  return "extremely poor";
}

/** Pollen, grains/m³, on one rough shared scale. */
export function pollenWords(grains: number): string {
  if (grains < 1) return "none";
  if (grains < 20) return "low";
  if (grains < 80) return "moderate";
  if (grains < 200) return "high";
  return "very high";
}

export const whole = (value: number | null) => (value === null ? null : Math.round(value));
export const tenth = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);
export const deg = (value: number | null) => (value === null ? "?" : `${Math.round(value)}°`);
export const clockOf = (local: string | null) => (local && local.length >= 16 ? local.slice(11, 16) : null);
export const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
export const max = (values: number[]) => (values.length ? Math.max(...values) : null);
export const min = (values: number[]) => (values.length ? Math.min(...values) : null);
export const mean = (values: number[]) => (values.length ? sum(values) / values.length : null);
export const present = <T>(values: (T | null)[]) => values.filter((value): value is T => value !== null);
export const hm = (seconds: number | null) => (seconds === null ? null : `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`);
