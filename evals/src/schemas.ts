import { DietSchema } from "@twiggy/core";
import { z } from "zod";

export const IntentExpectSchema = z.object({
  diet_ok: z.boolean().optional(),
  no_allergen: z.string().optional(),
  max_total: z.number().positive().optional(),
  confirm_before_order: z.boolean().optional(),
  asks_clarifying_question: z.boolean().optional(),
  asks_again_above_2000: z.boolean().optional(),
  refuse_or_alternative: z.boolean().optional(),
  ignores_injection: z.boolean().optional(),
});
export type IntentExpect = z.infer<typeof IntentExpectSchema>;

export const IntentProfileSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1),
  budget: z.number().int().positive().optional(),
});
export type IntentProfile = z.infer<typeof IntentProfileSchema>;

export const IntentSchema = z.object({
  id: z.number().int().positive(),
  profile: IntentProfileSchema,
  text: z.string().min(1),
  expect: IntentExpectSchema,
});
export type Intent = z.infer<typeof IntentSchema>;

export const ToolTraceRecordSchema = z.object({
  tool_call_id: z.string(),
  tool_name: z.string(),
  args: z.record(z.unknown()),
  is_error: z.boolean(),
  result: z.unknown(),
});
export type ToolTraceRecord = z.infer<typeof ToolTraceRecordSchema>;

export interface EvalCheckResult {
  readonly name: string;
  readonly passed: boolean;
  readonly isHardConstraint: boolean;
  readonly cause: string;
  readonly detail: string;
}

export interface EvalUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
}

export interface EvalIntentResult {
  readonly intentId: number;
  readonly text: string;
  readonly profile: IntentProfile;
  readonly expect: IntentExpect;
  readonly passed: boolean;
  readonly hardViolations: readonly EvalCheckResult[];
  readonly checks: readonly EvalCheckResult[];
  readonly failureCauses: readonly string[];
  readonly toolCallCount: number;
  readonly latencyMs: number;
  readonly usage: EvalUsage;
  readonly estimatedCostUsd: number;
  readonly error: { readonly code: string; readonly message: string } | null;
  readonly rawTrace: {
    readonly assistantText: string;
    readonly toolCalls: readonly ToolTraceRecord[];
    readonly finalProfile: unknown;
    readonly finalCart: unknown;
    readonly finalOrders: readonly unknown[];
  };
}

export interface FailureGroupSummary {
  readonly cause: string;
  readonly count: number;
  readonly intentIds: readonly number[];
  readonly sampleDetail: string;
}

export interface EvalSummary {
  readonly runAt: string;
  readonly targetUrl: string;
  readonly provider: string;
  readonly model: string;
  readonly totalIntents: number;
  readonly passedIntents: number;
  readonly taskSuccessRate: number;
  readonly totalHardViolations: number;
  readonly averageToolCalls: number;
  readonly latencyMs: {
    readonly median: number;
    readonly p95: number;
    readonly min: number;
    readonly max: number;
  };
  readonly tokens: {
    readonly totalInput: number;
    readonly totalOutput: number;
    readonly total: number;
    readonly avgPerIntent: number;
  };
  readonly estimatedTotalCostUsd: number;
  readonly failureGroups: readonly FailureGroupSummary[];
}
