# Twiggy Genie roadmap

## v2: flagship experience
- Preserve verified production at local tag `production/v1`; release only after review. Development is on `develop/v2`.
- Refine customer navigation, discovery, chat, cart and checkout without changing order or approval policy.
- Use the existing server-side administrator allowlist. Verify a named non-evaluation account in staging before provisioning production access.
- No verified new critical auth or streaming regression was identified in this scope; existing recovery and authorization remain in place.

Verification: 83 workspace tests passed, plus the new focused admin capability test. Lint, strict typecheck and production build passed. No deploy or evaluation rerun.

## Next phase
- Deploy a v2 preview without changing master. Verify responsive checkout and the nominated admin account with isolated test data before promotion.
- Improve stream observability and retry guidance only against reproducible failures.
- Leave payments, GPS, voice and delivery portals out of scope.

## Evidence
- [Production baseline and verification](README.md#production-verification)
- [Architecture and guardrails](ARCHITECTURE.md)
- [Evaluation results and limitations](docs/evaluations/phase-7c/README.md)
- Historical phase plan retained at `production/v1`.
