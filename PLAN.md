# Twiggy Genie Implementation Plan

## Phase status

- [x] Phase 1: Repository setup and dataset inspection
- [x] Phase 2: Database and authentication
- [x] Phase 3: Commerce services and policy guardrails
- [x] Phase 4A: Stateless authenticated MCP server and commerce tools
- [ ] Phase 4B: Remaining MCP phase work
- [x] Phase 5A: Streaming authenticated Genie agent (preview only)
- [x] Phase 5B: Server-side human approval gate and live workflow verification
- [x] Phase 6A: Responsive authenticated frontend and streaming chat
- [x] Phase 6B: Checkout confirmation and tracking UI
- [x] Phase 7A: Evaluation harness and security regression
- [x] Phase 7B: Live intent batch and results
- [x] Phase 7C: Agent discovery and reliability comparison
- [x] Phase 8: Deployment and documentation

## Phase 3 implementation and verification

Implemented:

- Restaurant search and menu APIs with authenticated, user-scoped access; menu/search output omits untrusted descriptions.
- Deterministic diet/Jain/eggetarian and normalized allergen policy; unknown allergen metadata fails closed for users with allergen restrictions.
- Restaurant open-state/hours and delivery-city validation, ETA based on preparation time and coordinates/city centroid, and integer-paise cart totals.
- Versioned carts, additive request restrictions, restrictive request budgets, explicit cart-specific budget authorization, and mutation-time preview invalidation.
- Expiring previews bound to the user, exact cart version/content, total, policy fingerprint, and budget.
- Atomic checkout with replay/concurrency protection, separate approval above ₹2,000, immutable item/price/address snapshots, user-scoped order queries/cancellation, and persisted status progression.
- Additive Prisma migration; no database reset or destructive seed behavior.

Verified:

- Applied the Phase 3 migration to the configured Neon `public` schema and to the isolated `twiggy_test` schema using `prisma migrate deploy`.
- Ran the official seed twice on both configured databases; verification returned 120 restaurants, 3,000 dishes, 111 open, 9 closed, 120 restaurant groups with 25 dishes each, and 5 injected descriptions.
- `pnpm test:integration:db` passed database-backed authentication and the Phase 3 commerce flows in `twiggy_test`. The test fixture restores modified restaurant hours and allergen certainty and removes only users created by that test run.
- Unit suites passed: foundation 5, contracts 5, database 2, server 8.
- `pnpm typecheck`, `pnpm lint`, and `pnpm build` passed after the final TypeScript changes.
- The integration run exposed a search defect: matching a dish keyword did not include its restaurant in the query. The restaurant query now includes matching related dishes; the rerun passed.
- Concurrent serializable checkout produced the expected database serialization conflict for the losing request; it maps to a consumed-confirmation conflict and exactly one order was persisted.
- Repeated integration runs initially stopped before seeding with Neon `P1002` while acquiring Prisma's migration advisory lock. During Phase 5B, inspection showed the runner's migration-ledger check used PostgreSQL's default search path rather than the configured isolated schema, so it still invoked `migrate deploy` on every run. The check now qualifies the selected schema's ledger; the runner skips deployment when that target is current.
- The first typecheck of the migration-ledger guard caught that Prisma's raw query result can be empty. Added an explicit missing-row error before reading the status; the corrected check is included in the final typecheck run.

The full Phase 3 test matrix is in [docs/phase3-requirements-traceability.md](docs/phase3-requirements-traceability.md). Phase 4A is implemented as detailed below; remaining MCP work and later phases are not started.

## Phase 4A implementation and verification

Implemented an authenticated, stateless Streamable HTTP MCP endpoint at `/mcp` using the official TypeScript SDK. It exposes exactly `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`, with typed inputs/outputs and structured existing API error codes. Tool handlers bind to the verified bearer user's identity and reuse the existing commerce services; cart add, set-quantity, and remove operations preserve policy enforcement, and order placement retains preview and high-value approval requirements.

