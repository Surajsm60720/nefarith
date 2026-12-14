/**
 * Shared date formatters. Each `new Intl.DateTimeFormat` holds about 25 KB of ICU memory outside the
 * JavaScript heap, which the garbage collector doesn't see; made fresh per message and per turn they
 * piled up to hundreds of MB. Made once per locale and options here instead.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();
/** Locales × options × time zones in use stay few; past this, start over rather than grow. */
const MAX_FORMATTERS = 200;

export function dateFormat(locale?: string, options: Intl.DateTimeFormatOptions = {}): Intl.DateTimeFormat {
  const key = `${locale ?? ""}|${JSON.stringify(options)}`;
  let format = formatters.get(key);
  if (!format) {
    // Throws on a bad time zone, as the constructor does; nothing is kept then.
    format = new Intl.DateTimeFormat(locale, options);
    if (formatters.size >= MAX_FORMATTERS) formatters.clear();
    formatters.set(key, format);
  }
  return format;
}

/** This machine's time zone (fixed for the life of the process). */
export function localTimeZone(): string {
  return dateFormat().resolvedOptions().timeZone || "UTC";
}
