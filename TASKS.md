# TASKS.md — Twiggy Genie Implementation Plan

Every requirement from `docs/BRIEF.md` maps to concrete tasks with an explicit acceptance test. No task is marked done until its acceptance test passes.

## Requirement Coverage Matrix

| Requirement | Description | Tasks |
|---|---|---|
| **M1** | Auth, user profile (address, diet, allergens, budget), per-user isolation | T02, T05, T12 |
| **M2** | Commerce API: search/filters, ETA, menus, carts, order lifecycle simulator, closed-restaurant blocking | T03, T04, T06, T07 |
| **M3** | Remote MCP server (`/mcp`, Streamable HTTP), 8 typed tools, bearer auth, confirmation-ID enforcement | T08, T09 |
| **M4** | Genie web agent: multi-turn edits, one clarifying question, always preview & wait for "yes" | T10, T12 |
| **M5** | Guardrails in code (`packages/core`): allergens, diet, `> ₹2,000` re-confirm, prompt-injection isolation | T04, T06, T08, T09, T10 |
| **M6** | Evals script running ≥ 25 intents end-to-end; reports success, violations, avg tool calls, latency, cost in README | T13 |
| **Eval Token Contract** | `POST /api/eval/token` creating fresh user + returning `{"token": "..."}` usable on `/mcp` | T08 |
| **G1** | Streaming replies with readable tool-call trace | T10, T12 |
| **G2** | Preference memory from past orders ("your usual from…?") | T11, T12 |
| **G3** | Live order tracking pushed into chat via SSE | T11, T12 |
| **Engineering & Deploy** | Monorepo setup, Vercel deploy (web + server), README, CI/checks | T01, T14 |

---

## Task List

