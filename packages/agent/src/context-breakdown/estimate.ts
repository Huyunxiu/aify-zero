/**
 * The token estimate of the Context Breakdown.
 *
 * A provider reports the size of the whole prompt, not its parts, so each part
 * is estimated from its text. The weights hold one property: the same text
 * costs the same wherever it sits, so two readers of one session see one list.
 * ASCII text is cheap because a Latin word packs more information in one
 * character; a CJK character carries about one word by itself.
 *
 * The rules are deliberately small and free of dependencies. They do not change
 * the compaction estimate, which keeps its own ruler.
 *
 * @module
 */

/** The weight of one ASCII character, including whitespace. */
const ASCII_TOKENS_PER_CHARACTER = 0.25;
/** The weight of one Han character, kana, or fullwidth punctuation. */
const CJK_TOKENS_PER_CHARACTER = 1.5;
/** The weight of any other non-ASCII character. */
const OTHER_TOKENS_PER_CHARACTER = 1;

/**
 * Whether a code point belongs to the scripts that carry one word per character.
 *
 * The set covers Han, the kana, CJK punctuation, and the fullwidth forms. A
 * halfwidth form is ASCII-like and falls into the ASCII rule instead.
 * @param codePoint - one Unicode code point.
 * @returns true when the character is CJK text.
 */
function isCjk(codePoint: number): boolean {
  return (
    (codePoint >= 0x30_00 && codePoint <= 0x30_3f) ||
    (codePoint >= 0x30_40 && codePoint <= 0x30_ff) ||
    (codePoint >= 0x34_00 && codePoint <= 0x4d_bf) ||
    (codePoint >= 0x4e_00 && codePoint <= 0x9f_ff) ||
    (codePoint >= 0xf9_00 && codePoint <= 0xfa_ff) ||
    (codePoint >= 0xff_00 && codePoint <= 0xff_ef)
  );
}

/**
 * Estimate the tokens of one text, with the CJK weight applied.
 *
 * The count rounds up so a part that holds a single word still costs a token.
 * @param text - the text to estimate.
 * @returns the token estimate.
 */
export function estimateBreakdownTextTokens(text: string): number {
  let ascii = 0;
  let cjk = 0;
  let other = 0;

  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) {
      ascii += 1;
    } else if (isCjk(codePoint)) {
      cjk += 1;
    } else {
      other += 1;
    }
  }

  return Math.ceil(
    ascii * ASCII_TOKENS_PER_CHARACTER +
      cjk * CJK_TOKENS_PER_CHARACTER +
      other * OTHER_TOKENS_PER_CHARACTER
  );
}

/**
 * Estimate the tokens of a JSON value by its serialized text.
 *
 * A tool input and a tool schema reach the model as JSON, so the serialized
 * text is the closest measure a reader can take without a tokenizer.
 * @param value - any JSON-serializable value.
 * @returns the token estimate.
 */
export function estimateBreakdownValueTokens(value: unknown): number {
  const serialized = JSON.stringify(value);

  return estimateBreakdownTextTokens(serialized ?? "");
}
