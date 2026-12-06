---
title: Weather
id: weather
status: available
category: Day
token: none
since: 2026-12-06
actions:
  - forecast
  - air
  - compare
  - places
---

# Weather

Any weather question, where you are or anywhere: right now, hour by hour for two days, day by day for sixteen, rain and snow, wind, UV, sunrise and sunset, fog, pressure, air quality and pollen, and two places or two days side by side. Forecasts by [Open-Meteo](https://open-meteo.com/).

Reference: [Open-Meteo forecast API](https://open-meteo.com/en/docs), [geocoding API](https://open-meteo.com/en/docs/geocoding-api), [air quality API](https://open-meteo.com/en/docs/air-quality-api), [terms](https://open-meteo.com/en/terms), [Apple CoreLocation](https://developer.apple.com/documentation/corelocation).

## What you can ask

Anything about the weather. She picks the place, the time and the details from what you say; these are examples, not a list.

| You say | She says something like |
| --- | --- |
| "What's it like out?" | "12° and mostly clear, light wind, not raining." |
| "Will it rain this weekend?" | "Saturday, yes: 80% from about three, around 8 mm. Sunday's dry." |
| "Do I need an umbrella?" | "No, it should stay dry for the next twelve hours." |
| "How cold tonight?" | "Down to 10°, coldest around three in the morning." |
| "Is it too windy to cycle tomorrow?" | "It's a windy one: 30 km/h with gusts to 55. I'd skip the bike." |
| "Best day this week for laundry?" | "Tomorrow: dry, sunny and breezy." |
| "Humidity in Pune tomorrow afternoon?" | "Around 40%, dry and clear." |
| "Sunset on Saturday?" | "17:58." |
| "How much rain next week?" | "About 14 mm, nearly all of it on Tuesday." |
| "Will it rain at 6pm?" | "Only a 5% chance. You're fine." |
| "Best time for a run today?" | "Between two and four: 20°, dry, light wind." |
| "How's the air?" | "Not great: US AQI 129, unhealthy for sensitive groups." |
| "Pune or Mumbai tomorrow, which is warmer?" | "About the same at the top, 22°; both dry." |
| "Saturday or Sunday for a picnic?" | "Sunday: Saturday's warmer but it rains from three." |

## What it reads

Every answer starts with `say`, one sentence she can speak in one breath, and the place it's for (`place`). Where there's more, a worked `summary` comes next, then short rows. Answers stay under about 3,700 characters as the gateway sends them: past 12 hours the rows are every 2 or 3 hours (`rowsEvery`), and a long list of days is thinned (`rowsNote`), but the summary always covers every hour or day.

**Where** (every action takes `place`):

- Nothing: where your Mac is (see [Use My Location](#what-you-need)), else your first saved place, with a `placeNote` saying why.
- A saved place's name ("Home") or its town.
- `"here"`: where your Mac is.
- Any other town, postcode or "18.52, 73.86": looked up with Open-Meteo's geocoding and not saved. "Town, Country" picks the right one of several ("Kochi, India", not Kochi in Japan).

**When** (`when`, in plain words, on the place's own clock): `now`, `today` (the rest of it), `tonight` (18:00 to 06:00), `tomorrow`, a weekday, a part of a day (`tomorrow afternoon`, `saturday evening`), a time (`6pm`, `saturday 07:00`; a time already past today means tomorrow), `this weekend`, `this week`, `next week`, `next 6 hours`, `next 10 days`, `next 2 weeks`, a date (`2026-12-12`, `12 dec`) or two (`2026-12-12 to 2026-12-14`). Instead of `when`, `hours` (1–48 from now) or `days` (1–16 from tomorrow). Something it can't read is refused with this list, so she can try again.

### `forecast`

Inputs: `place`, `when`, `hours`, `days`, and `fields`: any of `temperature`, `feels_like`, `rain`, `snow`, `cloud`, `humidity`, `wind`, `uv`, `visibility`, `pressure`, `sun`, `daylight` (names she reaches for, like `precipitation` or `gusts`, are taken too). Rows show the fields asked for and the conditions in words; left out, hours show temperature, rain and wind, and days add sunrise and sunset.

- **No `when`** (and no `hours` or `days`): the rest of today as below, plus `summary.outlook` for the next 7 days (`say`, `rainDays` with each chance, `dryDays`, `highsC`, `lowsC`) and `forMore`, which says what to pass for a closer look. So "any rain this week?" is answered even when she leaves `when` out (6 Dec 2026: she called `forecast {}` for that and said she couldn't see past today).
- **Now** (`when: "now"`): `temperatureC`, `feelsLikeC`, `conditions`, `humidityPercent`, `wind` (`kmh`, `gustsKmh`, `from`, `words`), `rainNow` (`raining`, `mm`), `nextHours` (umbrella for the next 3 hours) and `today` (low, high, sunrise, sunset, UV).
- **One hour** ("at 6pm"): `hour` (a line with temperature, feels like, rain chance and mm, wind, conditions), the hours either side (`around`) and that day's `sun`.
- **Hours** (up to 48): `summary` with `temperature` (`lowC`, `highC`, `warmest`, `coldest`), `rain` (`umbrella`: yes, maybe or no; `firstLikely` or `firstPossible`; `chanceMax`, `totalMm`), `snowCm` when there is any, `wind` (`maxKmh`, `gustsKmh`, `words`, `cycling`, `windiest`), `uvMax` (when asked, or when it's 6 or more), `humidity`, `cloudAveragePercent`, `visibilityLowestKm` and `pressure` (`trend`: rising, falling, steady) when asked, `bestTimeOutside` (the best two daylight hours for a walk or run: dry, near 18° feels-like, light wind), and `sun` per day. Then `hours`, one line each.
- **Days** (up to 16, today and the next 15; "next N days" counts from tomorrow, so at most 15): `summary` with `temperature` (`warmestDay`, `coldestNight`), `rain` (`totalMm`, `wetDays`, `wettest` up to 3, `dryDays`; `say` is "dry all through" only when every day is dry, else "mostly dry, a chance of showers on …" or the rainy days), `snowCm`, `windiest`, `bestDayOutside`, `bestDayForLaundry` (dry, sunny, a breeze, not humid; or "none" when every day may rain) and `uvMax`. Then `days`, one line each.

Words used: wind is calm (under 6 km/h), light, breezy (20+), windy (30+), very windy (50+), gale-force (75+). Cycling is fine under 15 km/h with gusts under 30, OK under 25/40, hard going under 35/55, else too windy. UV follows the WHO: low, moderate (3+), high (6+), very high (8+), extreme (11+). Umbrella is yes when an hour is 50% or more or brings 0.5 mm, maybe at 25% or 0.1 mm.

### `air`

Inputs: `place`, `when` (`now` by default; up to 5 days ahead). Returns `now` with `usAqi` and `europeanAqi` (each a value and its band in words), `pm2_5`, `pm10`, `ozone`, `nitrogenDioxide` and `dust` in µg/m³; for a window, the `worst` hour from now on (US AQI; hours already past are left out); and `pollen` per kind (alder, birch, grass, mugwort, olive, ragweed: the peak in grains/m³ and a rough level) where Open-Meteo has it, which is Europe only. Elsewhere `pollen` says it isn't forecast there.

### `compare`

Inputs: `places` (two) with an optional `when`, or `whens` (two) with an optional `place`. Returns `say` ("Sat 12 Dec 8° to 20°, 80% rain; Sun 13 Dec 2° to 14°, dry. So Sat 12 Dec is 6° warmer at the top…"), each side's numbers (`highC`, `lowC`, `rainChancePercent`, `rainMm`, `windKmh`) with its own `say`, and the `differences`.

### `places`

No inputs. Your saved places (`label`, `town`), whether your Mac's location can be used, and which place is the default.

## What you need

No account and no key.

- **Use My Location** (Mac app): lets her use where your Mac is. macOS asks once, when you press the button on Weather's page; nothing else ever shows that prompt. It uses Location Services on the Mac (Wi-Fi based), never an IP lookup or another outside service.
- **Places**: a name and a town for each place you care about ("Home", "Pune, India"), up to 10. The first one is used whenever your Mac's location isn't available (not allowed, the Mac app isn't running, or you're in a browser).

You need at least one of the two, or she can only answer for towns you name.

## Setting it up

1. Open **Settings › Connections › Connectors › Weather** and turn it on.
2. Press **Use My Location**, and allow it in the macOS prompt. The card then says **Allowed**.
3. Under **Places**, type a name (optional) and a town, and press **Add**. Add as many as you like, up to 10. **Remove** takes one off.
4. Press **Check**. It shows the weather where she'll look first, and where each saved place was found, for example "12° in Pune now. Saved: Home: Pune, Maharashtra, India; Mumbai, Maharashtra, India." If a town was found in the wrong country, add the country ("Kochi, India").

In a browser, the places are one field: `Home = Pune, India; Office = Mumbai`, separated by semicolons. Location comes only from the Mac app.

## Under the hood

- **Endpoints:** `GET https://api.open-meteo.com/v1/forecast` (current, 15 hourly and 17 daily variables, `forecast_days=16`, `timezone=auto`), `GET https://geocoding-api.open-meteo.com/v1/search` (`count=10`, `language=en`; it prefers the country of your first saved place, or with none the match nearest the Mac, else the first; for "Town, Country" with no exact match, `count=20` and the first whose country or region fits). A bare "Kochi" for an owner in India is Kochi, Kerala. Places abroad are said with their country ("in Paris, France")., `GET https://air-quality-api.open-meteo.com/v1/air-quality` (`forecast_days=5`).
- **Location:** the hub asks the Mac app over its own event stream (`mac_request`, family `location`, op `current`); the app answers from CoreLocation (a fix up to 10 minutes old and within 5 km is reused, else one new fix waited on up to 2 seconds, then the last fix macOS has, with its age) with latitude and longitude rounded to 2 decimals. Without access it answers `needs_access` and never prompts. The hub gives it 2.8 seconds; questions asked together (a `compare` of two days) share one ask. The answer never puts the position in the place name: she says "where you are", or the name of a saved place within 10 km.
- **Pacing and caching:** one forecast per place for 5 minutes, answering every question about it; air quality for 10 minutes; each town looked up once while the hub runs; the Mac's location for 10 minutes; a "no" or no Mac app for 1 minute; no answer in time for 10 minutes, forgotten when the Mac app reconnects, when its location access changes (it runs Check), or at Check. A busy day is a few dozen requests, far under Open-Meteo's free limits (under 10,000 a day, 5,000 an hour, 600 a minute).
- **Timeout:** 10 seconds per call, set by the gateway (the Mac's location gets 2.8 of them).
- **Size:** about 4,000 characters per result, measured pretty-printed as the gateway sends it; the connector keeps itself under 3,700 that way, notes included, leaving out rows (and saying so) before it would be cut.
- **Shaping:** hours and days are pulled out of Open-Meteo's arrays, summarised (warmest, coldest, umbrella, wettest, windiest, best times) and turned into short lines; names from the geocoder are cut to one line.

## Privacy and safety

- **What leaves the Mac:** the coordinates of the place asked about, rounded to about a kilometre, and town names you save or ask about, sent to Open-Meteo. The chat model gets the forecast and a place name ("where you are", a saved place, or a town), never your position. Open-Meteo says its server logs (which may hold coordinates and your IP address) are deleted after 90 days.
- **Where the token lives:** there's none.
- **What's logged:** the call's line in the hub's log (action, inputs such as the town and `when`). Not the coordinates of your location, and not the forecast.
- **What it can never do:** change anything, or ask for your location by itself.
- **Terms:** Open-Meteo's free API is for non-commercial use, and its data is [CC BY 4.0](https://open-meteo.com/en/licence): "Weather data by Open-Meteo.com". That's why the connector's description names it.

## Limits and known issues

- Forecasts reach 16 days (today and 15 more); air quality 5 days. Past that she says so.
- No official weather warnings: Open-Meteo doesn't publish them, and no other service is used. Thunderstorms, gales and heavy rain show up in the forecast itself.
- Pollen is Europe only.
- A town's name can match several places. One in your home country (your first saved place's) is used first, else the nearest to the Mac, else the first match; add the country or region to pick another. Check shows which one was found.
- The places list is one field of up to 500 characters on the hub, so about 10 places.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on in Settings › Connections. |
| "…no places are saved" | Your Mac's location isn't available and there's no saved place. | Press Use My Location, or add a place. |
| `placeNote`: "Location isn't allowed for Nefarith on this Mac, so this is for Home." | Location wasn't allowed, so she used your first place. | Press Use My Location, or allow Nefarith in System Settings › Privacy & Security › Location Services. |
| `placeNote`: "The Mac didn't say where it is in time, so this is for Home." | The Mac app didn't answer within 2.8 seconds. She uses your first place for 10 minutes. | Press Check, or reopen the Mac app. |
| "Open-Meteo doesn't know a place called …" | The town wasn't found. | Add the country ("Kochi, India"), use a postcode, or coordinates. |
| Check shows the wrong country | The first match was another town of the same name. | Add the country or region to the place. |
| "Open-Meteo says too many requests for now" | Open-Meteo's free limit was hit, perhaps by something else on your network. | Wait a while. |

## Changes

- **6 Dec 2026:** First version: `forecast`, `air`, `compare`, `places`; current location from the Mac, saved places. Same day, after review: bare clock times read within the part of the day said ("tonight at 2" is 02:00 next morning; "tonight" before 05:00 is the night under way); home-country geocoding; no coordinates in the place name; a 2.8 s location timeout remembered 10 minutes; size measured as the gateway sends it.
