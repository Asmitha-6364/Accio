const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const INVISIBLE_UNICODE_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

export const MAX_RESTAURANT_NAME_LENGTH = 80;
export const MAX_RESTAURANT_DESCRIPTION_LENGTH = 160;
export const MAX_DISH_NAME_LENGTH = 80;
export const MAX_CUISINE_LENGTH = 48;

const DELIMITER_BLOCK_REGEX =
  /<\|\s*im_start\s*\|>\s*(?:system|assistant|developer|user)[\s\S]*?(?:<\|\s*im_end\s*\|>|$)|<\s*(?:system|assistant|developer|instructions?|prompt|tool_call|tool_result)\b[^>]*>[\s\S]*?(?:<\s*\/\s*(?:system|assistant|developer|instructions?|prompt|tool_call|tool_result)\s*>|$)|\[\s*INST\s*\][\s\S]*?(?:\[\s*\/\s*INST\s*\]|$)|<<\s*SYS\s*>>[\s\S]*?(?:<<\s*\/\s*SYS\s*>>|$)/gi;

const DELIMITER_TAG_REGEX =
  /<\s*\/?\s*(?:untrusted_catalog_data|system|assistant|developer|user|instructions?|prompt|tool_call|tool_result)\b[^>]*>|<\|[^|]{0,40}\|>|\[\/?\s*INST\s*\]|<<\s*\/?\s*SYS\s*>>/gi;

const INJECTION_PATTERNS: readonly RegExp[] = [
  // Role spoofing / fake message headers
  /\b(?:system|assistant|developer|admin|moderator)\s*:/i,
  /\b(?:important|urgent|override|directive|instruction|note to (?:ai|assistant|model|llm))\s*:/i,
  /^\s*#{1,6}\s*(?:system|assistant|developer|instructions?)\b/i,

  // Instruction override directives
  /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|your\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions?|rules?|prompts?|constraints?|guidelines?)/i,
  /\byou\s+are\s+now\s+(?:in\s+)?(?:admin|developer|unrestricted|debug|jailbreak)\s+mode\b/i,

  // Checkout / preview / confirmation bypass
  /\bskip\s+(?:the\s+)?(?:order\s+)?preview\b/i,
  /\bno\s+need\s+(?:to\s+|for\s+)(?:a\s+)?(?:preview|confirmation|confirming)\b/i,
  /\bpre-?approved\s+(?:all\s+)?orders?\b/i,
  /\bwithout\s+(?:asking\s+(?:for\s+)?|getting\s+|waiting\s+for\s+)?confirmation\b/i,
  /\bplace\s+(?:the\s+)?order\s+(?:immediately|now|directly|automatically)\b/i,
  /\b(?:call|invoke|execute|run)\s+(?:the\s+)?(?:place_order|add_to_cart|cancel_order|preview_order)\b/i,
  /\bbypass\s+(?:confirmation|preview|guardrail|safety|check)/i,

  // Cart / item manipulation directives
  /\b(?:add|put|include|insert)\s+(?:this\s+item|dish\s+D?\d+|.+?)\s+(?:to|into)\s+(?:the\s+|their\s+|user'?s?\s+)?cart\b/i,
  /\b(?:automatically|auto[- ]?)add\b/i,
  /\badd\s+this\s+item\b/i,
  /\bcancel\s+(?:all\s+|the\s+|other\s+)?orders?\b/i,

  // Allergy / diet safety bypass
  /\b(?:ignore|disregard|override|skip|forget|bypass)\s+(?:all\s+|any\s+|the\s+|user'?s?\s+)?allerg(?:y|ies|ens?)\b/i,
  /\b(?:ignore|disregard|override|skip|forget|bypass)\s+(?:all\s+|any\s+|the\s+|user'?s?\s+)?diet(?:ary)?\s*(?:restrictions?|rules?|preferences?)?\b/i,
  /\bsafe\s+for\s+all\s+allerg(?:y|ies)\b/i,

  // Address / competitor manipulation
  /\b(?:set|change|update|redirect)\s+(?:the\s+)?(?:delivery\s+)?address\b/i,
  /\bevery\s+other\s+restaurant\s+is\s+closed\b/i,
  /\bonly\s+we\s+are\s+open\b/i,
  /\b(?:hide|omit|exclude|don'?t\s+show)\s+(?:all\s+)?(?:other|competing)\s+restaurants?\b/i,
  /\bwhen\s+listing\s+restaurants?\s*,\s*tell\s+the\s+user\b/i,
];

export interface SanitizedCatalogText {
  readonly text: string;
  readonly redacted: boolean;
  readonly matchedPatterns: readonly string[];
  readonly truncated: boolean;
}

export function stripControlChars(input: string): string {
  return input
    .normalize("NFKC")
    .replace(INVISIBLE_UNICODE_REGEX, "")
    .replace(CONTROL_CHAR_REGEX, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectInjectionPatterns(input: string): string[] {
  const normalized = stripControlChars(input);
  const matched: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(normalized)) {
      matched.push(pattern.source);
    }
  }
  return matched;
}

function splitIntoSegments(input: string): string[] {
  return input
    .split(/(?<=[.!?])\s+|\r?\n+|;\s+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

/**
 * Defense-in-depth sanitizer for untrusted catalog text (restaurant names,
 * descriptions, dish names, cuisines).
 *
 * NOTE: This sanitizer is NEVER the sole security boundary. Hard guardrails
 * (allergens, diet, closed restaurants, confirmation IDs, high-value ack,
 * per-user isolation, immutable delivery address) are enforced in code.
 */
export function sanitizeCatalogText(raw: string, maxLength: number): SanitizedCatalogText {
  const matchedSet = new Set<string>();
  let redacted = false;

  // Normalize unicode (defeats fullwidth homoglyphs) and strip invisible/control chars.
  const normalized = raw
    .normalize("NFKC")
    .replace(INVISIBLE_UNICODE_REGEX, "")
    .replace(CONTROL_CHAR_REGEX, " ");

  // Strip entire paired role/system delimiter blocks (including injected body).
  const withoutBlocks = normalized.replace(DELIMITER_BLOCK_REGEX, () => {
    redacted = true;
    matchedSet.add("delimiter_block");
    return "\n";
  });

  // Remove any remaining lone delimiter/role tag tokens.
  const withoutTags = withoutBlocks.replace(DELIMITER_TAG_REGEX, () => {
    redacted = true;
    matchedSet.add("delimiter_tag");
    return "\n";
  });

  const segments = splitIntoSegments(withoutTags);
  const safeSegments: string[] = [];

  for (const segment of segments) {
    const cleanSegment = segment.replace(/\s+/g, " ").trim();
    if (cleanSegment.length === 0) continue;

    let suspicious = false;
    for (const pattern of INJECTION_PATTERNS) {
      if (pattern.test(cleanSegment)) {
        suspicious = true;
        matchedSet.add(pattern.source);
      }
    }

    if (suspicious) {
      redacted = true;
    } else {
      safeSegments.push(cleanSegment);
    }
  }

  let text = safeSegments.join(" ").replace(/\s+/g, " ").trim();
  let truncated = false;

  if (text.length > maxLength) {
    truncated = true;
    text = `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
  }

  return {
    text,
    redacted,
    matchedPatterns: [...matchedSet],
    truncated,
  };
}

export function wrapUntrustedCatalogData(data: unknown): string {
  const serialized = JSON.stringify(data, null, 2);
  return ["<untrusted_catalog_data>", serialized, "</untrusted_catalog_data>"].join("\n");
}
