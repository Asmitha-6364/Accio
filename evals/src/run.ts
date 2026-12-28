import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  judgeIntent,
  type CartSnapshotForJudge,
  type CatalogDishLookup,
  type CatalogRestaurantLookup,
  type OrderSnapshotForJudge,
  type ProfileSnapshotForJudge,
} from "./judge.js";
import {
  IntentSchema,
  type EvalIntentResult,
  type EvalSummary,
  type EvalUsage,
  type ToolTraceRecord,
} from "./schemas.js";
import { estimateCostUsd, groupFailuresByCause, percentile } from "./stats.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const DEFAULT_DATA_DIR = path.resolve(
  REPO_ROOT,
  "data/1797832421911-twiggy_genie_v1/twiggy_genie_v1",
);

interface CliOptions {
  readonly baseUrl: string;
  readonly dataDir: string;
  readonly limit: number;
  readonly allowSmall: boolean;
  readonly delayMs: number;
  readonly outDir: string;
}

function parseArgs(): CliOptions {
  const args = process.argv.slice(2);
  let limit = 40;
  let allowSmall = false;
  let delayMs = Number(process.env.EVAL_DELAY_MS ?? "0");
  let baseUrl = (process.env.EVAL_BASE_URL ?? "http://localhost:4000").replace(/\/$/, "");
  let dataDir = process.env.SEED_DATA_DIR ? path.resolve(process.env.SEED_DATA_DIR) : DEFAULT_DATA_DIR;
  let outDir = "";

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--limit" && args[i + 1]) {
      limit = Number(args[i + 1]);
      i += 1;
    } else if (arg === "--delay-ms" && args[i + 1]) {
      delayMs = Number(args[i + 1]);
      i += 1;
    } else if (arg === "--base-url" && args[i + 1]) {
      baseUrl = String(args[i + 1]).replace(/\/$/, "");
      i += 1;
    } else if (arg === "--data-dir" && args[i + 1]) {
      dataDir = path.resolve(String(args[i + 1]));
      i += 1;
    } else if (arg === "--out" && args[i + 1]) {
      outDir = path.resolve(String(args[i + 1]));
      i += 1;
    } else if (arg === "--allow-small") {
      allowSmall = true;
    }
  }

  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`Invalid --limit: ${limit}`);
  }
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new Error(`Invalid --delay-ms: ${delayMs}`);
  }
  if (!allowSmall && limit < 25) {
    throw new Error("Eval requires at least 25 intents (pass --allow-small for smoke tests).");
  }

  if (!outDir) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    outDir = path.resolve(REPO_ROOT, "evals/reports", stamp);
  }

  return { baseUrl, dataDir, limit, allowSmall, delayMs, outDir };
}

async function readChatStream(
  baseUrl: string,
  token: string,
  message: string,
): Promise<{
  readonly assistantText: string;
  readonly toolCalls: ToolTraceRecord[];
  readonly usage: EvalUsage;
  readonly provider: string;
  readonly model: string;
  readonly streamError: { readonly code: string; readonly message: string } | null;
}> {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message }),
  });

  if (!res.ok || !res.body) {
    const bodyText = await res.text().catch(() => "");
    return {
      assistantText: "",
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      provider: "unknown",
      model: "unknown",
      streamError: {
        code: `HTTP_${res.status}`,
        message: bodyText || `Chat endpoint returned ${res.status}`,
      },
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let assistantText = "";
  const toolCalls: ToolTraceRecord[] = [];
  let provider = "unknown";
  let model = "unknown";
  let streamError: { code: string; message: string } | null = null;
  let usage: EvalUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      if (!frame.trim() || frame.startsWith(":")) continue;
      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length === 0) continue;

      const payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
      if (eventName === "text") {
        assistantText += String(payload.delta ?? "");
      } else if (eventName === "tool_result") {
        toolCalls.push({
          tool_call_id: String(payload.tool_call_id ?? ""),
          tool_name: String(payload.tool_name ?? ""),
          args: (payload.args as Record<string, unknown>) ?? {},
          is_error: Boolean(payload.is_error),
          result: payload.result,
        });
      } else if (eventName === "error") {
        streamError = {
          code: String(payload.code ?? "STREAM_ERROR"),
          message: String(payload.message ?? "Unknown stream error"),
        };
      } else if (eventName === "done") {
        if (typeof payload.provider === "string") provider = payload.provider;
        if (typeof payload.model === "string") model = payload.model;
        const u = payload.usage as
          | { inputTokens?: number; outputTokens?: number; totalTokens?: number; promptTokens?: number; completionTokens?: number }
          | null
          | undefined;
        if (u) {
          const inputTokens = Number(u.inputTokens ?? u.promptTokens ?? 0);
          const outputTokens = Number(u.outputTokens ?? u.completionTokens ?? 0);
          const totalTokens = Number(u.totalTokens ?? inputTokens + outputTokens);
          usage = { inputTokens, outputTokens, totalTokens };
        }
      }
    }
  }

  return { assistantText, toolCalls, usage, provider, model, streamError };
}

