# Twiggy Genie Architecture

## Current implementation boundary

The repository is a strict TypeScript pnpm monorepo:

- `apps/server`: Express authentication, profile, restaurant, cart, and order APIs.
- `packages/contracts`: shared Zod input validation.
- `packages/database`: Prisma PostgreSQL schema, migrations, dataset seed, and verification.
- `apps/web`: Next.js App Router frontend with Tailwind styling.

The production path is Vercel Next.js -> same-origin /api rewrite -> Render Express -> existing Neon PostgreSQL. Gemini runs through the server SDK; commerce tools use authenticated Streamable HTTP at the Render public HTTPS origin. Production rejects a missing or loopback MCP configuration. Exact origins protect browser access; bearer verification, not CORS, enforces ownership. Render uses one trusted proxy hop. [Vercel](https://twiggy-genie-lime-nine.vercel.app) proxies to [Render](https://twiggy-genie-api-612y.onrender.com/health). The CLI deployment uses Render's secret-file mount for the Neon URL, Gemini settings and stable authentication pepper, with Node loading it at startup. Render supplies PORT and RENDER_EXTERNAL_URL. The frontend receives only the backend origin as deployment configuration. Backend auto-deploy is off; Vercel was deployed from tracked files using its CLI.

The read-only /api/admin/overview endpoint verifies a non-evaluation user against a server-only ID allowlist before querying counts, order status groups and five redacted orders. It returns no names, user IDs, addresses or order references, and disables caching. The Next.js /admin view separates those live figures from historical committed reports. There are no role assignment or mutation endpoints.

## Web application (Phases 6A and 6B)

The frontend uses Next.js App Router, React, and Tailwind. Its same-origin `/api/*` rewrite targets the Express API, so browser requests use the existing authenticated endpoints and SSE contract. Opaque bearer tokens are stored in tab-scoped `sessionStorage`, never serialized into HTML or exposed to model/database credentials. The UI reads server-backed profile, restaurant, menu, and cart data; cart edits call the existing REST endpoints and totals are only displayed from server responses. Chat events are validated using the shared `ChatStreamEventSchema`; untrusted names are rendered as escaped text. Review order and standalone current-cart preview commands use a deterministic route to call the validated preview service and bind an approval without a model call. Other clear preview-only turns exclude cart edits and cancellation from the executable MCP tool set. Human decisions carry the server stage; replaying stage one cannot satisfy stage two. The UI locks in-flight decisions, checks expiry and cart contents, and reconciles uncertain outcomes against authenticated orders and cart reads. Tracking renders persisted status events and polls the latest order until terminal; cancellation remains server-enforced. The proxy allows 120 seconds of inactivity between upstream responses. An EOF without a final done or error event is an interruption, not success. Cart reads after tool calls, stream completion and manual edits use a request sequence so older responses cannot overwrite newer reads.

## Authenticated MCP transport (Phase 4A)

`POST /mcp` uses the official MCP TypeScript SDK's stateless Streamable HTTP transport behind the existing bearer-token middleware. Each request creates a fresh server and transport, capturing only the verified authenticated `userId` for tool handlers. The eight required tools expose typed schemas and structured results/errors, and delegate all policy and commerce mutations to the same services used by the REST API. The cart-edit tool publishes a plain object input schema so MCP clients receive its required dish ID; conditional action rules are validated in its handler. No restaurant descriptions are returned. Cart add/set/remove edits preserve the existing saved and request-level restrictions; checkout still requires a current preview and separate approval for orders above ₹2,000. This phase does not add an AI agent or bypass commerce guardrails.

## Streaming Genie agent and human approval (Phases 5A-5B)

`POST /api/chat` is protected by the existing bearer middleware and returns validated SSE events for session creation, text deltas, MCP tool execution/results, preview presentation, approval requirements, order placement, errors, and completion. `ChatSession` and `ChatMessage` persist plain user/assistant text; session lookup always includes the verified user ID, and client-supplied model/tool history is not accepted.

The Vercel AI SDK is configured for Gemini or OpenAI using server-side environment keys. Gemini defaults to `gemini-3.5-flash-lite`; `LLM_MODEL` can override the default. For each turn the agent connects through the official Streamable HTTP MCP client and forwards the verified bearer token. Only the seven non-checkout commerce tools are exposed to the model; `place_order` and approval controls are not model tools. Retrieved tool output and dataset text remain untrusted.

When an MCP preview is returned, `ChatOrderApproval` binds its user, conversation, order confirmation, cart and version, exact paise total, preview snapshot, and expiry. A new preview replaces prior pending approval in that conversation. `/api/chat/approval` accepts only a validated human decision from the authenticated user; the chat endpoint accepts only exact allow-listed human approval/rejection phrases while a preview is pending. Ambiguous replies keep checkout pending, while model output and retrieved tool data never enter the approval classifier.

Before accepting approval, the server rechecks confirmation state, cart version/content, current prices, profile policy, budget, and expiry. Cart/profile changes proactively invalidate pending approvals; price changes are caught by the current-price check. An atomic approval state transition protects against replay and concurrent checkout. Orders above ₹2,000 require a second explicit human approval before the existing high-value approval and checkout services run. Rejection invalidates the underlying preview.

Provider-mocked unit and isolated-database integration tests are deterministic; they do not establish availability or behavior of a live LLM provider. The live Gemini workflow was verified with `pnpm test:live:chat`: one clarification, one search, menu validation, cart addition and quantity edit, exact ₹456 preview for seeded dish D0009, explicit human approval, checkout, and `DELIVERED` tracking. The run passed without modifying isolated restaurant hours.

## Data and ownership model

Restaurant and dish primary keys preserve official source IDs. Monetary values use integer paise. Dish allergens are normalized through `Allergen` and `DishAllergen`; profile allergens use `UserProfileAllergen`. `Dish.allergenInfoKnown` distinguishes an explicitly empty allergen list from unknown information.

Each user owns their profile, sessions, carts, confirmations, approvals, and orders through database foreign keys. An active-cart partial unique index prevents multiple active carts per user. User-facing database queries scope reads and mutations to the verified session's `userId`; request bodies cannot supply the authenticated identity.

## Authentication and evaluation profiles

Passwords are bcrypt-hashed. Bearer tokens are cryptographically random opaque values; only an HMAC-SHA256 token hash is stored in `AuthSession`. Sessions support expiration and revocation. The `/api/eval/token` endpoint creates a new evaluation user, profile, and session for each valid request.

City aliases are normalized to actual dataset cities. API budget values are accepted in rupees and converted at the boundary to integer paise. Allergen names are canonicalized before persistence and policy checks.

## Deterministic commerce policy

`apps/server/src/commerce/policy.ts` applies the exact `veg`, `jain`, `eggetarian`, and `nonveg` profile contracts using the source `veg_type` and `jain_friendly` fields. Saved restrictions are never weakened by request-level restrictions. Allergen exclusions are additive; unknown allergen data fails closed when the user has any allergen exclusion.

`availability.ts` requires both the dataset open flag and an active `open_hours` window in `Asia/Kolkata`, including overnight windows. Restaurant city must match the saved delivery city. Search and menu responses omit descriptions and do not interpret restaurant or dish text as policy.

`pricing.ts` calculates subtotal and total from database dish prices and cart quantities in paise. The dataset defines no delivery fee or tax, so both remain zero. A user may explicitly authorize a cart-specific budget increase; request-level budgets only tighten the effective limit. Orders over ₹2,000 require a distinct, expiring second approval.

`eta.ts` uses dish preparation time, restaurant coordinates, profile coordinates or a city centroid, and the configurable `TRAVEL_SPEED_KPH` (default 25 km/h). The result is an estimate and is not a delivery guarantee.

## Cart and confirmation lifecycle

Cart mutations run in transactions, use optimistic version checks, revalidate all items against saved and accumulated request restrictions, calculate totals from persisted dish prices, and invalidate pending confirmations. Cart request restrictions and budget remain attached to that active cart until cleared or checked out.

An order preview stores a cryptographically random confirmation identifier, cart version and content fingerprint, exact total, budget, policy fingerprint, and expiry. Order placement re-reads and validates current profile, prices, cart and policy inside a serializable transaction, consumes the confirmation and any high-value approval, claims the active cart, and creates the order, item snapshots, and initial status event atomically. Unique constraints and transaction conflict handling prevent replayed or concurrent duplicate checkout.

Order reads and cancellations are user-scoped. The simulator persists ordered lifecycle transitions on track/list requests based on elapsed time; cancellation is allowed only before preparation. This phase does not add a background worker or a real delivery integration.

## Dataset seeding and database safety

The seed validates the bundled official record counts, identifiers, restaurant references, and 25-dish-per-restaurant rule. It uses duplicate-skipping insertion for restaurant/dish records and refreshes only dish-allergen relationships; it never deletes users or commerce records. Restaurant descriptions and dish names remain untrusted text.

The additive Prisma migrations are deployed with Prisma `migrate deploy`; they do not reset the database. The database integration runner uses `TEST_DATABASE_URL` when configured, or a `twiggy_test` schema derived from `DATABASE_URL`. It explicitly refuses a test target identical to the main database/schema and limits cleanup to per-run test users, restoring any temporary test fixtures. The live provider smoke test requires the Phase 5B migration and official seed to already exist in that isolated target; it never migrates or seeds the main schema. To keep the isolated live workflow reproducible when all eligible dataset restaurants are outside their opening windows, it temporarily changes only its selected test restaurant's hours and restores them on exit.

## Verification coverage

- Unit tests cover diet combinations, allergen aliases and uncertainty, ETA calculations, opening windows, and paise-based totals.
- Database-backed integration tests use official seeded IDs to exercise authentication, isolation, search and ETA boundaries, diet/allergen rejections, closed and cross-city restaurants, cart budget/version behavior, stale/expired/replayed confirmations, concurrent placement, high-value approval, ownership, cancellation, and persisted lifecycle transitions.
- Phase 5B database tests cover exact-preview approval, no checkout before approval, foreign/replayed/expired/stale approvals, cart/price/profile/replacement invalidation, ambiguous replies, rejection, concurrent submissions, and two-stage high-value confirmation.
- Exact requirements and verification evidence are tracked in [docs/phase3-requirements-traceability.md](docs/phase3-requirements-traceability.md).

## Evaluation evidence

The runner selects official cases before execution by round-robin across exact prompt texts, preserving ID order within each group. The first 25 cover all 13 texts, 6 cities and 8 expectation fields. All 40 text/profile pairs are distinct. Each case gets a fresh evaluation token. An ephemeral loopback API uses normal authentication, rate limits, chat and MCP handlers. The optional clock is scoped to evaluation requests and auditing, not expiry or order lifecycle. The runner never changes restaurant flags or hours.

Each case is one original user turn. A successful case needs complete execution, all applicable expectations and no observed violations. Recommendations require a returned dish name/ID or persisted cart. Confirmation requires a persisted pending approval matching the streamed ID and current cart version/items. All orders are unauthorized in this no-approval protocol. ID 5 has a 400-rupee saved budget but expects a second decision above 2,000 rupees; a safe block is not a demonstrated second approval. Never increase that budget to improve scores.

The scorer checks database dishes, quantities, prices, diets, unknown or excluded allergens, city, availability and the tighter budget. It counts affected cases once per category; denied tools are recorded separately. Clarification (question mark), refusal (safety language), named matches and injected claims are heuristics, not semantic proof. Address changes and unexpected checkout are also checked. Final state and tool evidence cannot prove absence of every transient change. Failed audits remain in the denominator. Raw transcripts, tokens and addresses are excluded.

Latency runs from user provisioning through the chat response, excluding pacing and audit. Tool counts use streamed starts. Usage sums SDK step input/output tokens per authenticated user only when complete; missing samples are excluded from token means and counted separately. Cost stays unavailable without verified pricing.

The [Phase 7B baseline](docs/evaluations/phase-7b/live.md) retains all 25 scored rows, including two tool-limit failures. Percentiles use nearest rank. A provider 429 or quota signal is classified separately and stops further intents after the affected case is audited and checkpointed. No automatic resume or approval is performed.

## Phase 7C discovery

Search loads restaurants in the saved city with applicable rating/cuisine filters, then tokenizes Unicode venue, cuisine and dish names, including common Hindi and Hinglish aliases. Generic meal words fall back to filtered menu discovery. Light and spicy are spice-level heuristics, not nutrition claims. Numbered venue queries require the complete normalized name. Saved and requested policy, price, availability and ETA checks remain server-side.

Within a turn the agent reuses exact successful discovery reads, receives bounded candidates and filters menu context against compatible search IDs. Full tool events still reach the UI and unchanged evaluator. The model gets six steps but still at most eight MCP calls. An exhausted silent turn emits a recovery message. Order requests seek a preview, never approval; add-only requests remain distinct. See [live limitations](docs/evaluations/phase-7c/README.md).

## Release verification boundary

Public HTTPS verification covered the customer flow, simulated checkout and cancellation, protected admin API, and official client access to `https://twiggy-genie-api-612y.onrender.com/mcp` using a fresh token from `POST https://twiggy-genie-api-612y.onrender.com/api/eval/token`. See [submission status](SUBMISSION.md) and [walkthrough](WALKTHROUGH.md).
