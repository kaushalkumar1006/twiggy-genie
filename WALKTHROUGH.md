# Twiggy Genie | 20-minute walkthrough

[Customer app](https://twiggy-genie-lime-nine.vercel.app) | [API health](https://twiggy-genie-api-612y.onrender.com/health) | [Admin](https://twiggy-genie-lime-nine.vercel.app/admin)

- Backend: https://twiggy-genie-api-612y.onrender.com
- Streamable HTTP MCP: `https://twiggy-genie-api-612y.onrender.com/mcp` (authenticated client, not a browser page)
- Evaluation token: `POST https://twiggy-genie-api-612y.onrender.com/api/eval/token` with a JSON profile

The free Render instance can take time to wake up. Check health first. Use a city with open restaurants; availability follows India time.

## Before the interview

Use the [India AI Open portal](https://acciojob.com/aiopen) to confirm the submission was accepted and find the interview link. The [rules](https://acciojob.com/aiopen/rules) describe a single attempt. Have the public repo, customer app, [architecture](ARCHITECTURE.md), [results](docs/evaluations/phase-7c/README.md) and redacted MCP smoke output ready. Test links signed out first. Never share a terminal containing secrets, the hosting settings, request headers, database URLs or session storage.

The AI may ask questions rather than follow a presentation. Use these as talking points. Say which demonstrations are live and which are recorded test evidence. Do not describe local results as public verification.

| Minutes | Demonstration | What to explain |
|---|---|---|
| 0-2 | Problem and solution | Food ordering needs safe decisions, not just persuasive text. Gemini understands a request; deterministic services enforce ownership, availability, diet, allergens, budgets and checkout. Explain how you used coding assistants and how tests and live failures guided changes. |
| 2-4 | Signup and profile | Create a dedicated demo account with a supported city, vegetarian diet, peanut exclusion and an affordable budget. Edit the budget and reload to show persistence. Do not show passwords. |
| 4-7 | Discovery and MCP | Ask: "Find a vegetarian dinner within my budget. Check the menu and recommend one option without adding it." Point out actual tool activity, matching restaurants, dish IDs in the tool contract and current prices. Only use real available results. |
| 7-9 | Cart and constraints | Add one compatible dish; change quantity. Show the server total. Explain that saved limits cannot be loosened by the model, unknown allergens fail closed when excluded, and prices are integer paise. If the kitchen is closed, demonstrate the refusal rather than changing hours. |
| 9-12 | Human decision and lifecycle | Review the current cart, reject once and request another preview. Explain expiry, stale previews, replay protection and the distinct second confirmation above INR 2,000. With a synthetic account and explicit permission only, approve once, show the actual order reference and timeline. Cancellation is available only before preparation. Delivery is simulated. |
| 12-14 | Remote MCP | Trace Next.js to Express, Gemini to the official MCP client, and authenticated Streamable HTTP to Neon-backed services. Show the verified public eight-tool SDK result. The remote protocol supports placement but the model cannot call checkout or grant approval. |
| 14-16 | Security and admin | Show /admin using an already authorized account or demonstrate denial. Explain the server-side ID allowlist, read-only aggregates, no customer identifiers and separate historical benchmarks. Describe five seeded injection probes: descriptions excluded, no monitored leak or mutation, not a guarantee for all attacks. |
| 16-19 | Evidence and tradeoffs | Baseline 9/25 (36%), revised 13/25 (52%), separate holdout 9/15 (60%). Mean latency rose from 7.97 to 11.45 seconds and calls from 1.44 to 2.40. Zero observed violations, not perfect safety. Discuss three stream failures, one tool-limit failure, incomplete previews, heuristic scoring, the conflicting budget and absent venue. No estimated cost without a verified tariff. |
| 19-20 | Repository and deployment | Show [source](https://github.com/kaushalkumar1006/twiggy-genie), [submission status](SUBMISSION.md), deployment configuration and actual verified links. Explain one change you would make next: diagnose incomplete turns without replaying mutations. |

## If a live check fails

- Check the API health endpoint. A healthy process alone does not prove the database, model or MCP works.
- If a stream ends mid-action, reload the cart and latest order before retrying. Never approve a stale preview.
- If signup fails after creating an account, try sign-in with that account. Do not claim a cause for the intermittent HTTP 500 without a trace.
- Use the [archived evidence](docs/evaluations/phase-7c/README.md) if a provider is unavailable. Do not invent a successful run.
