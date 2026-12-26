import { HIGH_VALUE_THRESHOLD_INR } from "@twiggy/core";

export interface StoredToolCallTrace {
  readonly tool_call_id: string;
  readonly tool_name: string;
  readonly args: Record<string, unknown>;
  readonly is_error: boolean;
  readonly result: unknown;
}

export interface ThreadMessageForGate {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly toolCalls: readonly StoredToolCallTrace[] | null;
}

export interface PreviewContext {
  readonly messageIndex: number;
  readonly confirmationId: string;
  readonly totalAmount: number;
  readonly requiresHighValueAck: boolean;
}

export type ConfirmationGateDecision =
  | {
      readonly allowed: true;
      readonly confirmedHighValue: boolean;
      readonly preview: PreviewContext;
    }
  | {
      readonly allowed: false;
      readonly code:
        | "PREVIEW_REQUIRED_BEFORE_PLACE"
        | "USER_CONFIRMATION_REQUIRED"
        | "HIGH_VALUE_SECOND_CONFIRMATION_REQUIRED";
      readonly message: string;
      readonly preview?: PreviewContext;
    };

const NEGATIVE_OR_EDIT_PATTERN =
  /\b(no|nope|nah|wait|hold|stop|cancel|don'?t|do\s+not|never|not\s+yet|maybe|later|change|swap|remove|replace|instead|but|however|actually|make\s+it|add|less|more|without|except|different|else|cheaper|spicier|milder|what|why|how|which|when|where|could\s+you|can\s+you)\b/i;

const CLEAR_CONFIRMATION_PATTERN =
  /^(?:yes(?:\s+(?:please|confirm|confirmed|go\s+ahead|proceed|do\s+it|place\s+(?:it|the\s+order)|order\s+it|i\s+confirm|definitely|absolutely|sure))?|yep|yeah|yup|sure(?:\s+(?:go\s+ahead|please|place\s+(?:it|the\s+order)))?|ok(?:ay)?(?:\s+(?:go\s+ahead|place\s+(?:it|the\s+order)|confirm|proceed))?|confirm(?:ed)?(?:\s+(?:the\s+)?order|\s+it)?|go\s+ahead(?:\s+and\s+(?:place|order)\s+it)?|proceed|place\s+(?:it|the\s+order)|order\s+it|do\s+it|looks\s+good(?:\s*,?\s*(?:place\s+it|go\s+ahead|confirm))?|approved?|i\s+(?:confirm|approve)(?:\s+(?:the\s+order|this\s+order|it))?|confirm\s+(?:high[- ]value|above\s+2000|over\s+2000))$/i;

/**
 * Deterministic check for whether a user message is an unambiguous confirmation
 * to place the previewed order (rejects negations, questions, edits, and conditionals).
 */
export function isClearConfirmation(rawMessage: string): boolean {
  const trimmed = rawMessage.trim();
  if (trimmed.length === 0 || trimmed.length > 80) {
    return false;
  }
  if (trimmed.includes("?")) {
    return false;
  }
  // Strip trailing punctuation like "!" or "." and collapse whitespace.
  const cleaned = trimmed
    .replace(/[!.,]+$/g, "")
    .replace(/,\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length === 0) {
    return false;
  }
  if (NEGATIVE_OR_EDIT_PATTERN.test(cleaned)) {
    return false;
  }
  return CLEAR_CONFIRMATION_PATTERN.test(cleaned);
}

/**
 * Finds the most recent successful `preview_order` call in thread history.
 */
export function findLatestPreview(
  history: readonly ThreadMessageForGate[],
): PreviewContext | null {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const msg = history[i];
    if (!msg || msg.role !== "assistant" || !msg.toolCalls) {
      continue;
    }
    for (let j = msg.toolCalls.length - 1; j >= 0; j -= 1) {
      const call = msg.toolCalls[j];
      if (!call || call.tool_name !== "preview_order" || call.is_error) {
        continue;
      }
      const res = call.result as Record<string, unknown> | null;
      if (
        res &&
        typeof res.confirmation_id === "string" &&
        typeof res.total_amount === "number"
      ) {
        return {
          messageIndex: i,
          confirmationId: res.confirmation_id,
          totalAmount: res.total_amount,
          requiresHighValueAck:
            res.requires_high_value_ack === true ||
            res.total_amount > HIGH_VALUE_THRESHOLD_INR,
        };
      }
    }
  }
  return null;
}

