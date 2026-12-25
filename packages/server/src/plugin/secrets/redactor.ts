/** Minimum secret length subject to automatic log and subprocess output redaction (ADR 0089). */
export const MIN_REDACT_SECRET_LENGTH = 8;

const REDACTED_MARKER = "[REDACTED]";

export interface SecretRedactorOptions {
  readonly minLength?: number;
}

function collectNeedles(
  secretValues: readonly string[],
  minLength: number
): string[] {
  const needles = new Set<string>();
  for (const secret of secretValues) {
    if (secret.length < minLength) {
      continue;
    }
    needles.add(secret);
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      needles.add(encoded);
      const lowerPercent = encoded.replaceAll(/%[0-9A-F]{2}/g, (match) =>
        match.toLowerCase()
      );
      if (lowerPercent !== encoded) {
        needles.add(lowerPercent);
      }
      const plusSpace = encoded.replaceAll("%20", "+");
      if (plusSpace !== encoded) {
        needles.add(plusSpace);
      }
    }
  }
  return [...needles].toSorted((a, b) => b.length - a.length);
}

/** Redact active Managed Secrets (default length >= 8) and their URL-encoded forms from text. */
export function redactSecrets(
  text: string,
  secretValues: readonly string[],
  options?: SecretRedactorOptions
): string {
  return createSecretRedactor(secretValues, options).redact(text);
}

export interface SecretRedactor {
  redact(text: string): string;
}

/** Create a reusable redactor bound to one set of active secret values. */
export function createSecretRedactor(
  secretValues: readonly string[],
  options?: SecretRedactorOptions
): SecretRedactor {
  const needles = collectNeedles(
    secretValues,
    options?.minLength ?? MIN_REDACT_SECRET_LENGTH
  );
  return {
    redact(text: string): string {
      if (text === "" || needles.length === 0) {
        return text;
      }
      let output = text;
      for (const needle of needles) {
        if (output.includes(needle)) {
          output = output.replaceAll(needle, REDACTED_MARKER);
        }
      }
      return output;
    },
  };
}