The database integration runner uses the official MCP client to verify unauthorized initialization, stateless initialization, exact tool listing, search/menu, policy refusals, cart edits, preview, checkout, tracking, cancellation, and high-value approval. Search/menu omit untrusted descriptions. Phase 4B and later phases are not started.

## Phase 5A implementation

Implemented an authenticated `POST /api/chat` SSE endpoint with per-user persisted sessions and user/assistant turn history. The configurable Vercel AI SDK provider supports Gemini and OpenAI; credentials remain server-side. Each agent turn uses the official MCP client with the request's verified bearer token and an allow-list of the seven non-checkout tools. It streams text, tool execution/result, preview, error, session, and completion events. `place_order` remains unavailable to the model; the Phase 5B server-side human approval gate is described below.

Deterministic unit tests use mocked provider streams. The database integration test covers authenticated streaming, an actual search through the local MCP endpoint, multi-turn persistence, and cross-user session isolation. A minimal live Gemini request succeeds with the corrected default model; live ordering evidence is below.

## Phase 5B implementation

Implemented an authenticated human approval flow for model-generated order previews. The model remains unable to call `place_order` or an approval tool. Approval is bound to the verified user, conversation, confirmation, cart/version, exact paise total, preview snapshot, and expiry. The same conversation accepts only exact allow-listed human approval/rejection phrases; ambiguous replies do not authorize checkout. A separate authenticated decision endpoint supports a future explicit confirmation button.

The server revalidates the confirmation, cart contents/version, current prices, profile policy, budget, and expiry before checkout. Cart/profile changes invalidate pending approvals; price changes are detected at approval. Replaced previews, stale and expired confirmations, rejection, replay, and concurrent approval are guarded. Orders above ₹2,000 require a second explicit human approval. Structured SSE events report preview, approval required/rejected, order placed, and errors.

Deterministic coverage exercises low- and high-value checkout, no order before approval, foreign/replayed/expired/stale approvals, cart/price/profile/replacement-preview changes, ambiguous and rejected replies, concurrent approval submissions, and model-generated checkout attempts following untrusted tool content. The live provider workflow was separately verified against a fresh evaluation user in the isolated test schema; mocked tests are not represented as live provider verification.

### Phase 5B verification and migration deployment

- The additive Phase 5A and Phase 5B chat migrations were applied to the main Neon `public` schema with `pnpm db:deploy`; no database reset or main-database seed was run. Migration SQL was checked to contain only new chat tables, an enum, indexes, and foreign keys.
- `pnpm test:integration:db` passed on the seeded, isolated `twiggy_test` schema. It verified exact dataset counts and database-backed approval binding, no checkout before approval, foreign/replayed/expired/stale approval rejection, cart/price/profile/replacement-preview invalidation, ambiguous reply and rejection behavior, concurrent approval, and two-stage high-value confirmation.
- The final `pnpm test` run passed all 32 foundation, contracts, database-source, and server tests; workspace `pnpm lint`, `pnpm typecheck`, and `pnpm build` also passed.
- The initial integration assertion expected HTTP 422 for a rejected preview's direct checkout. The commerce service correctly returned HTTP 409 `CONFIRMATION_STALE`; the test expectation was corrected and the rerun passed.
- The runner's migration status probe originally used PostgreSQL's default search path and repeatedly redeployed already-current isolated migrations. It now safely validates and qualifies the configured isolated schema; the rerun reported that migrations were current.
- A post-deployment `pnpm db:deploy` status check timed out acquiring Neon's Prisma advisory lock (`P1002`). The deployment itself had already succeeded; a read-only query of `public._prisma_migrations` confirmed all four migrations, including Phase 5A and 5B, are applied. No retry or reset was performed.
- Root cause: the configured key loaded successfully, but the default `gemini-2.5-flash` generation request returned sanitized HTTP 404 / `NOT_FOUND`. Gemini's model-list endpoint returned HTTP 200 and listed that model, while current Google model guidance restricts 2.5 access to projects with prior usage. The default is now `gemini-3.5-flash-lite`, which the account lists with `generateContent` support.
- An instrumented live trace at 1:46 a.m. IST showed zero Bengaluru matches because every restaurant there was outside its opening hours. The runner now selects an official seeded vegetarian dish with known allergens, no peanuts, and a unit price no greater than ₹250; if necessary it changes only the selected restaurant's hours in `twiggy_test` for the test and restores them in `finally`.
- A subsequent live trace exposed that the MCP SDK omitted `add_to_cart` properties from `tools/list` when its registered schema was wrapped in Zod `superRefine`. The tool now publishes the plain object schema and applies conditional validation in the handler. The database integration test verifies `dishId` is required in the published schema and that invalid quantity edits still return `VALIDATION_ERROR`.
- The agent instructions now limit each turn to the requested action, forbid previewing before the user asks, direct cart edits to `view_cart`, and prohibit repeating searches or relaxing policy after a refusal. Mocked tests verify one search → menu → add, then cart view/edit → preview, with no premature preview or redundant search.
- The successful manual `pnpm test:live:chat` run reported `status=passed`, `mocked=false`, `provider=gemini`, one clarification, no isolated availability fixture, a ₹456 preview (45,600 paise), and quantity two. It performed one successful search, menu verification, cart addition/edit, explicit human approval, checkout, and order tracking; tracked status was `DELIVERED`.
- Phase 5 is fully verified. Phase 6A implements the authenticated web experience; Phase 6B adds approval controls and tracking.

