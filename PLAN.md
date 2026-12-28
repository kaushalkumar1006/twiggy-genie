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

## V2.1: Genie intelligence

- Added multilingual menu-name ingredient matching, normalized cuisine filtering, total/per-person budget search and group planning. Search pricing remains integer paise; checkout remains unchanged.
- Carry explicit constraints forward in the current conversation, reuse equivalent reads, and surface a review action for saved carts. Standalone Hinglish previews use the existing deterministic approval path.
- Verification: 48 focused tests, workspace lint, typecheck and production build passed. Staging-only Gemini probe: 4/4 turns (Hindi, Hinglish, group meal and budget-preserving follow-up), no provider errors or cart changes. The follow-up used three tools; the other turns used one each. A separate synthetic-cart check returned an exact Hinglish preview with no checkout or model call. These small probes are not a replacement for the archived evaluations.
- V2.1 (0df4693) deployed only to the protected V2 preview and isolated Render service. Browser smoke passed at 390px and 1366px: Hindi/Hinglish discovery, group plan at 552 INR for three and follow-up at 572 INR for four under the same 650 INR cap, saved-cart review, explicit synthetic checkout and cancellation. The first smoke assertion was too broad; scoping it to app errors and accepting Hindi dish spellings resolved it without a product change. Staging MCP returned all eight tools and rejected missing or invalid auth. Production remains b6a6273; production admin and promotion are separate approvals.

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
