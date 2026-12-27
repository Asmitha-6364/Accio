import { and, asc, desc, eq } from "drizzle-orm";
import type { DbClient } from "../db/client.js";
import { chatMessages, chatThreads } from "../db/schema.js";
import { DomainError } from "../errors.js";

export type ChatThreadRow = typeof chatThreads.$inferSelect;
export type ChatMessageRow = typeof chatMessages.$inferSelect;

export async function listChatThreadsForUser(
  db: DbClient,
  userId: string,
): Promise<ChatThreadRow[]> {
  return db
    .select()
    .from(chatThreads)
    .where(eq(chatThreads.userId, userId))
    .orderBy(desc(chatThreads.updatedAt));
}

export async function createChatThreadForUser(
  db: DbClient,
  userId: string,
  title: string,
  now: Date = new Date(),
): Promise<ChatThreadRow> {
  const inserted = await db
    .insert(chatThreads)
    .values({
      userId,
      title,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const thread = inserted[0];
  if (!thread) {
    throw new Error("Failed to create chat thread");
  }
  return thread;
}

export async function getChatThreadForUser(
  db: DbClient,
  userId: string,
  threadId: string,
): Promise<ChatThreadRow> {
  const rows = await db
    .select()
    .from(chatThreads)
    .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)))
    .limit(1);
  const thread = rows[0];
  if (!thread) {
    throw new DomainError("NOT_FOUND", "Chat thread not found", 404);
  }
  return thread;
}

export async function listChatMessagesForThread(
  db: DbClient,
  threadId: string,
): Promise<ChatMessageRow[]> {
  return db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.threadId, threadId))
    .orderBy(asc(chatMessages.createdAt));
}

export async function appendChatMessage(
  db: DbClient,
  input: {
    readonly threadId: string;
    readonly role: "user" | "assistant";
    readonly content: string;
    readonly toolCalls: unknown;
    readonly createdAt?: Date;
  },
): Promise<ChatMessageRow> {
  const inserted = await db
    .insert(chatMessages)
    .values({
      threadId: input.threadId,
      role: input.role,
      content: input.content,
      toolCalls: input.toolCalls,
      createdAt: input.createdAt ?? new Date(),
    })
    .returning();
  const msg = inserted[0];
  if (!msg) {
    throw new Error("Failed to insert chat message");
  }
  return msg;
}

export async function touchChatThread(
  db: DbClient,
  userId: string,
  threadId: string,
  now: Date = new Date(),
): Promise<void> {
  await db
    .update(chatThreads)
    .set({ updatedAt: now })
    .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));
}