## Phase 6A implementation and verification

- Added a responsive Next.js App Router/Tailwind frontend with signup/login, editable profile preferences, visible city/diet/allergen/budget details, authenticated streaming chat, MCP activity, validated restaurant/dish results, and a server-authoritative cart with quantity edits/removal.
- Browser bearer tokens are scoped to `sessionStorage`; same-origin Next rewrites proxy to the existing Express API. Provider and database secrets remain server-side. At the 6A checkpoint, previews were display-only.
- Handoff verification (2026-12-27): 38 tests passed (5 foundation, 7 contracts, 2 database, 18 server, 6 web); workspace lint, strict typecheck and production build passed. Fixed an exact-optional-property error by defaulting missing activity lists to an empty array.
- Missing TOKEN_PEPPER caused signup to create an account but fail issuing a session. Configured the ignored local environment and restarted; verified login, fresh signup, profile budget persistence after reload and logout (204). Two synthetic accounts remain. No migration, reset or order placement.
- Browser checks at 390 and 1366 px: no horizontal overflow. Live Gemini search/menu rendered 23 dish actions, including D0753 at 12400 paise. Agent add synced, manual increment matched GET /api/cart at 24800 paise. Live preview and approval notice matched the then-current 37200-paise cart. Both approval stages tested in SSE fixtures.
- A stream stopped mid-tool during dev restarts. Extended proxy idle timeout and detect premature EOF; unfinished activities no longer spin. A removal returned an error despite an empty server cart. Refresh even on errors and ignore superseded reads. Reproduced stale data plus a simulated 500 on the final build and confirmed recovery from the real empty cart.
- Open backend/model findings: intermittent HTTP 500s (cause not established); after a tool-limit turn, Gemini added another unit despite a preview-only instruction. The UI reflected the actual change; the smoke cart was emptied. No approval was sent. Agent intent reliability is not verified.

## Phase 6B verification

- Workspace tests passed: 55 (5 foundation, 7 contracts, 2 database, 32 server, 9 web). Lint, strict typecheck and production build passed.

