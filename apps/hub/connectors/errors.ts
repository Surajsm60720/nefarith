/**
 * A change that was sent and never answered (the Mac didn't reply in time): it may or may not have
 * gone through. Adapters throw it instead of a plain Error, so the gateway marks the outcome `maybe`
 * from the type, not from the words, and she's told to check before trying again.
 */
export class MaybeChanged extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MaybeChanged";
  }
}
