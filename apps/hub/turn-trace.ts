/**
 * Where a turn's time goes before she's heard: hub context built and the model
 * asked, its first text, the first whole sentence, the voice server asked for
 * the first clip (40 characters or the reply's end), its first audio. Each phase is marked once, in
 * milliseconds from the turn's start, and kept on the reply's usage line
 * (`meta.phases`) so latency can be read back per turn.
 */
export type TurnPhase = "context" | "firstText" | "firstSentence" | "voiceAsked" | "firstAudio";

export function createTurnTrace(startedAt: number = performance.now(), now: () => number = () => performance.now()) {
  const marks: Partial<Record<TurnPhase, number>> = {};
  return {
    /** The first time only: a retry or a later clip doesn't move it. */
    mark(phase: TurnPhase) {
      if (marks[phase] === undefined) marks[phase] = Math.round(now() - startedAt);
    },
    phases(): Partial<Record<TurnPhase, number>> {
      return { ...marks };
    },
    /** One short log line: "context=3 request=4 firstText=1012 …". */
    line(): string {
      return (Object.entries(marks) as [TurnPhase, number][]).map(([phase, ms]) => `${phase}=${ms}`).join(" ");
    },
  };
}

export type TurnTrace = ReturnType<typeof createTurnTrace>;
