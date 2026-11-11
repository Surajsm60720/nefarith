const EMOTION_RE = /\[emotion:(default|quiet|bright|concerned)\]/i;

export type ParsedReply = {
  emotion: "default" | "quiet" | "bright" | "concerned";
  text: string;
};

/** Strip the optional emotion tag for display and speech. Unknown tags fall back to default. */
export function parseReply(raw: string): ParsedReply {
  const match = raw.match(EMOTION_RE);
  const emotion = (match?.[1]?.toLowerCase() ?? "default") as ParsedReply["emotion"];
  const text = raw.replace(EMOTION_RE, "").replace(/^\s+/, "").trimEnd();
  return { emotion, text };
}
