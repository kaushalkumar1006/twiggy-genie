# Twiggy Genie

Twiggy Genie is a production-oriented AI food ordering platform. The Express API supports authenticated restaurant/menu search, policy-checked carts, exact order previews, human-approved checkout, persisted order tracking, an authenticated stateless MCP endpoint, and the streaming Genie chat API. The Next.js frontend provides authenticated profiles, live Genie chat, restaurant results, and a synchronized cart.

[Public repository](https://github.com/kaushalkumar1006/twiggy-genie) | [Architecture](ARCHITECTURE.md) | [Live evaluation evidence](docs/evaluations/phase-7c/README.md)

[Customer app](https://twiggy-genie-lime-nine.vercel.app) | [API health](https://twiggy-genie-api-612y.onrender.com/health) | [Admin](https://twiggy-genie-lime-nine.vercel.app/admin)

- Backend: https://twiggy-genie-api-612y.onrender.com
- Streamable HTTP MCP: `https://twiggy-genie-api-612y.onrender.com/mcp` (authenticated client, not a browser page)
- Evaluation token: `POST https://twiggy-genie-api-612y.onrender.com/api/eval/token` with a JSON profile

The free Render instance can take time to wake up. Check health first. Use a city with open restaurants; availability follows India time.

## Production verification

The deployed frontend and remote API were exercised over HTTPS. A synthetic account completed signup, logout, login and profile restoration. One real Gemini stream displayed restaurant and menu tool activity. Cart edits, an exact preview, explicit approval, tracking and eligible cancellation were verified. The official SDK connected to the public endpoint and listed all eight tools. Admin access returned 401 without a session and 403 for a customer. No production admin account was provisioned for the smoke test.

Run the remote check: `pnpm --filter @twiggy/server exec tsx src/smoke-mcp.ts https://twiggy-genie-api-612y.onrender.com`.

## Deploy without changing Neon

1. [Create a Render Blueprint](https://dashboard.render.com/blueprints/new) from this repository, branch master, using [render.yaml](render.yaml). Reuse an existing service if available. Select only the free instance. Set DATABASE_URL to the existing Neon connection, GOOGLE_GENERATIVE_AI_API_KEY and the existing stable TOKEN_PEPPER as secrets. Set WEB_ORIGIN to the exact HTTPS Vercel origin when known; for first boot without a frontend use https://example.invalid to deny browser access, then replace it. Do not copy the local MCP_URL. Render supplies PORT and RENDER_EXTERNAL_URL; the server derives its public /mcp address. Elsewhere set MCP_URL explicitly to the public HTTPS endpoint. Verify GET /health. No migration or seed command is part of deployment.
2. [Import the project on Vercel](https://vercel.com/new) as Next.js with root **apps/web**. Enable access to files outside the root (contracts and evaluation summaries); use the checked-in [build settings](apps/web/vercel.json). Set only TWIGGY_API_URL to the Render HTTPS origin without a trailing path. Redeploy after changing this build-time variable. Do not put database or provider credentials on the frontend.
3. Set Render WEB_ORIGIN to the actual Vercel production origin, redeploy, and verify in a private browser. Allow-list additional exact HTTPS origins separated by commas only if needed. Ensure production is publicly accessible without hosting login.
4. Run `pnpm --filter @twiggy/server exec tsx src/smoke-mcp.ts <HTTPS-API-ORIGIN>` from the repository root with installed dependencies and built contracts. It checks health, missing/invalid credentials, creates an evaluation account, initializes the official SDK, asserts the eight tools and empty cart, and logs out. Never paste tokens into repository files or screenshots.

The backend uses LLM_PROVIDER=gemini and LLM_MODEL=gemini-3.5-flash-lite; OPENAI_API_KEY is only for an explicitly selected OpenAI provider. SESSION_TTL_HOURS is optional. For read-only /admin access, use a trusted existing ordinary account, verify its immutable user ID via the authenticated /api/auth/me response and set ADMIN_USER_IDS on the server only. It is a comma-separated allowlist, empty by default. Sign in again to refresh the Admin navigation link, or open /admin in the same tab. Evaluation accounts cannot be administrators. Keep production unchanged while validating the allowlist on the v2 environment; never grant privileges by email, browser state or a client request.

## Demo

Sign up, set city, diet, allergens and budget, and ask for a compatible dish. Inspect visible MCP activity and compare real results. Add one item, change its quantity, and select **Review order** or type **Preview my cart**. Reject or explicitly approve the exact current preview; above INR 2,000 a second human decision is mandatory. Follow the persisted timeline and cancel only before preparation. After any interrupted response, inspect the cart and latest order before retrying. Never rely on assistant text as a receipt.

The latest measured results remain 36% baseline, 52% improved and 60% holdout. No measured safety violations; incomplete previews, stream failures, a tool limit and heuristic scoring remain limitations. Mean latency increased from 7.97 to 11.45 seconds. An intermittent signup HTTP 500 remains unexplained; later signup checks succeeded. No new full evaluation was run for deployment.

## Local setup

Use Node 22 and pnpm 10.18.3. Install with `pnpm install --frozen-lockfile`, copy `.env.example` to `.env` only if missing, configure the variables below and run `pnpm db:generate`. For an already provisioned Neon database skip the following block. For a new local database only:

```powers
docker compose up -d postgres
pnpm db:generate
pnpm db:deploy
pnpm db:seed
pnpm db:verify
```

For Neon or another hosted PostgreSQL provider, set `DATABASE_URL` in `.env` or the deployment environment. Do not commit credentials.

Set `DATABASE_URL` in `.env` for local PostgreSQL or Neon. Keep credentials out of source control. Use `TEST_DATABASE_URL` for a dedicated integration-test database when available; otherwise the database integration runner uses the isolated `twiggy_test` schema and refuses to run against the main schema.

### Run the web application

Copy `.env.example` to `.env` and configure the backend database, a stable random server-only `TOKEN_PEPPER` (required for signup and login), and the server-side LLM provider key. On an already provisioned database, skip migration and seed steps. If signup previously failed after account creation because the pepper was missing, restart the API with it configured and sign in instead of registering again. Install dependencies and start the Express API and Next.js app together:

```powershell
pnpm install
pnpm dev
```

Open `http://localhost:3000`; the API listens on port 4000 and the Next.js same-origin `/api` rewrite proxies authenticated requests to it. Set `TWIGGY_API_URL` in the Next.js process only when the API runs at a different origin. Browser bearer tokens are kept in tab-scoped `sessionStorage` and sent only to the same-origin API routes; provider/database secrets are never included in frontend bundles. Signup, login, and profile edits use the existing API contracts.

## Evaluation token endpoint

Evaluation token:

```bash
curl -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'
```

Windows PowerShell:

```powers
$body = @{
  diet = "veg"
  allergens = @("peanuts")
  city = "Bangalore"
  budget = 500
} | ConvertTo-Json

Invoke-RestMethod -Method Post `
  -Uri "http://localhost:4000/api/eval/token" `
  -ContentType "application/json" `
  -Body $body
```

Every successful request creates a fresh isolated evaluation user and profile. The city alias `Bangalore` is persisted as the dataset city `Bengaluru`. Supported aliases include Mumbai/Bombay, Chennai/Madras, Bengaluru/Bangalore, Delhi/New Delhi, Hyderabad, and Pune. Use the returned opaque token as `Authorization: Bearer <token>`.

## Commerce API

```powers
GET    /api/restaurants
GET    /api/restaurants/:restaurantId/menu
GET    /api/cart
POST   /api/cart/items
PATCH  /api/cart/items/:dishId
DELETE /api/cart/items/:dishId
DELETE /api/cart
POST   /api/cart/budget-override
POST   /api/orders/preview
POST   /api/orders/high-value-approval
POST   /api/orders/place
GET    /api/orders
GET    /api/orders/:orderId
POST   /api/orders/:orderId/cancel
```

All commerce routes require a valid bearer token. User identity is taken only from the authenticated session. Restaurant descriptions and menu text are not exposed as instructions or used as policy. Saved and request-level dietary/allergen restrictions are combined, allergen uncertainty fails closed for users with allergies, and all price totals are calculated server-side in integer paise.

Checkout requires a current preview confirmation. Cart, price, profile, policy, or preparation-time/ETA changes invalidate the preview. Orders above ₹2,000 require a separate explicit approval step. Fees and taxes remain zero because the official dataset does not define them. The order simulator persists status transitions when orders are listed or tracked; ETA is an estimate based on dataset prep time, coordinates/city centroid, and the configurable `TRAVEL_SPEED_KPH` (default 25).

## MCP tools

Connect a Streamable HTTP client to the backend origin plus `/mcp` (local: `http://localhost:4000/mcp`). Set `Authorization: Bearer <token>` on every request using the token returned by `POST /api/eval/token`. Initialize the session, list tools and call `view_cart` to check the fresh user. Treat all credentials as secrets.

The official MCP TypeScript SDK serves stateless Streamable HTTP at `POST /mcp`. Authenticate with a bearer token from signup/login or `/api/eval/token`. The endpoint exposes `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. Tools use the same authenticated identity and commerce services as the REST API; placement requires a fresh preview ID and orders above ₹2,000 require the existing additional approval.

## Genie chat and human approval (Phase 5)

`POST /api/chat` accepts `{ "message": "...", "sessionId": "optional-existing-session-id" }` and requires the same bearer token as the commerce APIs. It returns Server-Sent Events for session, text, MCP tool execution/results, preview, approval requirements, order placement, errors, and completion. Session history is stored per authenticated user; a session belonging to another user is not accessible.

Configure `LLM_PROVIDER` as `gemini` (default) or `openai`, optionally set `LLM_MODEL`, and provide the server-side `GOOGLE_GENERATIVE_AI_API_KEY` or `OPENAI_API_KEY`. The Gemini default model is `gemini-3.5-flash-lite`; `LLM_MODEL` can override it. `MCP_URL` defaults to `http://127.0.0.1:4000/mcp`. The model can call the seven non-checkout MCP tools but cannot call `place_order` or approve a preview. After the exact preview, approve or reject it through `POST /api/chat/approval` using `{ "sessionId": "...", "confirmationId": "...", "decision": "approve" }` (or `"reject"`). A natural-language explicit approval in the same authenticated conversation is also accepted. The server revalidates the user, conversation, preview, cart version, prices, profile policy, total, and expiry before checkout. Orders above ₹2,000 require a second explicit human approval. Echo the returned `stage` on each decision; omitted stages default to `order`, never `high_value`.

Cart, profile, price, or replacement-preview changes invalidate pending approvals. Approval is single-use and concurrent submissions cannot create duplicate orders. The additive Phase 5A/5B chat migrations have been applied to the configured Neon `public` schema without reset.

`pnpm test:live:chat` runs with a fresh evaluation user in the isolated `twiggy_test` schema, removes only that user, and requires an already migrated, seeded isolated database plus a provider API key. It never falls back to the main schema. The runner chooses an official vegetarian dish with known allergens, no peanuts, and a unit price at or below ₹250. If the restaurant's original hours are closed at test time, only its hours in the isolated test schema are temporarily set to `00:00-23:59` and restored before exit; this does not represent live restaurant availability.

Phase 5 live verification is complete: `pnpm test:live:chat` returned `status=passed`, `mocked=false`, `provider=gemini`, one clarification, and `isolatedAvailabilityFixture=false`. For seeded dish D0009 (₹228 each), the workflow searched once, verified its menu, added it, changed quantity to two, showed the exact ₹456 preview (45,600 paise), obtained explicit approval, checked out, and tracked the order to `DELIVERED`. This is live-provider evidence, distinct from deterministic mocked tests.

## Phase 6A/6B web experience

The responsive Next.js App Router app supports signup/login, editing saved profile preferences, streaming authenticated chat with visible MCP activity, server-returned restaurant/dish results, and an authoritative cart with quantity edits/removal. Select **Review order** in the cart, verify quantities and total, then reject or confirm. Above INR 2,000 a separate second confirmation is required. Request another preview after edits or expiry. The latest order timeline refreshes from the server until delivery or cancellation. Cancellation is available only while placed or accepted. The stream parser validates each event against the shared Zod contract.

## Phase 7C agent reliability

[Comparison and separate evidence](docs/evaluations/phase-7c/README.md): 13/25 (52%) on the frozen selection, 9/15 on the holdout, 5/5 live filtering probes. Higher latency and token use; no observed safety violations. These commands incur live provider usage and write separate local results, not the archived reports.

```powershell
pnpm eval --mode=live --improved --count=25 --fixed-hours
pnpm eval --mode=live --injection --fixed-hours
pnpm eval --mode=live --holdout --fixed-hours
```

## Phase 7B live baseline

[Report](docs/evaluations/phase-7b/live.md) | [JSON](docs/evaluations/phase-7b/live.json) | [CSV](docs/evaluations/phase-7b/live.csv)

Gemini 3.5 Flash-Lite, 25 sequential official cases at fixed 13:00 IST: 9 passed, 16 failed (36% success). All 25 were audited. No orders or observed violations; no pending confirmations either. Two tool-limit errors produced exit 1 after completion. Live injection exposure was inconclusive. Cost unavailable. The archived reports retain the original per-case scores.

## Phase 7A evaluation

Run from the repository root after building contracts and database. The plan needs no credentials. Other modes require the existing migrated and seeded PostgreSQL `twiggy_test` schema. The runner derives it from DATABASE_URL or accepts TEST_DATABASE_URL explicitly targeting that schema. It does not migrate, seed, reset or delete users.

```powershell
pnpm eval
pnpm eval --mode=security --fixed-hours
pnpm eval --mode=mock --count=1 --fixed-hours
# Live rerun: calls the configured provider, incurs usage
pnpm eval --mode=live --count=25 --fixed-hours
```

Count is 1-40. Fixed hours evaluate availability at 13:00 IST without editing records; omit for actual hours. Mock mode exercises authenticated search without generating an answer: a failed intent is expected. Security mode is a separate deterministic integration check. Live mode uses the chat provider configuration above. No mode sends human approvals.

Each batch checkpoints JSON, CSV and Markdown under `eval-results/<mode>.*` after each case, replacing that mode's previous output. Archive prior runs before repeating. Provider rate/quota errors stop the batch after the affected checkpoint; there is no automatic resume. Inspect success rate and audit coverage, not just exit status: infrastructure errors and observed violations set a nonzero exit; unmet expectations are reported separately. See [scoring](ARCHITECTURE.md#evaluation-evidence) for limitations.

## Verification

```powers
pnpm db:generate
pnpm db:deploy
pnpm db:seed
pnpm db:verify
pnpm test:integration:db
pnpm test:live:chat
pnpm test
pnpm lint
pnpm typecheck
pnpm build
```

The database integration suite exercises mocked chat streaming and approval against the real local MCP HTTP endpoint. It uses the isolated test schema, never the main database. The live chat command is separate because it contacts the configured LLM provider and can consume provider quota.

`db:seed` is repeatable and never deletes users or commerce data. It uses duplicate-skipping inserts for source records and refreshes only source dish-allergen relationships.

Verified against the configured Neon database after the Phase 3 migration: the additive migration applied without reset; the seed ran twice; verification returned 120 restaurants, 3,000 dishes, 111 open, 9 closed, 120 complete restaurant groups, and all 5 injected descriptions. The isolated database integration suite passed authentication, ownership, restaurant/menu search, ETA boundaries, diet/allergen guards, cart budgets, stale/concurrent checkout, high-value approval, expiration, cancellation, and lifecycle checks.

## Official dataset

The official dataset is included in `data/twiggy_genie_v1`:

- 120 restaurants
- 3,000 dishes
- 40 evaluation intents
- 111 open restaurants
- 9 closed restaurants
- Cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, and Pune

Original `R001`-style restaurant IDs and `D0001`-style dish IDs are preserved. Restaurant and menu text is untrusted input.

## Foundation setup

Requirements:

- Node.js 20.13 or newer
- pnpm 10
- Docker for local PostgreSQL

Install pnpm:

```powers
npm install --global pnpm@10.18.3
```

Install monorepo dependencies:

```powers
pnpm install
```

## Foundation verification

The dataset foundation checks run on Node 20; workspace tests and TypeScript packages require installed pnpm dependencies:

```powers
pnpm test
pnpm lint
pnpm typecheck
pnpm build
pnpm verify:foundation
```

These checks parse the official JSON, validate record counts and identifiers, verify restaurant references, confirm open/closed counts, and verify that prompt-injection samples are preserved as data.

The official dataset seed input is:

```text
data/twiggy_genie_v1/restaurants.json
data/twiggy_genie_v1/dishes.json
```

## Project documents

- [PLAN.md](PLAN.md)
- [AGENTS.md](AGENTS.md)
- [Requirements traceability](docs/requirements-traceability.md)
- [Phase 3 requirements traceability](docs/phase3-requirements-traceability.md)
- [Dataset README](data/twiggy_genie_v1/README.md)
