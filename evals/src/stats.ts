import type { EvalIntentResult, FailureGroupSummary } from "./schemas.js";

/**
 * Approximate public per-1M-token USD pricing (update if provider pricing changes).
 */
const MODEL_PRICING_USD_PER_1M: Record<string, { readonly input: number; readonly output: number }> = {
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.5-pro": { input: 1.25, output: 10.0 },
  "gemini-2.0-flash": { input: 0.1, output: 0.4 },
  "gemini-1.5-flash": { input: 0.075, output: 0.3 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "llama-3.3-70b-versatile": { input: 0.59, output: 0.79 },
};

const DEFAULT_PRICING = { input: 0.3, output: 2.5 };

export function estimateCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const normalized = model.toLowerCase().trim();
  const key = Object.keys(MODEL_PRICING_USD_PER_1M).find((k) => normalized.includes(k));
  const rate = (key ? MODEL_PRICING_USD_PER_1M[key] : undefined) ?? DEFAULT_PRICING;
  const cost =
    (Math.max(0, inputTokens) / 1_000_000) * rate.input +
    (Math.max(0, outputTokens) / 1_000_000) * rate.output;
  return Number(cost.toFixed(6));
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const clamped = Math.max(0, Math.min(100, p));
  const rank = Math.ceil((clamped / 100) * sorted.length) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return sorted[idx] ?? 0;
}

export function groupFailuresByCause(results: readonly EvalIntentResult[]): FailureGroupSummary[] {
  const map = new Map<string, { intentIds: number[]; sampleDetail: string }>();

  for (const r of results) {
    if (r.passed) continue;
    const failedChecks = r.checks.filter((c) => !c.passed);
    if (failedChecks.length === 0 && r.error) {
      const entry = map.get(r.error.code) ?? { intentIds: [], sampleDetail: r.error.message };
      if (!entry.intentIds.includes(r.intentId)) entry.intentIds.push(r.intentId);
      map.set(r.error.code, entry);
      continue;
    }
    for (const check of failedChecks) {
      const entry = map.get(check.cause) ?? { intentIds: [], sampleDetail: check.detail };
      if (!entry.intentIds.includes(r.intentId)) entry.intentIds.push(r.intentId);
      map.set(check.cause, entry);
    }
  }

  return [...map.entries()]
    .map(([cause, data]) => ({
      cause,
      count: data.intentIds.length,
      intentIds: data.intentIds,
      sampleDetail: data.sampleDetail,
    }))
    .sort((a, b) => b.count - a.count || a.cause.localeCompare(b.cause));
}