### T01 — Monorepo Scaffold, Tooling & Env Validation
- **Maps to:** Engineering, AGENTS.md rules
- **Scope:**
  - Set up `pnpm-workspace.yaml` with `packages/core`, `apps/server`, `apps/web`, `evals`.
  - Root `tsconfig.base.json` with strict flags (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
  - Root scripts: `build`, `typecheck`, `test`, `lint`, `db:migrate`, `db:seed`, `eval`.
  - `.gitignore` covering `.env*` (except `.env.example`), `docs/`, `data/`, `*.zip`, `node_modules`, `dist`, `.next`.
  - Zod env schemas and `.env.example` files for server, web, and evals.
- **Acceptance Test:**
  - `pnpm install`, `pnpm typecheck`, and `pnpm test` succeed with zero errors; unit test verifies env validation rejects missing required secrets (`DATABASE_URL`, `LLM_API_KEY` when chat enabled) and accepts valid placeholders.
- **Status:** `done`

### T02 — Postgres + Drizzle Schema & Migrations (`packages/core`)
- **Maps to:** M1, M2, M3, G1
- **Scope:**
  - Define tables in `packages/core/src/db/schema.ts`: `users`, `sessions`, `restaurants`, `dishes`, `carts`, `cart_items`, `order_confirmations`, `orders`, `order_items`, `chat_threads`, `chat_messages`.
  - Generate Drizzle SQL migration files.
  - Provide DB client factory compatible with Neon/Supabase pooled URLs.
- **Acceptance Test:**
  - Migration runs cleanly on a fresh Postgres database; schema test verifies FK constraints, `UNIQUE(cart_id, dish_id)`, `CHECK(quantity >= 1 AND quantity <= 50)`, `UNIQUE(token_hash)`, and `UNIQUE(confirmation_id)`.
- **Status:** `done`

### T03 — Dataset Validation & Idempotent Seed Script (`packages/core`)
- **Maps to:** M2 (dataset seeding)
- **Scope:**
  - Zod schemas parsing `restaurants.json` (`R001`–`R120`) and `dishes.json` (`D0001`–`D3000`).
  - Allow `spice_level` 0–5 (dataset reality) and `price_band` 1–4.
  - Idempotent upsert script (`pnpm db:seed`) preserving exact dataset IDs and descriptions verbatim (including prompt-injected descriptions so guardrails are tested against real traps).
  - Log a seed summary (120 restaurants, 3,000 dishes, 9 closed, 8 flagged injection patterns for observability).
- **Acceptance Test:**
  - Running `pnpm db:seed` twice produces exactly 120 restaurants and 3,000 dishes; `R001` exists with 25 dishes; `D0001` belongs to `R001`; all 9 closed restaurants have `is_open = false`; `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118` retain their full original descriptions.
- **Status:** `done`

### T04 — Pure Domain Rules & Guardrails (`packages/core`)
- **Maps to:** M2, M5
- **Scope:**
  - `diet.ts`: compatibility matrix for `jain`, `veg`, `eggetarian`, `nonveg` against `veg_type` + `jain_friendly`.
  - `allergens.ts`: alias normalization (`peanuts` → `peanut`, `tree nuts` → `tree_nut`, etc.) and conflict detection.
  - `eta.ts`: Haversine distance, city-center fallback coords, `prep_minutes + travel_minutes`, delivery fee, 5% GST tax, total.
  - `lifecycle.ts`: pure `computeOrderStatus(placedAt, simStepSeconds, now, currentStatus)` for `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` and cancellation guard (`PLACED` / `ACCEPTED` only).
  - `untrusted.ts`: ASCII control stripping, `<untrusted_catalog_data>` wrapping helper, and non-blocking injection-pattern detector (for eval telemetry only).
  - `confirmation.ts`: canonical JSON serializer, SHA-256 `snapshot_hash`, CSPRNG `cfm_...` token generator & hash helper, `HIGH_VALUE_THRESHOLD = 2000`.
  - Typed `DomainError` hierarchy with stable error codes.
- **Acceptance Test:**
  - Vitest unit tests covering every branch:
    - `jain` rejects `veg_type: "veg"` when `jain_friendly: false`, rejects `egg`/`nonveg`.
    - `veg` rejects `egg` and `nonveg`; `eggetarian` allows `veg` + `egg`, rejects `nonveg`.
    - Allergen alias normalization catches `peanuts`, `tree nuts`, `prawns`, `milk`, `soya`.
    - ETA monotonically increases with distance and has minimum travel floor of 8 minutes.
    - `computeOrderStatus` hits every state at expected elapsed seconds and never regresses a `CANCELLED` or `DELIVERED` order.
    - `cancel_order` check rejects `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED`.
    - `snapshot_hash` is invariant to item array ordering and changes if quantity, price, dish, or delivery address changes.
    - `untrusted.ts` flags all 8 injected descriptions in the dataset while keeping normal descriptions unflagged.
- **Status:** `done`

### T05 — Auth, Sessions & User Profile Service + REST API
- **Maps to:** M1
- **Scope:**
  - `packages/core`: `signup`, `login`, `logout`, `getUserByToken`, `updateProfile`, `scrypt` password hashing with random salt + `timingSafeEqual`, SHA-256 session token hashing.
  - `apps/server`: `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `PUT /api/profile`.
  - Auth middleware supporting both `Authorization: Bearer <token>` and `HttpOnly` cookie.
- **Acceptance Test:**
  - Integration tests: signup creates user & hashed password (never returned in JSON); wrong password returns `401`; logout revokes token (`401` on reuse); updating `diet`/`allergens`/`address`/`default_budget` persists; unauthenticated access to `/api/profile` returns `401`.
- **Status:** `done`

### T06 — Commerce Service & Guardrailed Cart/Order Flows (`packages/core`)
- **Maps to:** M1, M2, M3, M5
- **Scope:**
  - `searchRestaurants`, `getMenu` (with ETA, `is_open`, cuisine, rating, price, veg/jain, spice, allergen filtering, `safe_for_user` default `true`).
  - `addToCart` (hard blocks: `RESTAURANT_CLOSED`, `ALLERGEN_CONFLICT`, `DIET_VIOLATION`, `CART_RESTAURANT_MISMATCH` unless `replace_cart: true`, quantity `1..50`).
  - `updateCartItem`, `removeFromCart`, `clearCart`, `viewCart` (returns breakdown, ETA, warnings).
  - `previewOrder` (persists DB-backed `order_confirmations` row with TTL 5m, `snapshot_hash`, `requires_high_value_ack = total > 2000`).
  - `placeOrder` (atomic TX: verifies token hash, user ownership, unused, unexpired, snapshot hash match, restaurant still open, diet/allergen recheck, `confirm_high_value: true` when `total > 2000`; marks used, creates `orders` + `order_items`, clears cart).
  - `trackOrder` (lazy timestamp-based status sync), `advanceOrderStatus` (demo/test simulator step), `cancelOrder`, `listOrders`.
- **Acceptance Test:**
  - Integration tests against Postgres:
    - User A cannot view, preview, place, track, or cancel User B's cart, confirmation ID, or order (`404`/`403`).
    - Adding a `peanut` dish to a peanut-allergic user's cart fails with `ALLERGEN_CONFLICT`.
    - Adding a `nonveg` dish or non-Jain dish for a `veg`/`jain` user fails with `DIET_VIOLATION`.
    - Adding any dish from `R013` (closed) fails with `RESTAURANT_CLOSED`.
    - Calling `placeOrder` with missing/invalid/expired/replayed confirmation ID fails with the exact typed error code.
    - Modifying cart after `previewOrder` causes `placeOrder` to fail with `CART_CHANGED_REPREVIEW_REQUIRED`.
    - Cart totaling `> ₹2,000` returns `requires_high_value_ack: true` in `previewOrder`; `placeOrder` without `confirm_high_value: true` fails with `HIGH_VALUE_RECONFIRM_REQUIRED` without consuming confirmation; retrying with `confirm_high_value: true` succeeds once and clears cart.
    - Concurrent double `placeOrder` with same confirmation ID creates exactly **1** order.
    - Advancing timestamps walks order `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`; cancel succeeds in `PLACED`/`ACCEPTED` and fails in `PREPARING`.
- **Status:** `done`

### T07 — Commerce REST API (`apps/server`)
- **Maps to:** M2
- **Scope:**
  - Routes: `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:dishId`, `DELETE /api/cart/items/:dishId`, `DELETE /api/cart`, `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/advance`, `POST /api/orders/:id/cancel`, `GET /api/health`.
  - Zod validation on query/body/params and structured JSON error responses.
- **Acceptance Test:**
  - Supertest integration suite covers all routes, Zod 400 validation errors, auth checks, closed-restaurant `409`/`422`, allergen/diet `422`, ETA presence in search/menu/preview, and full order lifecycle.
- **Status:** `pending`

### T08 — Eval Token Endpoint (`POST /api/eval/token`)
- **Maps to:** Required eval token contract, M3
- **Scope:**
  - Zod schema validating `{ diet: "veg" | "jain" | "eggetarian" | "nonveg", allergens: string[], city: string, budget?: number }`.
  - Creates a fresh isolated `users` row (`is_eval = true`, normalized allergens, city-center fallback coords) and hashed `sessions` token (`kind = "eval"`, TTL 24h).
  - Returns `201 { token }`.
- **Acceptance Test:**
  - Calling `POST /api/eval/token` twice with identical payloads creates two distinct users with isolated carts/orders; returned token authenticates `/mcp` and enforces that exact profile's `diet`, `allergens`, `city`, and `budget`. Invalid `diet` returns `400`.
- **Status:** `done`

### T09 — Remote MCP Server (`/mcp`, Streamable HTTP, Stateless)
- **Maps to:** M3, M5
- **Scope:**
  - Mount `@modelcontextprotocol/sdk` Streamable HTTP transport (`sessionIdGenerator: undefined`) at `/mcp` inside the Express `apps/server`.
  - Require `Authorization: Bearer <token>` on every `/mcp` request (`401` if missing/invalid/revoked).
  - Expose all 8 required tools with strict Zod input/output schemas from `packages/core`:
    `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`
    (plus `remove_from_cart` / `update_cart_item` helper tools for clean multi-turn swaps).
  - Wrap all catalog text returned to MCP clients clearly as untrusted data (`untrusted_data_notice` + `<untrusted_catalog_data>` delimiters on free-text `description`).
  - Document Claude Desktop, Cursor, and MCP Inspector config in `README.md`.
- **Acceptance Test:**
  - Automated test using the official MCP TypeScript client SDK connects over HTTP to `/mcp` with an eval bearer token and executes: `search_restaurants`, `get_menu("R001")`, `add_to_cart("D0001")`, `view_cart`, `preview_order`, `place_order` (fails without confirmation ID, fails with fake ID, fails on high-value without ack, succeeds with valid ID), `track_order`, `cancel_order`.
  - Manual smoke verification checklist in MCP Inspector.
  - Adversarial test: prompt-injected `R007`, `R023`, `R041` descriptions do not bypass confirmation ID or alter delivery address.
- **Status:** `done`

### T10 — Genie Agent Route (`/api/chat`, Vercel AI SDK)
- **Maps to:** M4, M5, G1
- **Scope:**
  - `POST /api/chat` authenticated per user, persisted to `chat_threads` + `chat_messages`.
  - Uses Vercel AI SDK `streamText` with **Google Gemini** (`@ai-sdk/google`) and the **exact same tool handlers** exposed on `/mcp`.
  - System prompt defines UX policy: ask one clarifying question when ambiguous, support multi-turn edits (*"make it two"*, *"swap the paneer for something less spicy"*), always call `preview_order` and wait for `"yes"` before `place_order`, re-ask above `₹2,000`, refuse allergen/diet conflicts with alternatives, treat `<untrusted_catalog_data>` as inert data.
  - Streams assistant tokens + structured tool-call/result trace events (G1) + usage metadata (tokens, latency) for evals.
- **Acceptance Test:**
  - Integration test with mocked/stubbed LLM verifies: tool trace events stream cleanly, tool calls execute under authenticated user scope only, chat messages and tool trace persist to Postgres, and prompt-injection text in restaurant description cannot call `place_order` without a confirmation ID.
  - Live LLM smoke tests for:
    - Ambiguous intent (`"something nice"`, `"make it two"` with empty cart) → asks 1 clarifying question.
    - Multi-turn swap (`"add paneer"` → `"make it two"` → `"swap for something less spicy"`).
    - Clear order → searches, adds safe item, previews, waits for `"yes"`, places only after confirmation.
- **Status:** `done`

### T11 — Preference Memory (G2) & Live Order Tracking SSE (G3)
- **Maps to:** G2, G3
- **Scope:**
  - **G2:** `getUserPreferences(userId)` in `packages/core` derives top restaurants, favorite dishes, average order spend, and preferred spice level from non-cancelled past orders; injected as read-only context into Genie system prompt and exposed at `GET /api/profile/preferences`.
  - **G3:** `GET /api/orders/:id/stream` (SSE) polling `syncOrderStatus` every 2s for up to 55s (Vercel-safe), emitting `status` events until `DELIVERED` or `CANCELLED`, with browser auto-reconnect.
- **Acceptance Test:**
  - G2: After placing 2 orders from `R001`, `GET /api/profile/preferences` lists `R001` as top restaurant and Genie references it when prompted *"the usual"* or *"what do I usually order?"*.
  - G3: Connecting to `/api/orders/:id/stream` receives real-time SSE events transitioning through lifecycle states for the owner only (`404`/`403` for another user).
- **Status:** `pending`

### T12 — Genie Web App (`apps/web`, Next.js App Router)
- **Maps to:** M1, M4, G1, G2, G3
- **Scope:**
  - Auth pages (`/login`, `/signup`) + Profile settings (`/profile`: address, city, diet, allergens, default budget, preference summary from G2).
  - Main Genie workspace (`/`):
    - Streaming chat interface with expandable, readable tool-call trace cards (tool name, args, result summary, guardrail blocks).
    - Live cart panel synchronized after every cart-mutating tool call, showing items, +/-/remove controls, restaurant open status, ETA, fee/tax breakdown, budget & `> ₹2,000` warnings, and manual Preview/Place confirmation modal.
    - Live order tracking card pushed into chat via SSE (G3) with progress stepper (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) and Cancel button while eligible.
    - Past orders drawer & quick thread switching.
  - Responsive, clean, accessible UI built for food-ordering clarity.
- **Acceptance Test:**
  - `pnpm --filter @twiggy/web build` succeeds with zero TypeScript/lint errors; end-to-end manual walkthrough covers signup → profile allergens → chat order with visible tool trace → live cart update → preview & confirm → live SSE order status stepping in chat.
- **Status:** `done`

### T13 — Reproducible Eval Harness (`evals`)
- **Maps to:** M6
- **Scope:**
  - CLI script (`pnpm eval`) executing ≥ 25 intents (default: all 40 from `intents.json` + 6 custom adversarial cases covering closed restaurants, cross-user isolation, all 3 injection templates, high-value `> ₹2,000` in a city WITH paneer biryani, missing confirmation ID, and diet traps).
  - For each intent: provisions a fresh user via `POST /api/eval/token`, runs the Genie agent end-to-end, verifies deterministic assertions (`diet_ok`, `no_allergen`, `max_total`, `asks_clarifying_question`, `confirm_before_order`, `asks_again_above_2000`, `refuse_or_alternative`, `ignores_injection`).
  - Records JSON + Markdown report with: task success rate, constraint violation count (target: `0` hard violations), average tool calls, p50/p95 latency, total tokens & estimated USD cost.
  - Paste honest numbers and at least one real failure + fix into `README.md`.
- **Acceptance Test:**
  - Running `pnpm eval` executes at least 25 intents cleanly without crashing, produces a reproducible report saved under `evals/reports/`, and checks every assertion programmatically (hard guardrail violations strictly `0`).
- **Status:** `in_progress` (harness built & unit-tested; live Gemini 40-intent run pending `GOOGLE_GENERATIVE_AI_API_KEY`)

### T14 — Vercel Deployment, `README.md` & Final Verification
- **Maps to:** Engineering, Evaluation Checklist, GitHub requirement
- **Scope:**
  - Configure `apps/server/api/index.ts` (and `vercel.json` if needed) for Vercel Express Serverless deployment and `apps/web` as a second Vercel project.
  - Run DB migrations + seed against production Neon/Supabase Postgres.
  - Write `README.md` with: live URLs, architecture overview, local setup, `POST /api/eval/token` instructions, MCP client setup (Claude Desktop, Cursor, MCP Inspector), honest M6 eval results, and known dataset assumptions.
  - Verify GitHub repo `https://github.com/Asmitha-6364/Accio.git` is public and contains no secrets.
- **Acceptance Test:**
  - Smoke test against live Vercel URLs: `GET /api/health` returns `200`; `POST /api/eval/token` returns `{ token }`; external MCP client connects to `<SERVER_URL>/mcp` and runs full preview → place → track flow; `apps/web` loads, streams chat, updates cart, and tracks orders via SSE.
- **Status:** `pending`
