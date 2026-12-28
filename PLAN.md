# Twiggy Genie roadmap

## v2: flagship experience
- Preserve verified production at local tag `production/v1`; release only after review. Development is on `develop/v2`.
- Refine customer navigation, discovery, chat, cart and checkout without changing order or approval policy.
- Use the existing server-side administrator allowlist. Verify a named non-evaluation account in staging before provisioning production access.
- No verified new critical auth or streaming regression was identified in this scope; existing recovery and authorization remain in place.

Verification: 83 workspace tests passed, plus the new focused admin capability test. Lint, strict typecheck and production build passed. No deploy or evaluation rerun.

## Preview verification

- [Protected Vercel preview](https://twiggy-genie-v2-preview.vercel.app) at 7ec7470 uses a separate [Render API](https://twiggy-genie-v2-api.onrender.com/health), Neon twiggy_test schema and separate auth pepper. Production was not changed.
- Edge smoke passed at 390px and 1366px: image, navigation, Genie tools, cart, preview, synthetic approval, tracking and cancellation. Staging MCP smoke passed; ordinary user admin access returned 403. The nominated staging administrator was verified in the live UI. Counts matched the database (84 users, 120 restaurants, 3,000 dishes, 3 orders); navigation worked at 390px and 1366px. The temporary smoke access entry was revoked.

## Next phase
- Production promoted at b6a6273 after approval. Both deployments became live; the frontend, food image, API health and anonymous admin 401 checks passed. The production database, credentials and admin allowlist were not changed.
- Improve stream observability and retry guidance only against reproducible failures.
- Leave payments, GPS, voice and delivery portals out of scope.

## Rollback
- Production V1 rollback targets: Render dep-dcokr3fb9u1s73f8e93g and Vercel dpl_GpuYNNQsJeqxx4EoSHHkTqEdzx7U. Roll back deployments without rewriting Git history.

## Evidence
- [Production baseline and verification](README.md#production-verification)
- [Architecture and guardrails](ARCHITECTURE.md)
- [Evaluation results and limitations](docs/evaluations/phase-7c/README.md)
- Historical phase plan retained at `production/v1`.
