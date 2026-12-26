# Twiggy Genie Architecture

## Current Phase 2 boundaries

The repository is organized as a TypeScript pnpm monorepo:

- `apps/server`: Express HTTP API and future MCP endpoint.
- `packages/database`: Prisma schema, migrations, seed, and database verification.
- `packages/contracts`: Zod request and response contracts.
- `apps/web`: reserved for the future Next.js frontend.

## Database design

Prisma is the single database client for PostgreSQL and Neon. Restaurant and dish IDs are preserved from the official dataset. Monetary values are stored as integer paise.

Core ownership relationships are:

- `User` owns profiles, auth sessions, carts, confirmations, orders, and chat sessions.
- `UserProfile` owns normalized allergen relationships.
- `Restaurant` owns dishes and can be associated with carts and orders.
- `Cart` belongs to one user and has a version field for future confirmation invalidation.
- `OrderConfirmation` is intended to bind a preview to user, cart, cart version, exact content hash, total, and expiry.
- `OrderStatusEvent` records the future order lifecycle.

## Authentication lifecycle

Passwords are hashed with bcrypt. Bearer tokens are cryptographically random opaque tokens. Only an HMAC-SHA256 token hash is stored in `AuthSession`; the raw token exists only in the API response and caller.

Every request derives user identity from the verified `AuthSession`. The API never accepts a user ID as a substitute for authentication.

Sessions have expiry and revocation timestamps. Logout updates the matching session as revoked.

## Evaluation isolation

`POST /api/eval/token` creates a fresh evaluation `User` and profile for every successful request. Each call creates a fresh opaque session. Evaluation users are isolated by normal user foreign keys and authentication middleware.

City aliases such as Bangalore, Bombay, Madras, and New Delhi map only to official dataset cities.

## Dataset seeding

Routine seeding is idempotent and preserves original IDs. It bulk inserts missing restaurants and dishes, replaces dish-allergen join rows, and does not delete users or commerce records. Restaurant descriptions are stored as untrusted text and are never interpreted as instructions.

## Test database isolation

Database integration tests use the `twiggy_test` PostgreSQL schema derived from `DATABASE_URL`. The test script applies no destructive reset to the main database. Test users and eval users are cleaned up only in the test schema.
