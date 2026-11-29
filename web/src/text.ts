/** True when text is mostly Japanese, so it should be set in the Japanese face. */
export function isMostlyJapanese(text: string): boolean {
  const jp = (text.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return jp > 0 && jp >= latin / 3;
}
