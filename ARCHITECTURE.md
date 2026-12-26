# ARCHITECTURE.md — Twiggy Genie

This document mirrors the **actual implemented code** across `packages/core`, `apps/server`, `apps/web`, and `evals`.

## 1. System Overview

Twiggy Genie is a `pnpm` TypeScript monorepo deployed across three managed services:
- **PostgreSQL (Neon)** — persistent source of truth (12 tables via Drizzle ORM migrations).
- **`apps/server` (Render / Railway / Docker long-lived host)** — Express service hosting REST API (`/api/*`), eval token provisioning (`POST /api/eval/token`), remote stateless Streamable HTTP MCP server (`/mcp`), streaming Genie agent (`POST /api/chat`), and long-lived SSE order-status streams (`GET /api/orders/:id/stream`). *(An optional Vercel serverless entrypoint also exists at `apps/server/api/index.ts`.)*
- **`apps/web` (Vercel)** — Next.js 15 App Router web app (auth, profile/token management, streaming chat, collapsible MCP tool-call trace, live cart panel, and inline SSE order tracking).

```mermaid
flowchart LR
  subgraph Clients
    Web["apps/web\n(Next.js 15 on Vercel)"]
    MCPClient["External MCP Client\n(Claude Desktop / Cursor / Inspector)"]
    Evals["evals\n(pnpm eval runner)"]
  end

  subgraph Server["apps/server (Express — Render / Railway)"]
    REST["REST API\n/api/auth/*, /api/profile,\n/api/cart/*, /api/orders/*,\n/api/eval/token, /api/health"]
    MCP["MCP Server\n/mcp (Streamable HTTP, stateless,\n10 Zod-typed tools)"]
    Chat["Genie Agent Route\n/api/chat + /api/chat/threads\n(Vercel AI SDK v7)"]
    Gate["Server Confirmation Gate\n(confirmation-gate.ts)"]
    SSE["Order Stream\n/api/orders/:id/stream (SSE)"]
  end

  Core["packages/core\n(Domain Services, Guardrails,\nConfirmation IDs, ETA, Sanitizer,\nDrizzle Schema)"]
  DB[("PostgreSQL\n(Neon)")]
  LLM["Configurable LLM Provider\n(Google Gemini default,\nOpenAI / Groq / OpenRouter)"]

  Web -->|"Bearer / HttpOnly Cookie"| REST
  Web -->|"Fetch SSE Stream"| Chat
  Web -->|"Fetch SSE Stream"| SSE
  MCPClient -->|"Bearer Token"| MCP
  Evals -->|"POST /api/eval/token + /api/chat + REST"| REST
  Evals -->|"SSE"| Chat

  Chat -->|"Uses confirmation gate"| Gate
  Chat -->|"Streamable HTTP Client\n(ZERO private shortcuts)"| MCP
  Chat -->|"Tool calling"| LLM
  REST --> Core
  MCP --> Core
  SSE --> Core
  Core --> DB
```

### Key Architectural Properties

- **Single source of truth for rules:** All diet, allergen, closed-restaurant, ETA, pricing, confirmation-ID, cancellation, rate-limit, and untrusted-text sanitization logic lives strictly in `packages/core`.
- **No private agent shortcuts:** `apps/server/src/agent/mcp-tools.ts` connects to `/mcp` over **Streamable HTTP** using the official `@modelcontextprotocol/sdk` `Client` + `StreamableHTTPClientTransport` with the authenticated user's bearer token, discovers all tools dynamically via `listTools()`, and executes every tool via `callTool()`.
- **Stateless HTTP/MCP + persistent state:** Zero in-memory sessions, confirmation maps, rate-limit counters, or `setInterval` lifecycle timers. Every piece of authoritative state lives in Postgres (including `rate_limit_buckets` and timestamp-derived order progression), so the server works identically across restarts, multiple instances, and long-lived streaming hosts.

---

## 2. Data Model (PostgreSQL + Drizzle — 12 Tables)

Defined in `packages/core/src/db/schema.ts` with SQL migration `packages/core/drizzle/0000_chunky_molten_man.sql`.

