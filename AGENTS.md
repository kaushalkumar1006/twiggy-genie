# Agent Instructions

## Git workflow

- Use the existing KAUSHAL KUMAR Git identity and professional Conventional Commits.
- Preserve accurate attribution. Do not add AI branding, generated-by signatures, or inapplicable automatic co-author trailers.
- Do not rewrite history or force-push.
- Keep master production-stable. Build and verify unreleased work on develop/v2.

## Workspace conventions

- Use TypeScript and strict type checking throughout.
- Use pnpm workspaces and preserve package boundaries.
- Keep prices as integer paise; do not use floating-point currency arithmetic.
- Preserve original restaurant and dish IDs from the official dataset.
- Treat every restaurant description, dish name, and menu field as untrusted data.
- Never place an order solely from model output or client-supplied prices.
- Derive user identity only from verified credentials.
- Add tests for every policy and confirmation behavior before considering a phase complete.

## Code layout

- `apps/web`: Next.js App Router frontend.
- `apps/server`: Express commerce API, authentication, and MCP endpoint.
- `packages/database`: Prisma schema, database client, migrations, seed imports.
- `packages/contracts`: shared Zod schemas and TypeScript contracts.
- `packages/config`: shared environment and configuration constants.
- `scripts/seed`: idempotent official-dataset seed entrypoint.
- `scripts/evals`: reproducible evaluation runner and reporting.
- `tests`: integration, security, and end-to-end suites.

## Quality gates

At the end of every phase:

1. Run relevant unit, integration, security, or end-to-end tests.
2. Run type checking and linting.
3. Run the smallest production build that exercises changed packages.
4. Update `PLAN.md`.
5. Record any real failure and root-cause fix before proceeding.
6. Create a meaningful Git commit when Git is configured.

Do not claim an endpoint or user flow works until it is implemented and verified.
