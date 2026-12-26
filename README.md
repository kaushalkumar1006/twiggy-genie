# Twiggy Genie

Twiggy Genie is a production-oriented AI food ordering platform. Users will be able to search restaurants, create carts, preview exact bills, and place confirmed orders through a Next.js web application or an authenticated external MCP client.

This repository is currently in **Phase 1: repository setup and official-dataset inspection**.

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