| Table | Purpose | Key Constraints & Indexes |
|---|---|---|
| `users` | Accounts & profiles (`veg`/`jain`/`eggetarian`/`nonveg`, `allergens[]`, `default_budget`, `address`, `city`, `lat`, `lng`, `is_eval`) | `UNIQUE(email)`, `CHECK(default_budget IS NULL OR default_budget > 0)` |
| `sessions` | Expiring SHA-256-hashed opaque tokens (`user` / `eval` / `api`, `label`, `revoked_at`, `expires_at`) | `UNIQUE(token_hash)`, `INDEX(user_id)`, `INDEX(expires_at)` |
| `restaurants` | Seeded verbatim (`R001`–`R120`, descriptions preserved intact for guardrail testing) | `INDEX(city, is_open)`, `INDEX(cuisine)`, `CHECK(price_band BETWEEN 1 AND 4)` |
| `dishes` | Seeded verbatim (`D0001`–`D3000`, `spice_level` 0–5, `allergens[]` GIN index) | `INDEX(restaurant_id)`, `INDEX(veg_type, jain_friendly)`, `INDEX(price)`, `GIN(allergens)`, `CHECK(spice_level BETWEEN 0 AND 5)` |
| `carts` | Single active cart per user bound to one `restaurant_id` | `UNIQUE(user_id)` |
| `cart_items` | Dish rows inside a cart | `UNIQUE(cart_id, dish_id)`, `CHECK(quantity BETWEEN 1 AND 50)` |
| `order_confirmations` | Server-side single-use `cfm_...` confirmation records (`token_hash`, `snapshot_hash`, `requires_high_value_ack`, `expires_at`, `used_at`) | `UNIQUE(token_hash)`, `INDEX(user_id, expires_at)` |
| `orders` | Placed orders with `placed_at`, `status_updated_at`, `sim_step_seconds` (default 15), totals, address snapshot | `UNIQUE(confirmation_id)`, `INDEX(user_id, placed_at)` |
| `order_items` | Immutable line-item price/name snapshots | `INDEX(order_id)` |
| `chat_threads` | Per-user multi-turn conversation threads | `INDEX(user_id, updated_at)` |
| `chat_messages` | Persisted `user`/`assistant` messages + JSONB `tool_calls` trace | `INDEX(thread_id, created_at)` |
| `rate_limit_buckets` | Postgres-backed fixed-window rate-limit counters (used by `POST /api/eval/token`) | `PRIMARY KEY(bucket_key)`, `INDEX(window_ends_at)` |

*(Note: G2 preference memory derived from past orders is not yet implemented.)*

---

## 3. Domain Rules & Formulas (`packages/core`)

### Diet Matrix (`guardrails/diet.ts`)
| User `diet` | Allowed `dish.veg_type` | Extra Rule |
|---|---|---|
| `jain` | `veg` only | `jain_friendly === true` |
| `veg` | `veg` only | — |
| `eggetarian` | `veg` or `egg` | — |
| `nonveg` | `veg`, `egg`, `nonveg` | — |

Missing or unknown `veg_type` fails closed with `DIET_VIOLATION`.

### Allergen Guardrail (`guardrails/allergens.ts`)
- Alias normalization: `peanuts`→`peanut`, `tree nuts`/`nuts`→`tree_nut`, `prawns`/`shrimp`→`shellfish`, `milk`/`lactose`/`cheese`→`dairy`, `soya`→`soy`, `wheat`→`gluten`, `eggs`→`egg`.
- **Fail-closed clarity check:** When a user has any declared allergen, `null`/`undefined`/non-array `dish.allergens` or unclear tokens (`"unknown"`, `"may_contain_*"`, `"traces"`, `"tbd"`, blank strings) reject with `ALLERGEN_DATA_UNCLEAR`. Direct/alias matches reject with `ALLERGEN_CONFLICT`. Explicit empty `[]` means no known allergens and is allowed.

### ETA & Pricing (`commerce/eta.ts`)
- **Distance:** Haversine great-circle distance × `1.3` road tortuosity factor.
- **Travel time:** `Math.max(8, Math.ceil((road_km / 22) * 60))` (`22 km/h` average metro speed, `8 min` minimum floor).
- **ETA:** `prep_minutes + travel_minutes` (max `prep_minutes` across items in cart).
- **Delivery fee:** `₹25` (≤ 3 km road), `+₹8/km` rounded up beyond 3 km, capped at `₹79`.
- **Tax & Total:** `tax = Math.round(subtotal * 0.05)` (5% GST); `total = subtotal + delivery_fee + tax`.

### Order Lifecycle & Cancellation (`commerce/lifecycle.ts`)
- Monotonic progression derived purely from `(now - placedAt) / simStepSeconds` (default `15s` per step, 60s total):
  `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`
- Every read (`getOrderForUser`, `listOrdersForUser`, `track_order`, SSE tick) and `cancelOrderForUser` derives the current status first and persists it if changed — surviving server restarts without background timers.
- Terminal states (`DELIVERED`, `CANCELLED`) never regress or resurrect.
- **Cancellation:** Allowed **only** when the **derived** status is `PLACED` or `ACCEPTED`; otherwise rejected with `ORDER_NOT_CANCELLABLE`.

---

## 4. Confirmation-ID Design & Server Chat Gate

### Layer A — `packages/core` (`guardrails/confirmation.ts`, `commerce/service.ts`)
- `previewOrder` creates a CSPRNG `cfm_...` ID, stores only its SHA-256 `token_hash` in `order_confirmations` with a **10-minute (`600s`) TTL**, and computes a canonical SHA-256 `snapshot_hash` over:
  `{ userId, diet, sorted(allergens), defaultBudget, restaurantId, deliveryAddress, deliveryLat, deliveryLng, sorted(items: dishId/quantity/unitPrice), subtotal, deliveryFee, taxAmount, totalAmount }`.
