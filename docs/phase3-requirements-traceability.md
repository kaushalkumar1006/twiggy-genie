# Phase 3 Requirements Traceability

| Requirement | Implementation | Verification evidence |
|---|---|---|
| Preserve official IDs and seed without duplicate records | `packages/database/prisma/seed.ts` | `pnpm db:seed` run twice in `public` and `twiggy_test`; `pnpm db:verify` reports 120 restaurants, 3,000 dishes, 111 open, 9 closed, 120 complete restaurant groups, and 5 preserved injected descriptions |
| Strict restaurant/dish search and menu output | `apps/server/src/commerce/service.ts`, `apps/server/src/app.ts` | `pnpm test:integration:db` searches actual dish `D0151`, rejects unavailable `R013`, checks ETA boundary, and confirms description fields are omitted |
| Deterministic diet/Jain/eggetarian and allergen checks | `apps/server/src/commerce/policy.ts` | Unit tests in `apps/server/src/commerce/commerce.test.ts`; integration checks egg `D0159`, peanut `D0156`, non-Jain `D0157`, request-level restrictions, and unknown allergen data |
| Enforce open hours, city, and cart restaurant consistency | `apps/server/src/commerce/availability.ts`, `apps/server/src/commerce/service.ts` | Unit tests cover hours/overnight windows; integration checks closed `D0301`, cross-city addition, and conflicting restaurant `D0005` |
| Server-authoritative paise prices, budgets, and ETA | `apps/server/src/commerce/pricing.ts`, `apps/server/src/commerce/eta.ts`, `apps/server/src/commerce/service.ts` | Unit tests cover paise totals, no undocumented fees, budgets, ETA; integration checks exact preview totals, search ETA limits, quantity and budget rejection |
| Cart ownership, versioning, and mutation invalidation | `apps/server/src/commerce/service.ts` | Integration checks isolated users' carts, unchanged cart after rejected mutations, revalidation of existing items after a new request restriction, and stale confirmation after cart update |
| Expiring confirmation bound to user/cart/policy/total and displayed ETA | `apps/server/src/commerce/service.ts`, `apps/server/src/commerce/orders.ts` | Integration checks missing, stale, expired, foreign-user, and replayed confirmations, plus profile, price, and preparation-time/ETA changes after preview |
| Concurrent checkout creates one order only | `apps/server/src/commerce/orders.ts` | Integration starts two placement requests with the same preview and verifies one success and one persisted order |
| Additional approval for orders above ₹2,000 | `apps/server/src/commerce/orders.ts`, `packages/contracts/src/index.ts` | Integration checks high-value preview, rejects normal confirmation alone, and completes checkout only after the separate approval |
| Authenticated ownership, cancellation, and order lifecycle | `apps/server/src/commerce/orders.ts`, `apps/server/src/app.ts` | Integration rejects cross-user order reads, checks early cancellation/idempotent repeat and rejects delivered-order cancellation, then verifies persisted `PLACED` → `DELIVERED` events |
| Apply schema safely without resetting main data | `packages/database/prisma/migrations/20261226211500_phase3_commerce/migration.sql`, `apps/server/src/database-integration.ts` | `pnpm db:deploy` applied additively to Neon `public` and `twiggy_test`; integration runner guards against targeting the main schema |
| Keep Phase 4+ out of scope | `apps/server/src/app.ts` | No MCP transport, LLM agent, or frontend flow added in this phase |

## Executed quality gates

- `pnpm db:generate` — passed.
- Prisma generation validated the current schema with the configured workspace environment.
- `pnpm test:integration:db` — passed against the isolated `twiggy_test` schema.
- `pnpm db:seed` twice, then `pnpm db:verify` — passed on Neon `public`.
- `pnpm test` — passed (5 foundation, 5 contract, 2 database, 8 server tests).
- `pnpm lint` — passed.
- `pnpm typecheck` — passed.
- `pnpm build` — passed, including `pnpm verify:foundation`.

An initial integration run found restaurant keyword filtering searched restaurant names/cuisine but not matching dish names. The query was corrected to include related matching dishes, and the isolated integration run passed on rerun.

Repeat runs initially hit Neon Prisma `P1002` because the integration runner attempted advisory-locking migration deployment even when the test schema was current. The runner now checks `_prisma_migrations` and deploys only when pending; the rerun passed.
