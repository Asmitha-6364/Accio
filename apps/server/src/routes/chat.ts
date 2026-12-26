import { chatMessages, chatThreads, DomainError, type DbClient } from "@twiggy/core";
import { stepCountIs, streamText, type LanguageModel, type ModelMessage } from "ai";
import { and, asc, desc, eq } from "drizzle-orm";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { type StoredToolCallTrace, type ThreadMessageForGate } from "../agent/confirmation-gate.js";
import { createMcpHttpToolBridge } from "../agent/mcp-tools.js";
import { buildGenieInstructions } from "../agent/prompt.js";
import { classifyLlmError } from "../agent/provider.js";
import {
  createRequireAuth,
  extractBearerOrCookieToken,
  getAuth,
  type AuthenticatedRequest,
} from "../middleware/auth.js";

const ChatRequestSchema = z
  .object({
    thread_id: z.string().uuid().optional(),
    message: z.string().trim().min(1).max(2000),
  })
  .strict();

export interface ChatRouterOptions {
  readonly db: DbClient;
  readonly resolveModel: () => { readonly model: LanguageModel; readonly provider: string; readonly modelId: string };
  readonly resolveMcpUrl: (req: Request) => string;
  readonly now?: () => Date;
}

function writeSseEvent(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function toModelMessages(
  rows: readonly (typeof chatMessages.$inferSelect)[],
  latestUserMessage: string,
): ModelMessage[] {
  const recent = rows.slice(-20);
  const messages: ModelMessage[] = recent.map((row) => {
    if (row.role === "assistant" && Array.isArray(row.toolCalls) && row.toolCalls.length > 0) {
      const traceNote = (row.toolCalls as StoredToolCallTrace[])
        .map((t) => `[tool:${t.tool_name} ok=${!t.is_error}]`)
        .join(" ");
      return {
        role: "assistant",
        content: row.content ? `${row.content}\n\n${traceNote}` : traceNote,
      };
    }
    return {
      role: row.role,
      content: row.content,
    };
  });

  messages.push({ role: "user", content: latestUserMessage });
  return messages;
}

export function createChatRouter(options: ChatRouterOptions): Router {
  const router = Router();
  const now = options.now ?? (() => new Date());
  const requireAuth = createRequireAuth(options.db, now);

  router.get(
    "/chat/threads",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        const threads = await options.db
          .select()
          .from(chatThreads)
          .where(eq(chatThreads.userId, auth.user.id))
          .orderBy(desc(chatThreads.updatedAt));
        res.status(200).json({ threads });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/chat/threads",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        const inserted = await options.db
          .insert(chatThreads)
          .values({
            userId: auth.user.id,
            title: "New order chat",
            createdAt: now(),
            updatedAt: now(),
          })
          .returning();
        res.status(201).json({ thread: inserted[0] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/chat/threads/:id",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = getAuth(req);
        const threadId = req.params.id;
        if (!threadId) {
          throw new DomainError("VALIDATION_ERROR", "Missing thread id", 400);
        }
        const threadRows = await options.db
          .select()
          .from(chatThreads)
          .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, auth.user.id)))
          .limit(1);
        const thread = threadRows[0];
        if (!thread) {
          throw new DomainError("NOT_FOUND", "Chat thread not found", 404);
        }
        const messages = await options.db
          .select()
          .from(chatMessages)
          .where(eq(chatMessages.threadId, thread.id))
          .orderBy(asc(chatMessages.createdAt));

        res.status(200).json({ thread, messages });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/chat",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const auth = getAuth(req);
      let input: z.infer<typeof ChatRequestSchema>;
      try {
        input = ChatRequestSchema.parse(req.body);
      } catch (err) {
        next(err);
        return;
      }

      const bearerToken = extractBearerOrCookieToken(req);
      if (!bearerToken) {
        next(new DomainError("UNAUTHORIZED", "Authentication token required", 401));
        return;
      }

      let thread: typeof chatThreads.$inferSelect;
      try {
        if (input.thread_id) {
          const rows = await options.db
            .select()
            .from(chatThreads)
            .where(and(eq(chatThreads.id, input.thread_id), eq(chatThreads.userId, auth.user.id)))
            .limit(1);
          if (!rows[0]) {
            throw new DomainError("NOT_FOUND", "Chat thread not found", 404);
          }
          thread = rows[0];
        } else {
          const title = input.message.slice(0, 56);
          const inserted = await options.db
            .insert(chatThreads)
            .values({
              userId: auth.user.id,
              title,
              createdAt: now(),
              updatedAt: now(),
            })
            .returning();
          if (!inserted[0]) {
            throw new Error("Failed to create chat thread");
          }
          thread = inserted[0];
        }
      } catch (err) {
        next(err);
        return;
      }

      // Load history BEFORE persisting the new user message so the gate counts cleanly.
      const existingRows = await options.db
        .select()
        .from(chatMessages)
        .where(eq(chatMessages.threadId, thread.id))
        .orderBy(asc(chatMessages.createdAt));

      const historyForGate: ThreadMessageForGate[] = existingRows.map((row) => ({
        role: row.role,
        content: row.content,
        toolCalls: Array.isArray(row.toolCalls)
          ? (row.toolCalls as StoredToolCallTrace[])
          : null,
      }));

      // Set up SSE stream headers.
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      writeSseEvent(res, "thread", { thread_id: thread.id, title: thread.title });

      // Persist incoming user message.
      await options.db.insert(chatMessages).values({
        threadId: thread.id,
        role: "user",
        content: input.message,
        toolCalls: null,
        createdAt: now(),
      });

      const mcpUrl = options.resolveMcpUrl(req);
      let bridge: Awaited<ReturnType<typeof createMcpHttpToolBridge>> | null = null;
      let assistantText = "";

      try {
        const llm = options.resolveModel();
        bridge = await createMcpHttpToolBridge({
          mcpUrl,
          bearerToken,
          history: historyForGate,
          latestUserMessage: input.message,
          onToolCallStart: (event) => {
            writeSseEvent(res, "tool_call", event);
          },
          onToolCallResult: (trace) => {
            writeSseEvent(res, "tool_result", trace);
          },
          onCartUpdated: (cart) => {
            writeSseEvent(res, "cart_updated", { cart });
          },
          onOrderPlaced: (order) => {
            writeSseEvent(res, "order_placed", { order });
          },
        });

        const result = streamText({
          model: llm.model,
          instructions: buildGenieInstructions(auth.user),
          messages: toModelMessages(existingRows, input.message),
          tools: bridge.tools,
          stopWhen: stepCountIs(10),
        });

        for await (const part of result.fullStream) {
          if (part.type === "text-delta") {
            const chunk =
              "text" in part && typeof part.text === "string"
                ? part.text
                : "delta" in part && typeof part.delta === "string"
                  ? part.delta
                  : "";
            if (chunk.length > 0) {
              assistantText += chunk;
              writeSseEvent(res, "text", { delta: chunk });
            }
          } else if (part.type === "error") {
            const classified = classifyLlmError(part.error);
            writeSseEvent(res, "error", classified);
          }
        }

        const usage = await Promise.resolve(result.usage).catch(() => null);
        const insertedAssistant = await options.db
          .insert(chatMessages)
          .values({
            threadId: thread.id,
            role: "assistant",
            content: assistantText,
            toolCalls: bridge.toolCallsTrace,
            createdAt: now(),
          })
          .returning();

        await options.db
          .update(chatThreads)
          .set({ updatedAt: now() })
          .where(eq(chatThreads.id, thread.id));

        writeSseEvent(res, "done", {
          message_id: insertedAssistant[0]?.id ?? null,
          provider: llm.provider,
          model: llm.modelId,
          usage,
        });
      } catch (err) {
        const classified = classifyLlmError(err);
        if (assistantText.length === 0) {
          assistantText = classified.message;
        }
        await options.db.insert(chatMessages).values({
          threadId: thread.id,
          role: "assistant",
          content: assistantText,
          toolCalls: bridge?.toolCallsTrace ?? [],
          createdAt: now(),
        });
        writeSseEvent(res, "error", classified);
        writeSseEvent(res, "done", { message_id: null, error: classified.code });
      } finally {
        if (bridge) {
          await bridge.close().catch(() => undefined);
        }
        res.end();
      }
    },
  );

  return router;
}