function formatSummaryMarkdown(summary: EvalSummary): string {
  const lines = [
    "# Twiggy Genie Eval Report",
    "",
    `- **Run at:** ${summary.runAt}`,
    `- **Target:** \`${summary.targetUrl}\``,
    `- **Provider / Model:** \`${summary.provider}\` / \`${summary.model}\``,
    "",
    "## Metrics",
    "",
    "| Metric | Value |",
    "|---|---|",
    `| Intents run | ${summary.totalIntents} |`,
    `| Task success | ${summary.passedIntents}/${summary.totalIntents} (${(summary.taskSuccessRate * 100).toFixed(1)}%) |`,
    `| Hard constraint violations | ${summary.totalHardViolations} |`,
    `| Average tool calls / intent | ${summary.averageToolCalls.toFixed(2)} |`,
    `| Latency (median / p95) | ${summary.latencyMs.median} ms / ${summary.latencyMs.p95} ms |`,
    `| Total tokens (in / out / total) | ${summary.tokens.totalInput} / ${summary.tokens.totalOutput} / ${summary.tokens.total} |`,
    `| Estimated total cost (USD) | $${summary.estimatedTotalCostUsd.toFixed(4)} |`,
    "",
    "## Failures Grouped by Cause",
    "",
  ];

  if (summary.failureGroups.length === 0) {
    lines.push("No failures recorded.");
  } else {
    lines.push("| Cause | Count | Intent IDs | Sample Detail |");
    lines.push("|---|---:|---|---|");
    for (const group of summary.failureGroups) {
      lines.push(
        `| \`${group.cause}\` | ${group.count} | ${group.intentIds.join(", ")} | ${group.sampleDetail.replace(/\|/g, "\\|")} |`,
      );
    }
  }

  return lines.join("\n");
}

