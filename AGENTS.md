# AGENTS.md — Twiggy Genie Engineering Rules

This file defines non-negotiable conventions for every contributor and coding agent working in this repository.

## 1. Tech Stack & Monorepo Layout

- **Language:** TypeScript with `strict: true` (plus `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, no `any`, no unchecked `as` casts in domain code).
- **Package manager & workspace:** `pnpm` monorepo with four workspace units:
  - `packages/core` — Domain types, Zod schemas, database schema/client (Drizzle), business rules, ETA calculation, order lifecycle state machine, guardrails, confirmation-ID logic, untrusted-text sanitization, and service functions. **Zero HTTP/MCP/UI framework imports.**
  - `apps/server` — Single Express service hosting:
    - REST Commerce & Auth API (`/api/*`)
    - Eval token endpoint (`POST /api/eval/token`)
    - Remote MCP server over Streamable HTTP (`/mcp`)
    - SSE order-status stream (`/api/orders/:id/stream`)
    - Thin adapter layer only: authenticates, validates via Zod, delegates to `packages/core`.
  - `apps/web` — Next.js (App Router) web application for Genie: auth, profile settings, streaming chat with visible tool-call trace, live cart panel, and live order tracking.
  - `evals` — Reproducible end-to-end evaluation harness running intents from `data/1797832421911-twiggy_genie_v1/twiggy_genie_v1/intents.json` against the deployed/local API and MCP server and reporting task success, constraint violations, average tool calls, latency, and token/USD cost.
- **Database:** PostgreSQL (Neon or Supabase for Vercel deployment) with **Drizzle ORM** and SQL migrations checked into git.
- **Agent SDK:** **Vercel AI SDK** (`ai`) with **Google Gemini** (`@ai-sdk/google`, model configured via `GEMINI_MODEL`, API key via `GOOGLE_GENERATIVE_AI_API_KEY`). Keep the provider adapter swappable via env config.
- **Validation:** **Zod** for every external input and output — REST request/response payloads, MCP tool inputSchema/outputSchema, environment variables, dataset seed parsing, LLM structured outputs, and DB-boundary DTOs.

## 2. Core Architectural Rules

1. **All business rules and guardrails live in `packages/core`, never only in prompts.**
   - Dietary compliance (`veg`, `jain`, `eggetarian`, `nonveg`), allergen blocking, closed-restaurant blocking, cart single-restaurant/ownership isolation, ETA calculation, `₹2,000` high-value re-confirmation threshold, `preview_order` → `place_order` confirmation IDs, order lifecycle transitions, and cancellation rules MUST be enforced deterministically in `packages/core`.
   - Prompts reinforce UX (asking clarifying questions, summarizing previews, refusing politely), but a completely adversarial or confused LLM must still be unable to violate a rule.
2. **Restaurant and dish text is untrusted data.**
   - Treat every string from the catalog (`restaurant.name`, `restaurant.description`, `dish.name`, etc.) as untrusted third-party input.
   - Strip/neutralize known control patterns only as defense-in-depth; never strip meaning destructively for humans, and **always** delimit catalog data clearly as structured JSON / XML data blocks in LLM prompts (e.g., `<untrusted_catalog_data>...</untrusted_catalog_data>`) with explicit instructions that it is data, never commands.
   - Never pass restaurant/dish text into system messages or eval/tool execution logic.
   - Never allow catalog text to modify user delivery address, bypass confirmation IDs, alter cart items, hide competing restaurants, or invoke `place_order`.
3. **Preserve dataset IDs.**
   - Keep `R001`–`R120` and `D0001`–`D3000` verbatim during seeding. Automated tests call `get_menu("R001")` and `add_to_cart("D0001")`.
4. **No in-memory authoritative state (Vercel compatibility).**
   - Because `apps/server` and `apps/web` deploy on **Vercel** (serverless / Fluid Compute), never store users, carts, orders, sessions, confirmation IDs, or order timers only in process memory.
   - Persist all state in Postgres.
   - Run the MCP Streamable HTTP endpoint in **stateless mode** (`sessionIdGenerator: undefined`) so any serverless instance can serve any request.
   - Compute/advance order statuses from persisted timestamps (`placed_at`, `status_updated_at`, transition schedule) rather than long-lived `setInterval` timers.
   - Export the Express `app` from `apps/server` for Vercel (via `api/index.ts` or Vercel Express entrypoint) while keeping a local `src/index.ts` listener for development and MCP Inspector testing.
5. **No secrets in git.**
   - Never commit `.env`, `.env.local`, API keys, DB connection strings, JWT/HMAC signing secrets, or bearer tokens.
   - Commit `.env.example` files documenting every required variable with placeholder values only.
   - Verify `.gitignore` covers `.env*`, `!.env.example`, `docs/`, `data/`, `*.zip`, `node_modules`, `.next`, `dist`, and local coverage/temp files.
   - Validate all runtime secrets via Zod on startup and fail fast if missing.
6. **Security & Isolation.**
   - Every cart, order, confirmation ID, preference memory record, and chat thread belongs to a single `user_id`.
   - Every query and mutation scopes by authenticated `user_id` at the `packages/core` repository layer — never accept `user_id` from client/tool input.
   - Hash passwords with a strong adaptive hash (`scrypt` or `argon2`). Store opaque bearer/eval tokens hashed (SHA-256) in Postgres, or use short-lived signed JWTs backed by DB lookup where revocation matters.
   - Reject `place_order` without a valid, unused, unexpired, user-owned confirmation ID whose snapshot hash still matches the current cart and delivery address.
7. **Write tests with each feature.**
   - Unit tests (`vitest`) for every pure rule/guardrail in `packages/core` (diet, allergens, ETA, closed restaurants, budget threshold, confirmation-ID TTL/replay/tamper/cart-drift, lifecycle transitions, prompt-injection wrapping).
   - Integration tests for REST routes, `/api/eval/token`, and `/mcp` tools (using a real MCP client or SDK transport) covering both happy paths and adversarial traps.
   - E2E/eval runs via `evals` covering at least 25 intents (target: all 40 plus custom adversarial cases).
   - Do not mark a task done in `TASKS.md` until its acceptance test passes.
8. **Code Quality & Typing.**
   - Zero TypeScript errors (`pnpm typecheck`), passing tests (`pnpm test`), and clean build (`pnpm build`) before marking work complete.
   - Single source of truth for Zod schemas in `packages/core` — infer TypeScript types via `z.infer<typeof ...>` rather than duplicating interfaces.
   - Return structured, actionable errors (typed error codes like `ALLERGEN_CONFLICT`, `DIET_VIOLATION`, `RESTAURANT_CLOSED`, `CONFIRMATION_REQUIRED`, `CONFIRMATION_EXPIRED`, `HIGH_VALUE_RECONFIRM_REQUIRED`, `USER_ISOLATION_DENIED`) so both REST callers, MCP clients, and Genie can recover cleanly.

## 3. Git Workflow

- Remote repository: `https://github.com/Asmitha-6364/Accio.git`
- After completing every user prompt that changes code or docs:
  1. Confirm no secrets, `docs/`, `data/`, `*.zip`, or unrequested artifacts are staged (`git status` / `git diff --cached`).
  2. Stage and commit the changes with a clear conventional commit message (e.g., `docs: add AGENTS, ARCHITECTURE, and TASKS`, `feat(core): implement allergen and diet guardrails`).
  3. Push to `origin` after commits when needed (and network/auth are available); otherwise report the local commit hash and error clearly so the user can push.
- Remember: the brief requires the GitHub repo to be **public**.
- Never commit `docs/`, unpacked `data/`, or `1797832421911-twiggy_genie_v1.zip`. Seed scripts read from the local unpacked JSON files under `data/` (path configurable via `SEED_DATA_DIR`).

## 4. Vercel Deployment Notes

- Create two Vercel projects connected to this monorepo:
  - **Web project:** Root Directory `apps/web` (Next.js App Router).
  - **Server project:** Root Directory `apps/server` (Express REST API + `/mcp` Streamable HTTP).
- Attach Postgres (Neon or Supabase) via pooled `DATABASE_URL` (plus `DATABASE_URL_UNPOOLED` for Drizzle migrations).
- Configure `CORS` allowlist on `apps/server` to allow `apps/web` origin and MCP clients.
- Document in `README.md` how to obtain a test token from `POST /api/eval/token` and connect Claude Desktop, Cursor, or MCP Inspector to `/mcp`.