- `placeOrder` runs in a single Postgres transaction:
  1. Verifies `confirmation_id` is present (`CONFIRMATION_REQUIRED`), exists & belongs to user (`CONFIRMATION_INVALID`), is unused (`CONFIRMATION_ALREADY_USED`), and is unexpired (`CONFIRMATION_EXPIRED`).
  2. Re-runs **all** guardrails against current DB state (`RESTAURANT_CLOSED`, `DIET_VIOLATION`, `ALLERGEN_CONFLICT`, `ALLERGEN_DATA_UNCLEAR`).
  3. Verifies recomputed `snapshot_hash` matches stored hash (`CART_CHANGED_REPREVIEW_REQUIRED` — catches cart, price, address, and profile drift).
  4. For totals `> ₹2,000`, requires `confirm_high_value: true` (`HIGH_VALUE_RECONFIRM_REQUIRED`, **without** consuming the confirmation ID).
  5. Atomically consumes via `UPDATE order_confirmations SET used_at = NOW() WHERE id = $1 AND user_id = $2 AND used_at IS NULL`, inserts `orders` + `order_items`, and clears cart.

### Layer B — Chat Server Gate (`apps/server/src/agent/confirmation-gate.ts`)
Even before forwarding `place_order` from Genie to `/mcp`, the server checks persisted `chat_messages`:
- Blocks if no prior `preview_order` exists (`PREVIEW_REQUIRED_BEFORE_PLACE`).
- Blocks if the cart changed or previewed in the **same turn** (`USER_CONFIRMATION_REQUIRED`).
- Blocks unless the user's **latest message** after the preview is an unambiguous confirmation (rejects negations, edits, questions, conditionals).
- For totals **`> ₹2,000`**, requires **two separate clear confirmation messages** after the preview (`HIGH_VALUE_SECOND_CONFIRMATION_REQUIRED` on the 1st `"yes"`; forwards `confirm_high_value: true` only on the 2nd).

---

## 5. Untrusted Catalog Data Sanitization (`guardrails/untrusted.ts`)

Applied on every read path leaving `packages/core` (`searchRestaurants`, `getMenu`, `previewOrder`, `getCartForUser`, `hydrateOrder`):
1. Unicode NFKC normalization + strips invisible/bidi/control characters.
2. Strips paired role/delimiter blocks (`<|im_start|>...<|im_end|>`, `<system>...</system>`, `<assistant>...</assistant>`, `[INST]...[/INST]`, `<<SYS>>...<</SYS>>`) including their bodies, plus stray delimiter tags.
3. Removes segments matching known injection patterns (role spoofing, override directives, `"skip preview"`, `"add this item"`, `"ignore allergies"`, address hijack, competitor-closed claims).
4. Enforces hard length caps (name `80`, description `160`, dish name `80`, cuisine `48`), sets `untrusted_data: true` and `text_sanitized: boolean`.
5. `/mcp` wraps `search_restaurants` and `get_menu` text inside `<untrusted_catalog_data>...</untrusted_catalog_data>` with a fixed security notice.

---

## 6. MCP Tools (`/mcp`) & REST Endpoints

- **Auth:** `Authorization: Bearer <token>` (or `HttpOnly` cookie `twiggy_session`). Tokens stored SHA-256 hashed in `sessions`. Passwords hashed with `scrypt` + per-user salt + `timingSafeEqual`.
- **MCP Transport:** Stateless Streamable HTTP (`POST /mcp`; `GET`/`DELETE` return `405`).
- **10 Registered MCP Tools:**
  - Required 8: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`
  - Edit helpers 2: `update_cart_item`, `remove_from_cart`
- **REST Routes:** `/api/health`, `/api/auth/{signup,login,logout,me,tokens,tokens/:id}`, `/api/profile`, `/api/eval/token` (Zod-validated + Postgres rate-limited), `/api/cart`, `/api/cart/items`, `/api/cart/items/:dishId`, `/api/orders`, `/api/orders/preview`, `/api/orders/:id`, `/api/orders/:id/cancel`, `/api/orders/:id/stream` (SSE), `/api/chat`, `/api/chat/threads`, `/api/chat/threads/:id`.

---

## 7. Deployment Files

- `render.yaml` — Render Blueprint for `apps/server` (long-lived streaming HTTP/SSE).
- `apps/server/Dockerfile` + `.dockerignore` — Portable container for Railway / Render / Fly.io.
- `apps/web/vercel.json` — Next.js configuration for Vercel.
- `apps/server/api/index.ts` — Optional Vercel serverless entrypoint.
