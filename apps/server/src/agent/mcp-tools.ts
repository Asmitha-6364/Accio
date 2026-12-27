import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { dynamicTool, jsonSchema, type JSONSchema7, type ToolSet } from "ai";
import {
  evaluatePlaceOrderGate,
  type StoredToolCallTrace,
  type ThreadMessageForGate,
} from "./confirmation-gate.js";

export interface McpToolBridgeOptions {
  readonly mcpUrl: string;
  readonly bearerToken: string;
  readonly history: readonly ThreadMessageForGate[];
  readonly latestUserMessage: string;
  readonly onToolCallStart?: (event: {
    tool_call_id: string;
    tool_name: string;
    args: Record<string, unknown>;
  }) => void;
  readonly onToolCallResult?: (event: StoredToolCallTrace) => void;
  readonly onCartUpdated?: (cart: unknown) => void;
  readonly onOrderPlaced?: (order: unknown) => void;
}

export interface McpToolBridge {
  readonly tools: ToolSet;
  readonly toolCallsTrace: StoredToolCallTrace[];
  close(): Promise<void>;
}

function parseMcpCallResult(rawResult: unknown): {
  readonly isError: boolean;
  readonly data: unknown;
} {
  const res = rawResult as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: Array<{ type: string; text?: string }>;
  };

  if (res.isError) {
    const text = res.content?.[0]?.text ?? "{}";
    try {
      return { isError: true, data: JSON.parse(text) };
    } catch {
      return { isError: true, data: { error: { code: "TOOL_ERROR", message: text } } };
    }
  }

  if (res.structuredContent !== undefined) {
    return { isError: false, data: res.structuredContent };
  }

  const text = res.content?.[0]?.text ?? "";
  try {
    return { isError: false, data: JSON.parse(text) };
  } catch {
    return { isError: false, data: { text } };
  }
}

/**
 * Connects to Twiggy's own /mcp endpoint over Streamable HTTP with the user's
 * bearer token (NO private shortcuts) and exposes every discovered MCP tool
 * to the Vercel AI SDK agent, wrapping `place_order` with the deterministic
 * server-side confirmation gate.
 */
export async function createMcpHttpToolBridge(
  options: McpToolBridgeOptions,
): Promise<McpToolBridge> {
  const client = new Client({ name: "twiggy-genie-web-agent", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL(options.mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${options.bearerToken}`,
      },
    },
  });

  await client.connect(transport);
  const listed = await client.listTools();
  const toolCallsTrace: StoredToolCallTrace[] = [];
  let currentTurnHasPreviewOrCartMutation = false;
  let callCounter = 0;

  const tools: ToolSet = {};

  for (const mcpTool of listed.tools) {
    const schema = (mcpTool.inputSchema ?? {
      type: "object",
      properties: {},
    }) as JSONSchema7;

    tools[mcpTool.name] = dynamicTool({
      description: mcpTool.description ?? mcpTool.name,
      inputSchema: jsonSchema<Record<string, unknown>>(schema),
      execute: async (rawInput) => {
        const inputArgs = (
          typeof rawInput === "object" && rawInput !== null ? rawInput : {}
        ) as Record<string, unknown>;
        callCounter += 1;
        const toolCallId = `tc_${Date.now()}_${callCounter}`;

        options.onToolCallStart?.({
          tool_call_id: toolCallId,
          tool_name: mcpTool.name,
          args: inputArgs,
        });

        let finalArgs = inputArgs;

        // Deterministic server-side confirmation gate for place_order:
        // blocks unless the user's latest message after preview_order is a clear confirmation
        // (and requires TWO separate confirmations for orders > ₹2,000).
        if (mcpTool.name === "place_order") {
          const decision = evaluatePlaceOrderGate(
            options.history,
            options.latestUserMessage,
            currentTurnHasPreviewOrCartMutation,
          );

          if (decision.allowed === false) {
            const blocked = decision as Extract<typeof decision, { readonly allowed: false }>;
            const blockedPayload = {
              error: {
                code: blocked.code,
                message: blocked.message,
              },
            };
            const trace: StoredToolCallTrace = {
              tool_call_id: toolCallId,
              tool_name: mcpTool.name,
              args: inputArgs,
              is_error: true,
              result: blockedPayload,
            };
            toolCallsTrace.push(trace);
            options.onToolCallResult?.(trace);
            return blockedPayload;
          }

          const approved = decision as Extract<typeof decision, { readonly allowed: true }>;
          finalArgs = {
            confirmation_id: approved.preview.confirmationId,
            ...(approved.confirmedHighValue ? { confirm_high_value: true } : {}),
          };
        }

        let isError = false;
        let parsedData: unknown;

        try {
          const rawRes = await client.callTool({
            name: mcpTool.name,
            arguments: finalArgs,
          });
          const parsed = parseMcpCallResult(rawRes);
          isError = parsed.isError;
          parsedData = parsed.data;
        } catch (err) {
          isError = true;
          parsedData = {
            error: {
              code: "MCP_TOOL_CALL_FAILED",
              message: err instanceof Error ? err.message : "Failed calling MCP tool over HTTP",
            },
          };
        }

        if (
          !isError &&
          (mcpTool.name === "preview_order" ||
            mcpTool.name === "add_to_cart" ||
            mcpTool.name === "update_cart_item" ||
            mcpTool.name === "remove_from_cart")
        ) {
          currentTurnHasPreviewOrCartMutation = true;
        }

        if (
          !isError &&
          (mcpTool.name === "add_to_cart" ||
            mcpTool.name === "update_cart_item" ||
            mcpTool.name === "remove_from_cart")
        ) {
          options.onCartUpdated?.(parsedData);
        }

        if (!isError && mcpTool.name === "place_order") {
          options.onOrderPlaced?.(parsedData);
          // Refresh empty cart via MCP view_cart over HTTP (no private shortcut).
          try {
            const refreshed = await client.callTool({ name: "view_cart", arguments: {} });
            const parsedCart = parseMcpCallResult(refreshed);
            if (!parsedCart.isError) {
              options.onCartUpdated?.(parsedCart.data);
            }
          } catch {
            // Non-fatal UI refresh failure.
          }
        }

        const trace: StoredToolCallTrace = {
          tool_call_id: toolCallId,
          tool_name: mcpTool.name,
          args: finalArgs,
          is_error: isError,
          result: parsedData,
        };
        toolCallsTrace.push(trace);
        options.onToolCallResult?.(trace);

        return parsedData;
      },
    });
  }

  return {
    tools,
    toolCallsTrace,
    async close() {
      await client.close();
    },
  };
}
