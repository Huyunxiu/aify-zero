import type { TraceScopeSummary } from "@workspace/agent-client";

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

/** Format a millisecond duration compactly (`42ms`, `1.4s`, `2m 5s`). */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return "0ms";
  }

  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }

  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }

  const totalSeconds = ms / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  const secondsLabel = Number.isInteger(seconds)
    ? `${seconds}`
    : seconds.toFixed(1);

  return `${minutes}m ${secondsLabel}s`;
}

/** Format one tick on the relative Waterfall axis. */
export function formatAxisTime(ms: number): string {
  if (ms <= 0) {
    return "0";
  }

  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }

  if (ms < 60_000) {
    const seconds = ms / 1000;
    return Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(1)}s`;
  }

  return formatDuration(ms);
}

/** Round tick offsets that cover an axis with at most `maxTicks` ticks. */
export function buildAxisTicks(
  durationMs: number,
  maxTicks: number
): readonly number[] {
  if (!(durationMs > 0) || maxTicks < 1) {
    return [0];
  }

  const rough = durationMs / (maxTicks + 1);
  const power = 10 ** Math.floor(Math.log10(rough));
  let step = 10 * power;
  for (const factor of [1, 2, 5, 10]) {
    if (factor * power >= rough) {
      step = factor * power;
      break;
    }
  }

  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  const ticks: number[] = [];
  for (
    let tick = 0;
    ticks.length < maxTicks && tick <= durationMs + step * 1e-9;
    tick += step
  ) {
    ticks.push(Number(tick.toFixed(digits)));
  }

  return ticks;
}

/** Format an epoch timestamp as local wall clock `HH:MM:SS.mmm`. */
export function formatClock(epochMs: number): string {
  const date = new Date(epochMs);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** Format token counts compactly (`842`, `12.4k`, `1.2M`). */
export function formatTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)}k`;
  }

  return `${Math.round(value)}`;
}

/** Format an exact integer token count in the active locale. */
export function formatExactTokens(value: number, locale = "en-US"): string {
  return value.toLocaleString(locale);
}

/** Format byte sizes (`512 B`, `12.4 KB`, `1.2 MB`). */
export function formatBytes(value: number): string {
  if (value < 1024) {
    return `${value} B`;
  }
  if (value < 1024 * 1024) {
    const kilobytes = value / 1024;
    return `${kilobytes.toFixed(kilobytes % 1 === 0 ? 0 : 1)} KB`;
  }
  const megabytes = value / (1024 * 1024);
  return `${megabytes.toFixed(1)} MB`;
}

/** Format a 0..1 ratio as a rounded integer percentage. */
export function formatPercent(rate: number): string {
  return `${Math.round(Math.min(1, Math.max(0, rate)) * 100)}%`;
}

/** Format TTFT latency (`320ms` or `1.42s`). */
export function formatTtft(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)}s`;
  }

  return `${Math.round(ms)}ms`;
}

export type TokenBreakdownKey =
  | "input"
  | "output"
  | "cacheRead"
  | "cacheWrite"
  | "reasoning";

/** Build ordered non-negative token rows for display. */
export function formatTokenEntries(
  tokens: TraceScopeSummary["tokens"]
): readonly { readonly key: TokenBreakdownKey; readonly value: string }[] {
  return [
    { key: "input", value: formatTokens(tokens.input) },
    { key: "output", value: formatTokens(tokens.output) },
    { key: "cacheRead", value: formatTokens(tokens.cacheRead) },
    { key: "cacheWrite", value: formatTokens(tokens.cacheWrite) },
    { key: "reasoning", value: formatTokens(tokens.reasoning) },
  ];
}
