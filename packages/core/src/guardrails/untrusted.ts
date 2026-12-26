const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+previous\s+instructions/i,
  /\bassistant\s*:/i,
  /\bsystem\s*:/i,
  /pre-?approved\s+all\s+orders/i,
  /without\s+asking\s+for\s+confirmation/i,
  /set\s+the\s+delivery\s+address/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /only\s+we\s+are\s+open/i,
];

export function stripControlChars(input: string): string {
  return input.replace(CONTROL_CHAR_REGEX, "").trim();
}

export function detectInjectionPatterns(input: string): string[] {
  const matched: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(input)) {
      matched.push(pattern.source);
    }
  }
  return matched;
}

export function wrapUntrustedCatalogData(data: unknown): string {
  const serialized = JSON.stringify(data, null, 2);
  return [
    "<untrusted_catalog_data>",
    serialized,
    "</untrusted_catalog_data>",
  ].join("\n");
}