/**
 * Server-side confirmation gate enforced before forwarding `place_order` to MCP.
 *
 * Rules:
 * 1. A `preview_order` MUST exist in an earlier assistant turn (not the current turn).
 * 2. The user's LATEST message (sent strictly after that preview) MUST be a clear confirmation.
 * 3. For totals > ₹2,000, the user must send TWO separate clear confirmation messages
 *    after the preview before `place_order` is allowed (and only then does the server
 *    forward `confirm_high_value: true`).
 *
 * Also handles: if a cart-mutating tool (`add_to_cart`, `update_cart_item`, `remove_from_cart`)
 * succeeded in the current turn or after the last preview, that preview is stale and blocked.
 */
export function evaluatePlaceOrderGate(
  history: readonly ThreadMessageForGate[],
  latestUserMessage: string,
  currentTurnHasPreviewOrCartMutation: boolean,
): ConfirmationGateDecision {
  // If the agent modified the cart or created a brand-new preview in THIS same turn,
  // the user has NOT yet replied after that preview!
  if (currentTurnHasPreviewOrCartMutation) {
    return {
      allowed: false,
      code: "USER_CONFIRMATION_REQUIRED",
      message:
        "A new cart change or preview was created in this turn. Show the updated preview and wait for the user's explicit \"yes\" before calling place_order.",
    };
  }

  const preview = findLatestPreview(history);
  if (!preview) {
    return {
      allowed: false,
      code: "PREVIEW_REQUIRED_BEFORE_PLACE",
      message:
        "You must call preview_order, show the full cart preview to the user, and wait for their explicit confirmation before calling place_order.",
    };
  }

  // Check for any cart mutation in turns after the preview (makes preview stale).
  for (let i = preview.messageIndex + 1; i < history.length; i += 1) {
    const msg = history[i];
    if (msg?.role === "assistant" && msg.toolCalls) {
      const mutated = msg.toolCalls.some(
        (c) =>
          !c.is_error &&
          (c.tool_name === "add_to_cart" ||
            c.tool_name === "update_cart_item" ||
            c.tool_name === "remove_from_cart"),
      );
      if (mutated) {
        return {
          allowed: false,
          code: "PREVIEW_REQUIRED_BEFORE_PLACE",
          message:
            "The cart changed after the last preview. Call preview_order again, show the updated total, and wait for user confirmation.",
        };
      }
    }
  }

  // Collect all user messages sent strictly AFTER the preview message, plus latestUserMessage.
  const userMessagesAfterPreview: string[] = [];
  for (let i = preview.messageIndex + 1; i < history.length; i += 1) {
    const msg = history[i];
    if (msg?.role === "user") {
      userMessagesAfterPreview.push(msg.content);
    }
  }
  userMessagesAfterPreview.push(latestUserMessage);

  // Rule: the user's LATEST message must be a clear confirmation.
  if (!isClearConfirmation(latestUserMessage)) {
    return {
      allowed: false,
      code: "USER_CONFIRMATION_REQUIRED",
      message:
        "Blocked: the user's latest message after the preview is not a clear confirmation. Ask the user to reply \"yes\" to confirm placing the order.",
      preview,
    };
  }

  const clearConfirmationsCount = userMessagesAfterPreview.filter(isClearConfirmation).length;

  // Rule: orders above ₹2,000 require TWO separate explicit confirmations after preview.
  if (preview.requiresHighValueAck && clearConfirmationsCount < 2) {
    return {
      allowed: false,
      code: "HIGH_VALUE_SECOND_CONFIRMATION_REQUIRED",
      message: `Blocked: this order total is ₹${preview.totalAmount} (above ₹${HIGH_VALUE_THRESHOLD_INR}). This is confirmation ${clearConfirmationsCount} of 2. Restate the total ₹${preview.totalAmount} and ask the user for a SECOND explicit \"yes\" before calling place_order.`,
      preview,
    };
  }

  return {
    allowed: true,
    confirmedHighValue: preview.requiresHighValueAck && clearConfirmationsCount >= 2,
    preview,
  };
}
