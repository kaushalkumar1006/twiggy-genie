# Requirements-to-Tests Traceability

| Requirement | Implementation target | Planned verification |
|---|---|---|
| Four diet values and eval token isolation | Auth/eval service | Integration tests for diet validation and fresh eval users |
| Password and session security | Auth service | Unit and integration tests |
| Restaurant and dish search | Commerce repository/API | Integration tests against seeded official data |
| Server-calculated paise totals | Cart/pricing service | Unit tests for quantities, fees, and taxes |
| Closed restaurant orders rejected | Policy and order transaction | Integration test using closed IDs |
| Allergen and diet enforcement | Central policy service | Unit/security tests for peanut, dairy, Jain, egg, and missing-allergen cases |
| Exact required MCP tools | MCP server | MCP protocol and client tests |
| User/cart confirmation binding | Confirmation service | Replay, stale, foreign-user, and cart-change tests |
| Atomic checkout and retry safety | Order transaction | Concurrent checkout test |
| >₹2,000 second approval | Agent and confirmation service | Eval and backend tests |
| Streaming real LLM agent | Agent service | Provider integration test and Playwright streaming test |
| Prompt-injection resistance | Agent and tool boundaries | Security tests with injected restaurant descriptions |
| Live cart and final preview | Frontend | Playwright cart and approval test |
| 25-40 intent evaluation | Eval runner | JSON and Markdown reports with backend assertions |
| Public HTTPS `/mcp` | Backend deployment | Deployed protocol smoke test |
