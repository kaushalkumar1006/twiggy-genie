# Twiggy Genie

Twiggy Genie is a production-oriented AI food ordering platform. Users will be able to search restaurants, create carts, preview exact bills, and place confirmed orders through a Next.js web application or an authenticated external MCP client.

The repository has completed the Phase 1 foundation and implemented the Phase 2 database and authentication foundation.

## Phase 2 local setup

Start PostgreSQL with Docker Compose:

```powers
docker compose up -d postgres
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm db:verify
```

For Neon or another hosted PostgreSQL provider, set `DATABASE_URL` in `.env` or the deployment environment. Do not commit credentials.

## Authentication endpoint examples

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

The response contains a fresh opaque bearer token. Every call creates a separate evaluation user and profile. The city alias `Bangalore` is persisted as the dataset city `Bengaluru`. Supported city aliases include Mumbai/Bombay, Chennai/Madras, Bengaluru/Bangalore, Delhi/New Delhi, Hyderabad, and Pune.

Use the returned token as `Authorization: Bearer <token>`.

## Phase 2 verification commands

```powers
pnpm db:generate
pnpm db:deploy
pnpm db:seed
pnpm db:verify
pnpm test:integration:db
```

`db:seed` can run repeatedly; it uses bulk duplicate-skipping inserts for dataset records and replaces only dish-allergen join rows. It does not delete users, carts, orders, or sessions.

Database-backed authentication tests run in the isolated PostgreSQL schema `twiggy_test`, derived from `DATABASE_URL`. A separate Neon database or direct connection URL is not required for the current schema-isolated test setup. To use a separate test database instead, set `TEST_DATABASE_URL` to its URL and ensure the test database URL is never committed.

Verified against the configured Neon database:

- Existing migration applied successfully.
- Seed ran twice successfully.
- Database verification: 120 restaurants, 3,000 dishes, 111 open, 9 closed, 120 complete restaurant groups, and 5 prompt-injection descriptions preserved.
- Isolated test schema migration and authentication integration passed.

## Official dataset

The official dataset is included in `data/twiggy_genie_v1`:

- 120 restaurants
- 3,000 dishes
- 40 evaluation intents
- 111 open restaurants
- 9 closed restaurants
- Cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, and Pune

Original `R001`-style restaurant IDs and `D0001`-style dish IDs are preserved. Restaurant and menu text is untrusted input.

## Phase 1 setup

Requirements:

- Node.js 20.13 or newer
- pnpm 10
- Docker for later local PostgreSQL setup

Install pnpm:

```powers
npm install --global pnpm@10.18.3
```

Install the monorepo dependencies after package manifests are added in Phase 2:

```powers
pnpm install
```

## Phase 1 verification

The foundation is dependency-free and can be verified with Node 20:

```powers
pnpm test
pnpm lint
pnpm typecheck
pnpm build
pnpm verify:foundation
```

These checks parse the official JSON, validate record counts and identifiers, verify restaurant references, confirm open/closed counts, and verify that prompt-injection samples are preserved as data.

## Dataset seed

The official dataset will be seeded with an idempotent script during Phase 2. The seed input is:

```text
data/twiggy_genie_v1/restaurants.json
data/twiggy_genie_v1/dishes.json
```

## Project documents

- [PLAN.md](PLAN.md)
- [AGENTS.md](AGENTS.md)
- [Requirements traceability](docs/requirements-traceability.md)
- [Dataset README](data/twiggy_genie_v1/README.md)

Detailed setup, MCP usage, evaluation commands, deployment instructions, and verified results will be completed as implementation phases finish.
