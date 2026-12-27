# Twiggy Genie | India AI Open, Round 2

Twiggy Genie is a conversational food-ordering app for English, Hindi and Hinglish. Gemini uses authenticated MCP tools to discover dishes and prepare carts. The server enforces dietary, allergen, availability and spending constraints. Checkout requires an exact preview and explicit human approval; orders above INR 2,000 require a second decision. Tracking uses a persisted simulated delivery lifecycle.

## Submission fields

- Project: Twiggy Genie
- Repository: https://github.com/kaushalkumar1006/twiggy-genie
- Live link: pending public deployment. Do not submit a local address.
- Three-line description:

> Discover real food in English, Hindi or Hinglish with Gemini and eight authenticated MCP tools.<br>
> Server-side checks enforce diet, allergens, availability and budget before human-approved checkout.<br>
> Follow simulated delivery events and inspect reproducible evaluation evidence covering 40 official records.

[20-minute walkthrough](WALKTHROUGH.md) | [Round 2 portal](https://acciojob.com/aiopen)

## Links

| Deliverable | Status or location |
|---|---|
| Public source | https://github.com/kaushalkumar1006/twiggy-genie |
| Verified application revision | [41b2a6d63f756b046b5ca552f61ace397712250d](https://github.com/kaushalkumar1006/twiggy-genie/commit/41b2a6d63f756b046b5ca552f61ace397712250d) |
| Final repository revision | [Current master commit](https://github.com/kaushalkumar1006/twiggy-genie/commits/master/) |
| Public frontend | Pending Vercel authentication and HTTPS verification |
| Backend | Pending Render authentication and HTTPS verification |
| Remote MCP | Pending Render origin + /mcp (Streamable HTTP) |
| Evaluation credentials | Pending Render origin + /api/eval/token (POST) |
| Architecture | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Setup, environment, deployment and demo | [README.md](README.md) |

## Measured evidence

| Cohort | Passed | Mean latency | Evidence |
|---|---:|---:|---|
| Original 25 | 9/25 (36%) | 7.97 s | [Report](docs/evaluations/phase-7b/live.md) / [JSON](docs/evaluations/phase-7b/live.json) |
| Same 25 after reliability work | 13/25 (52%) | 11.45 s | [Report](docs/evaluations/phase-7c/improved.md) / [JSON](docs/evaluations/phase-7c/improved.json) |
| Separate 15 holdout | 9/15 (60%) | 10.44 s | [Report](docs/evaluations/phase-7c/holdout.md) / [JSON](docs/evaluations/phase-7c/holdout.json) |

[Comparison, methodology and limitations](docs/evaluations/phase-7c/README.md) | [Five seeded injection probes](docs/evaluations/phase-7c/injection.json)

The 40 improved and holdout cases were database-audited at fixed availability with no human approvals. Zero observed violations is not a general safety guarantee. Holdout prompts reuse templates. Three provider failures, a tool limit and incomplete confirmations remain in the improved results. Intent 5 conflicts with the saved budget; Intent 6 names an absent venue. Mean latency increased from 7.97 to 11.45 seconds. The intermittent signup HTTP 500 has not been reliably reproduced or attributed; separate local connection-refused incidents were resolved by restoring the services. No release-time rescore or unsupported cost estimate.

## Verification checklist

- [x] Public GitHub repository checked while signed out. No local environment file included.
- [x] Clean installation, Prisma generation, 83 automated tests, lint, typecheck and production build. Existing Neon data preserved.
- [x] Local frontend signup, login, logout, real Gemini search and menu activity, cart and preview expiry. Prior checkout, cancellation and high-value evidence in [PLAN.md](PLAN.md).
- [x] Local production-mode health, frontend and CORS checks. Local admin API returned 401/403; authorized read tested with mocks.
- [x] Official SDK locally initialized Streamable HTTP, listed exactly eight tools and verified an empty cart with a fresh evaluation token. Missing/invalid bearer requests returned 401. MCP Inspector not installed locally.
- [ ] Deploy free Render service and Vercel frontend, set server secrets and exact origins, and replace pending links with verified URLs.
- [ ] Verify public HTTPS health, signup/login/logout, persistent profile, Gemini streaming, MCP, real menu, cart, confirmation, tracking, cancellation and admin restrictions from a private browser.
- [ ] Submit GitHub and working live link through the Round 2 portal. Complete the required 20-minute AI walkthrough.
