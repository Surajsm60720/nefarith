export type PacedSentence = { emotion?: string; text?: string };

/** Which sentence emotion the mark should show at this point in the clip. */
export function emotionAt(
  sentences: PacedSentence[] | null | undefined,
  elapsedSec: number,
  durationSec: number,
): string {
  if (!Array.isArray(sentences) || sentences.length === 0) return "default";
  const first = sentences[0]?.emotion || "default";
  if (!durationSec || durationSec <= 0) return first;
  const total = sentences.reduce((sum, sentence) => sum + (sentence?.text?.length || 0), 0);
  if (!total) return sentences[sentences.length - 1]?.emotion || first;
  const target = Math.min(1, Math.max(0, elapsedSec / durationSec)) * total;
  let cursor = 0;
  for (const sentence of sentences) {
    cursor += sentence?.text?.length || 0;
    if (target < cursor || cursor === total) return sentence?.emotion || "default";
  }
  return sentences[sentences.length - 1]?.emotion || "default";
}