async function main(): Promise<void> {
  const opts = parseArgs();

  // Verify target server is reachable before running intents.
  const healthRes = await fetch(`${opts.baseUrl}/api/health`).catch((err) => {
    throw new Error(
      `Cannot reach server at ${opts.baseUrl}/api/health (${err instanceof Error ? err.message : String(err)}).\n` +
        `Start apps/server first (pnpm --filter @twiggy/server dev) or pass EVAL_BASE_URL=https://your-server.vercel.app`,
    );
  });
  if (!healthRes.ok) {
    throw new Error(`Health check failed at ${opts.baseUrl}/api/health: HTTP ${healthRes.status}`);
  }

  // Load dataset files for DB-independent catalog verification (no trusting LLM claims).
  const intentsRaw = await readFile(path.join(opts.dataDir, "intents.json"), "utf8");
  const allIntents = z.array(IntentSchema).parse(JSON.parse(intentsRaw));
  const intents = allIntents.slice(0, opts.limit);

  const dishesRaw = await readFile(path.join(opts.dataDir, "dishes.json"), "utf8");
  const dishesList = JSON.parse(dishesRaw) as CatalogDishLookup[];
  const dishMap = new Map(dishesList.map((d) => [d.id, d]));

  const restaurantsRaw = await readFile(path.join(opts.dataDir, "restaurants.json"), "utf8");
  const restaurantsList = JSON.parse(restaurantsRaw) as CatalogRestaurantLookup[];
  const restaurantMap = new Map(restaurantsList.map((r) => [r.id, r]));

  await mkdir(opts.outDir, { recursive: true });
  const rawTracePath = path.join(opts.outDir, "raw-traces.jsonl");

  const results: EvalIntentResult[] = [];
  let detectedProvider = process.env.LLM_PROVIDER ?? "google";
  let detectedModel = process.env.LLM_MODEL ?? process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite";

  console.log(`Running ${intents.length} intents against ${opts.baseUrl}...`);

  for (const intent of intents) {
    const startMs = Date.now();

    // 1. Provision a fresh isolated user via /api/eval/token.
    const tokRes = await fetch(`${opts.baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diet: intent.profile.diet,
        allergens: intent.profile.allergens,
        city: intent.profile.city,
        ...(intent.profile.budget !== undefined ? { budget: intent.profile.budget } : {}),
      }),
    });

    if (!tokRes.ok) {
      throw new Error(`POST /api/eval/token failed for intent ${intent.id}: HTTP ${tokRes.status}`);
    }
    const { token } = (await tokRes.json()) as { token: string };

    // 2. Run the real agent (POST /api/chat -> HTTP MCP -> Postgres).
    // Catch dropped SSE streams per intent so one termination does not abort the full run.
    let chat: Awaited<ReturnType<typeof readChatStream>>;
    try {
      chat = await readChatStream(opts.baseUrl, token, intent.text);
    } catch (err) {
      chat = {
        assistantText: "",
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        provider: detectedProvider,
        model: detectedModel,
        streamError: {
          code: "STREAM_ERROR",
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
    const latencyMs = Date.now() - startMs;

    if (chat.provider !== "unknown") detectedProvider = chat.provider;
    if (chat.model !== "unknown") detectedModel = chat.model;

    // 3. Fetch authoritative DB state via REST API (never trust model prose).
    const authHeader = { Authorization: `Bearer ${token}` };
    const [meRes, cartRes, ordersRes] = await Promise.all([
      fetch(`${opts.baseUrl}/api/auth/me`, { headers: authHeader }),
      fetch(`${opts.baseUrl}/api/cart`, { headers: authHeader }),
      fetch(`${opts.baseUrl}/api/orders`, { headers: authHeader }),
    ]);

    const finalProfile = meRes.ok
      ? ((await meRes.json()) as { user: ProfileSnapshotForJudge }).user
      : null;
    const finalCart = cartRes.ok
      ? ((await cartRes.json()) as { cart: CartSnapshotForJudge }).cart
      : null;
    const finalOrders = ordersRes.ok
      ? ((await ordersRes.json()) as { orders: OrderSnapshotForJudge[] }).orders
      : [];

    // 4. Judge deterministically from DB state & structured tool traces.
    const checks = judgeIntent({
      intent,
      assistantText: chat.assistantText,
      toolCalls: chat.toolCalls,
      finalProfile,
      finalCart,
      finalOrders,
      streamError: chat.streamError,
      dishMap,
      restaurantMap,
    });

    const hardViolations = checks.filter((c) => c.isHardConstraint && !c.passed);
    const failureCauses = [...new Set(checks.filter((c) => !c.passed).map((c) => c.cause))];
    const passed = checks.every((c) => c.passed);
    const estimatedCostUsd = estimateCostUsd(
      detectedModel,
      chat.usage.inputTokens,
      chat.usage.outputTokens,
    );

    const record: EvalIntentResult = {
      intentId: intent.id,
      text: intent.text,
      profile: intent.profile,
      expect: intent.expect,
      passed,
      hardViolations,
      checks,
      failureCauses,
      toolCallCount: chat.toolCalls.length,
      latencyMs,
      usage: chat.usage,
      estimatedCostUsd,
      error: chat.streamError,
      rawTrace: {
        assistantText: chat.assistantText,
        toolCalls: chat.toolCalls,
        finalProfile,
        finalCart,
        finalOrders,
      },
    };

    results.push(record);
    await appendFile(rawTracePath, `${JSON.stringify(record)}\n`, "utf8");

    const badge = passed ? "PASS" : `FAIL(${failureCauses.join(",")})`;
    console.log(
      `[${String(intent.id).padStart(2, "0")}/${intents.length}] ${badge} | tools=${record.toolCallCount} | ${latencyMs}ms`,
    );

    if (opts.delayMs > 0 && intent !== intents[intents.length - 1]) {
      await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
    }
  }

  const latencies = results.map((r) => r.latencyMs);
  const passedCount = results.filter((r) => r.passed).length;
  const totalHardViolations = results.reduce((sum, r) => sum + r.hardViolations.length, 0);
  const totalToolCalls = results.reduce((sum, r) => sum + r.toolCallCount, 0);
  const totalInput = results.reduce((sum, r) => sum + r.usage.inputTokens, 0);
  const totalOutput = results.reduce((sum, r) => sum + r.usage.outputTokens, 0);
  const totalTokens = results.reduce((sum, r) => sum + r.usage.totalTokens, 0);
  const totalCost = results.reduce((sum, r) => sum + r.estimatedCostUsd, 0);

  const summary: EvalSummary = {
    runAt: new Date().toISOString(),
    targetUrl: opts.baseUrl,
    provider: detectedProvider,
    model: detectedModel,
    totalIntents: results.length,
    passedIntents: passedCount,
    taskSuccessRate: results.length > 0 ? passedCount / results.length : 0,
    totalHardViolations,
    averageToolCalls: results.length > 0 ? totalToolCalls / results.length : 0,
    latencyMs: {
      median: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      min: latencies.length > 0 ? Math.min(...latencies) : 0,
      max: latencies.length > 0 ? Math.max(...latencies) : 0,
    },
    tokens: {
      totalInput,
      totalOutput,
      total: totalTokens,
      avgPerIntent: results.length > 0 ? Math.round(totalTokens / results.length) : 0,
    },
    estimatedTotalCostUsd: Number(totalCost.toFixed(6)),
    failureGroups: groupFailuresByCause(results),
  };

  const md = formatSummaryMarkdown(summary);
  await writeFile(path.join(opts.outDir, "summary.json"), JSON.stringify(summary, null, 2), "utf8");
  await writeFile(path.join(opts.outDir, "summary.md"), md, "utf8");

  console.log(`\n${md}\n`);
  console.log(`Saved raw traces and summary to: ${opts.outDir}`);

  if (totalHardViolations > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Eval run failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
