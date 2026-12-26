"use client";

import { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Loader2, ShieldAlert, Wrench } from "lucide-react";
import type { ToolCallTrace } from "@/lib/types";

function extractErrorCode(result: unknown): string | null {
  if (typeof result !== "object" || result === null) return null;
  const err = (result as { error?: { code?: unknown } }).error;
  return typeof err?.code === "string" ? err.code : null;
}

export function ToolTracePanel({ calls }: { calls: ToolCallTrace[] }) {
  const [expanded, setExpanded] = useState(false);

  if (calls.length === 0) return null;

  const errorCount = calls.filter((c) => c.is_error).length;
  const pendingCount = calls.filter((c) => c.pending).length;

  return (
    <div className="mb-2 rounded-lg border border-stone-200 bg-stone-50/80 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left font-medium text-stone-700 hover:bg-stone-100 rounded-lg transition-colors"
      >
        <span className="flex items-center gap-1.5">
          {pendingCount > 0 ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-600" />
          ) : errorCount > 0 ? (
            <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
          ) : (
            <Wrench className="h-3.5 w-3.5 text-stone-500" />
          )}
          <span>
            MCP Trace: {calls.length} {calls.length === 1 ? "tool call" : "tool calls"}
          </span>
          {errorCount > 0 && (
            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
              {errorCount} blocked/error
            </span>
          )}
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 text-stone-400" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-stone-400" />
        )}
      </button>

      {expanded && (
        <div className="divide-y divide-stone-200 border-t border-stone-200 px-3 py-1">
          {calls.map((call) => {
            const code = call.is_error ? extractErrorCode(call.result) : null;
            return (
              <div key={call.tool_call_id} className="py-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-mono font-semibold text-stone-800">
                    {call.pending ? (
                      <Loader2 className="h-3 w-3 animate-spin text-orange-600" />
                    ) : call.is_error ? (
                      <ShieldAlert className="h-3 w-3 text-red-600" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                    )}
                    {call.tool_name}
                  </span>
                  {code && (
                    <span className="rounded bg-red-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-red-700">
                      {code}
                    </span>
                  )}
                </div>
                <pre className="overflow-x-auto rounded bg-white p-2 text-[11px] text-stone-600 border border-stone-200">
                  {JSON.stringify(call.args, null, 2)}
                </pre>
                {call.result !== undefined && (
                  <details className="text-[11px]">
                    <summary className="cursor-pointer text-stone-500 hover:text-stone-700">
                      Output
                    </summary>
                    <pre className="mt-1 max-h-48 overflow-auto rounded bg-white p-2 text-[11px] text-stone-700 border border-stone-200">
                      {JSON.stringify(call.result, null, 2)}
                    </pre>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
