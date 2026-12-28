import { MIN_RUN_GUARD_BUDGET_TOKENS } from "@workspace/agent-client";

export const MIN_RUN_GUARD_BUDGET_K = MIN_RUN_GUARD_BUDGET_TOKENS / 1000;

export type ParsedBudgetK =
  | { readonly ok: true; readonly value: number | null }
  | { readonly ok: false };

export function formatBudgetK(tokens: number | null | undefined): string {
  return tokens === null || tokens === undefined
    ? ""
    : String(Math.round(tokens / 1000));
}

export function parseBudgetK(raw: string): ParsedBudgetK {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: true, value: null };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < MIN_RUN_GUARD_BUDGET_K) {
    return { ok: false };
  }
  return { ok: true, value: Math.round(value) * 1000 };
}