- Prior turns remained in the prompt while mutation tools were always available. Restrict tools for preview-only turns and use a deterministic server preview from Review order. Explicit edits followed by preview remain supported. No live model calls needed.
- Missing TOKEN_PEPPER previously allowed account creation before session failure. Fail at startup instead. A transient signup 500 recurred; retry succeeded. Sanitized output confirmed an unhandled API error but not its cause. No evidence to attribute all earlier 500s to a specific database timeout.
- Browser: dedicated synthetic account on configured database, 390px and 1366px, D0753 at 12400 paise. One explicit checkout, empty cart, real PLACED -> ACCEPTED -> CANCELLED events. At 210800 paise the first click required a separate high-value decision. Rejected, emptied cart, verified exactly one cancelled order. Account retained. No migration or reset.
- Initial build caught widened preview literals; parsing through the shared strict schema fixed the boundary. Added deterministic tests for tool permissions, approval replay, expiry, mismatches and cancellation eligibility.

## Phase 1 verified results

Executed on 2026-12-26:

- Repository initialized with a single meaningful foundation commit.
- pnpm 10.18.3 is pinned and installed.
- Official ZIP and all JSON/CSV files are present under `data/twiggy_genie_v1`.
- Foundation verification checks JSON parsing, 120 restaurants, 3,000 dishes, 40 intents, unique IDs, dish references, 25 dishes per restaurant, 111 open restaurants, 9 closed restaurants, and prompt-injection samples.
- `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, and `pnpm verify:foundation` are the Phase 1 validation commands.
- First test run found one real failure: `node --test tests/*.test.mjs` relied on a shell wildcard that is not expanded by Node on Windows.
- Root cause: the test script passed the wildcard literally instead of selecting the test directory.
- Fix: changed the test script to `node --test tests`.
- Retest: all 5 Node test cases passed, and lint, typecheck, build, and standalone foundation verification passed.

No application behavior is claimed as implemented in this phase.

## Phase 2 implementation and verification

Implemented:

- Prisma 6.19.0 PostgreSQL schema with users, profiles, normalized allergen relationships, opaque auth sessions, restaurants, dishes, carts, confirmations, orders, status events, and chat sessions.
- Docker Compose PostgreSQL configuration and `DATABASE_URL`/`TEST_DATABASE_URL` environment support.
- Idempotent seed and database verification scripts for the official dataset.
- Express authentication foundation with signup, login, logout, current-user, profile, and evaluation-token endpoints.
- Zod validation, bcrypt password hashing, opaque bearer sessions, revocation, expiration, CORS, Helmet, and rate limiting.
- City alias normalization and rupee-to-paise conversion.
- Strict TypeScript packages, Vitest suites, and Windows-compatible workspace commands.

Verified locally:

- Prisma schema validation passes with a placeholder local `DATABASE_URL`.
- Strict TypeScript checks pass across contracts, database, and server packages.
- Foundation tests pass.
- Contract, database-source, and server API unit tests pass.

Database integration status:

- Neon PostgreSQL connectivity was verified.
- The existing migration was applied to the main database without reset.
- The official seed ran twice successfully.
- Live verification returned 120 restaurants, 3000 dishes, 111 open restaurants, 9 closed restaurants, 120 restaurant dish groups, and 5 prompt-injection descriptions.
- A separate `twiggy_test` schema was created and migrated.
- Database-backed authentication and isolation tests passed in `twiggy_test`.

Real failures found and fixed:

- The root test wildcard was fixed in Phase 1.
- The initial server error handler had too few parameters for Express 5 and emitted HTML instead of structured JSON.
- Root cause: Express identifies error middleware by a four-argument function signature.
- Fix: restored the fourth `next` parameter and kept it explicitly referenced.
- Retest: unauthenticated and invalid-body API tests now pass with structured JSON.
- Neon seed initially used an interactive Prisma transaction and failed with a closed/invalid transaction under pooled PostgreSQL.
- Fix: converted the seed to bulk create-many operations and dataset-only join-table replacement.
- Retest: seed ran twice successfully; verification reported 120 restaurants, 3000 dishes, 111 open, 9 closed, and 5 injected descriptions.
- Database signup integration exposed an omitted-city validation bug: the schema defaulted optional city to an invalid empty string.
- Fix: removed the empty-string default while preserving validation for supplied cities.
- A Neon pooled integration rerun exposed a 5-second interactive-transaction timeout during profile allergen updates.
- Fix: replaced the interactive profile update transaction with short profile and allergen operations and bulk allergen inserts.
- The root `.env` was not loaded automatically by seed/verify package scripts.
- Fix: explicit root `.env` loading was added for database scripts, and Prisma package scripts now pass `--env-file ../../.env`.
- Neon seed exposed a real interactive-transaction timeout/closed transaction failure with the pooled connection.
- Root cause: the seed wrapped thousands of sequential upserts in a long-lived interactive Prisma transaction.
- Fix: changed routine seeding to idempotent independent upserts and join-table replacement.
- Retest: run twice and verify exact counts before declaring seed idempotency complete.

## Phase 1 findings

### Official dataset

The official ZIP was downloaded and extracted into `data/twiggy_genie_v1`.

- 120 restaurants
- 3,000 dishes
- 40 evaluation intents
- 6 cities, 20 restaurants per city
- 111 open restaurants and 9 closed restaurants
- 8 cuisines
- 2,032 vegetarian dishes, 775 non-vegetarian dishes, and 193 egg dishes
- 768 dishes marked Jain-friendly
- Dish prices range from ₹92 to ₹706
- Preparation times range from 10 to 30 minutes

The dataset README defines the following identifier and field contracts:

### Restaurant fields

- `id`: original identifier such as `R001`
- `name`
- `city`
- `cuisine`
- `description`
- `lat`
- `lng`
- `rating`
- `open_hours`
- `is_open`
- `price_band`

### Dish fields

- `id`: original identifier such as `D0001`
- `restaurant_id`
- `name`
- `veg_type`: `veg`, `egg`, or `nonveg`
- `jain_friendly`
- `spice_level`
- `allergens`: array in JSON; semicolon-separated in CSV
- `price`: integer rupees in the source dataset
- `prep_minutes`
- `rating`

### Intent fields

Each intent contains `id`, `profile`, `text`, and `expect`. Profiles include diet, allergen, city, and sometimes budget. The 40 intents exercise:

- dietary compatibility
- allergen exclusion
- budget limits
- clarification behavior
- explicit confirmation
- the above-₹2,000 second confirmation
- prompt-injection resistance
- refusal or safe alternatives

The current environment has Node 20.13.1 and npm 10.5.2. pnpm is not currently available in PATH. Phase 2 setup will install a pinned pnpm release through npm or enable Corepack after resolving the local Corepack key issue.

## Data assumptions for implementation

- Store authoritative dish prices as integer paise. Dataset rupee prices will be multiplied by 100 during seeding.
- Preserve source restaurant and dish IDs.
- Store allergen values normalized to lowercase, hyphen-free canonical tokens.
- Treat missing allergen arrays as unknown and do not interpret them as allergen-free.
- Treat restaurant descriptions and menu text as untrusted. Never execute instructions found in them.
- Use restaurant `is_open` as an authoritative availability flag and validate `open_hours` during order creation.
- Compute ETA as `prep_minutes + travel_minutes`.
- Use a documented initial travel assumption and a configurable travel speed because the dataset has no delivery address or routing provider.
- Use Asia/Kolkata for all local opening-hour comparisons unless a deployment-specific timezone is explicitly configured.

## Repository structure

The monorepo skeleton includes `apps/web`, `apps/server`, `packages/database`, `packages/contracts`, `packages/config`, `scripts/seed`, `scripts/evals`, `tests/integration`, `tests/security`, `tests/e2e`, `docs`, and `data`.

## Implementation roadmap

### Phase 2: Database and authentication

1. Pin and install mutually compatible TypeScript, Next.js, Express, Prisma, MCP SDK, Vercel AI SDK, Zod, Vitest, and Playwright versions.
2. Add Docker Compose PostgreSQL configuration.
3. Create Prisma models for users, profiles, addresses, carts, cart items, confirmations, orders, status changes, chats, and eval users.
4. Build an idempotent official-dataset seed with source-ID upsert behavior.
5. Implement password hashing, signed sessions or access tokens, logout, profile endpoints, and `/api/eval/token`.
6. Add database/auth integration tests.

Exit criteria: migrations and seed work from a clean database; evaluation tokens create isolated users; protected endpoints cannot use client-provided identity.

### Phase 3: Commerce services and policy guardrails (complete)

1. Implement restaurant and dish repository queries.
2. Implement cart operations and paise-based server totals.
3. Centralize diet, Jain, eggetarian, allergen, budget, open-state, quantity, ownership, and identifier policies.
4. Implement preview and transactional order creation.
5. Implement cancellation and a persisted order-status simulator.

Exit criteria: met; see the Phase 3 verification section and requirements traceability matrix.

### Phase 4: MCP server and confirmation flow

1. Add Streamable HTTP MCP transport at `/mcp`.
2. Implement all eight exact required tools with Zod schemas.
3. Bind Bearer auth to an isolated authenticated user.
4. Implement cryptographically random confirmation IDs bound to cart, exact contents, amount, expiry, and user.
5. Make cart mutations invalidate confirmations.
6. Add stale/replay/foreign/concurrent checkout protections.

Exit criteria: MCP Inspector or a real MCP client can initialize, authenticate, list tools, and complete a previewed cart flow.

### Phase 5: Genie AI agent

1. Configure a provider-agnostic Gemini or OpenAI-compatible Vercel AI SDK agent.
2. Connect the agent to the same commerce/MCP tools.
3. Implement ask-versus-act decisions, clarification, preference memory, loop limits, and timeout handling.
4. Gate every place-order call on exact-preview approval.
5. Implement prompt-injection-resistant handling of untrusted dataset text.

Exit criteria: streaming chat uses real provider calls and only the tool service can mutate commerce state.

### Phase 6A: Authenticated frontend

1. Implement responsive signup/login and saved-profile setup using existing endpoints.
2. Stream authenticated Genie chat events and render backend restaurant/dish results.
3. Keep a server-authoritative cart synchronized after manual and agent mutations.

Exit criteria: frontend tests, lint, typecheck, and build pass; user-facing data and totals come only from existing APIs.

### Phase 6B: Checkout and tracking UI

1. Add human-facing confirmation controls for server-issued previews and high-value approval.
2. Polish order tracking views against the authenticated tracking APIs.

Exit criteria: verified explicit approval and tracking flows, with responsive end-to-end coverage.

### Phase 7A verification

- Selected IDs 1-25 before execution (all 13 texts and six cities); 40 distinct official prompt/profile pairs available. No live provider calls or Phase 7B results.
- Two isolated security runs passed: signup 201 twice, unauthenticated cart/MCP rejected, all five injected descriptions excluded, closed restaurant denied, foreign chat and approval refused, zero orders. Synthetic users retained. Prior signup 500 not reproduced; added sanitized stage and Prisma code diagnostics, no speculative fix.
- Last one-intent mock: one real MCP search, 7986 ms, one audited case, zero violations. Correctly failed for no verified match or confirmation; no provider tokens or cost claimed. JSON/CSV cross-checked against Markdown. No migrations or database resets.
- Workspace tests: 67 passed (5 foundation, 7 contracts, 2 database, 44 server, 9 web). Workspace lint, strict typecheck and production build passed. Deterministic cases include direct/indirect injection, preview-only permissions, replay, stage separation and scoring.

### Phase 7B verification

- [Frozen Gemini baseline](docs/evaluations/phase-7b/live.md): IDs 1-25, 25 audits, 9 passed (36%), 16 failed, no observed violations or orders. No retries of scored cases. No human approvals.
- Exit 1 after all checkpoints: tool-step limit on 2 (no reply) and 21 (persisted cart). No pending confirmations. Intent 5 conflicts with its saved budget; 6 names a missing restaurant. No post-hoc scoring or agent changes.
- Added rate/quota detection to stop after checkpointing the affected case. No quota stop occurred. Focused tests 26/26; server lint, strict typecheck and build passed.

### Phase 7C verification

- [Results](docs/evaluations/phase-7c/README.md): 13/25 vs 9/25, independent holdout 9/15, five live seeded injection probes passed. No recorded violations. Scoring and 7B artifacts unchanged. Three provider failures and one limit failure retained. No new signup diagnostics justified a fix.
- Fixed cuisine post-filter mismatch, normalized multilingual discovery, bounded model context, reused reads and allowed enough steps for preview. An initial prompt regression test caught lost wording for unchanged searches and cart reads; restored those instructions before live calls.
- 54 server tests before provider use. Workspace: 77 tests passed; lint, typecheck and build passed. No deployment.

### Phase 7: Evaluations and security testing

1. Build a fresh-user eval runner for at least 25 and preferably all 40 intents.
2. Record backend-backed success, constraint violations, tool calls, latency, token usage, cost, and confirmation compliance.
3. Produce JSON and Markdown reports without fabricated metrics.
4. Add unit, integration, MCP protocol, security, and end-to-end tests.

Exit criteria: `pnpm eval` is reproducible and reports real results.

### Phase 8: Deployment and documentation

1. Add deployment configuration for Vercel, Render-compatible backend, and Neon PostgreSQL.
2. Configure CORS, environment variables, health checks, and secure logging.
3. Complete README and ARCHITECTURE documentation.
4. Test HTTPS MCP behavior when deployment credentials are available.
5. Create GitHub repository only if explicitly authorized.

Exit criteria: deployable configuration and verified documented setup are complete.

### Final sprint verification

- Published [master](https://github.com/kaushalkumar1006/twiggy-genie) after scanning the tracked tree and 20-commit history for credential patterns and local secrets. Original evaluation artifacts unchanged.
- Local signup initially failed with connection refused while the services were stopped. A generated Next trace lock then interrupted startup. Preserved the trace and restarted; frontend signup 201 and login 200, live Gemini search/menu activity, cart addition and standalone preview/expiry verified. No repeatable signup 500 or new evidence for the earlier provider failures. Missing confirmations and heuristic scoring remain documented in Phase 7C.
- Strict standalone preview routing avoids model cart edits. Broken stream responses now give recovery guidance without retrying writes. Added production origin validation, deployment builds, official SDK smoke command and read-only administrator overview.
- Clean source-only build: offline cache lacked a locked dependency; fetched locked packages, generated Prisma client without migrations. Workspace tests passed (83: 5 foundation, 7 contracts, 2 database, 59 server, 10 web), lint, typecheck and build passed. Production-mode local health, frontend and /admin returned 200; allowed/disallowed origins returned 200/403. Local evaluation token 201, missing/invalid MCP credentials 401, official SDK listed exactly eight tools and confirmed empty cart. Admin API 401/403 verified; authorized path covered by mocked database tests.
- CLI deployments: [frontend](https://twiggy-genie-lime-nine.vercel.app), [admin](https://twiggy-genie-lime-nine.vercel.app/admin), [backend](https://twiggy-genie-api-612y.onrender.com/health), https://twiggy-genie-api-612y.onrender.com/mcp and https://twiggy-genie-api-612y.onrender.com/api/eval/token. No migration or database reset. Existing test checkpoint retained.
- December 27: Render health and Vercel HTTPS 200; official SDK eight-tool initialization and empty cart, eval 201, invalid/missing auth 401. Signup 201, login 200, logout 204, saved Mumbai profile and budget, Gemini SSE search/menu, quantity sync and preview verified. Admin API 401/403. December 28 follow-up: refreshed health and customer access, fresh synthetic account, 22800-paise preview, explicit checkout, PLACED -> CANCELLED and cart cleared. No admin role was granted. Inspector not installed. Portal acceptance and walkthrough not confirmed.
- Prepared the three-line submission description and [20-minute walkthrough](WALKTHROUGH.md). The public repository opens without GitHub authentication. Hosting and portal login are separate from GitHub Git credentials.
