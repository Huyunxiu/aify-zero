/**
 * A context window counts tokens, and a token count uses decimal units: 1k is
 * 1_000 tokens and 1M is 1_000_000 tokens. It is not a byte count, so 1024 has
 * no place here.
 */
const TOKENS_PER_KILOTOKEN = 1000;

/** Reads a saved token count as the k value that the editor holds. */
export function toKilotokens(tokens: number): number {
  return Number((tokens / TOKENS_PER_KILOTOKEN).toFixed(2));
}

/** Turns the k value of the editor back into a token count. */
export function fromKilotokens(kilotokens: number): number {
  return Math.round(kilotokens * TOKENS_PER_KILOTOKEN);
}

/** 128k and 1M read better than a bare number. */
export function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${Number((tokens / 1_000_000).toFixed(1))}M`;
  }
  return `${Math.round(tokens / TOKENS_PER_KILOTOKEN)}k`;
}
