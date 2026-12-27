import assert from "node:assert/strict";
import { createGenieMcpClient } from "./genie.js";

let stage = "origin";
async function smoke() {
  const url = new URL(process.argv[2] ?? "http://localhost:4000");
  assert(url.protocol === "https:" || ["localhost", "127.0.0.1"].includes(url.hostname));
  assert(!url.username && !url.password && url.pathname === "/" && !url.search && !url.hash);
  const endpoint = url.origin + "/mcp";
  stage = "health";
  assert.equal((await fetch(url.origin + "/health")).status, 200);
  stage = "unauthorized MCP";
  for (const token of ["", "invalid"]) {
    const response = await fetch(endpoint, { method: "POST", redirect: "error",
      headers: token ? { Authorization: "Bearer " + token } : {} });
    assert.equal(response.status, 401);
  }
  stage = "evaluation token";
  const response = await fetch(url.origin + "/api/eval/token", { method: "POST", redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: ["peanut"] }) });
  assert.equal(response.status, 201);
  const { token } = await response.json() as { token: unknown };
  assert(typeof token === "string" && token);
  const authorization = "Bearer " + token;
  const client = createGenieMcpClient(endpoint, authorization);
  try {
    stage = "initialization";
    await client.connect();
    stage = "tool list";
    const names = (await client.listTools()).tools.map(t => t.name).sort();
    assert.deepEqual(names, ["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order",
      "search_restaurants", "track_order", "view_cart"]);
    stage = "cart isolation";
    const result = await client.callTool({ name: "view_cart", arguments: {} });
    assert("structuredContent" in result && result.structuredContent?.ok === true);
    assert.deepEqual(result.structuredContent.result, { cart: null });
    console.info("PASS: health, missing/invalid bearer 401, eval token 201, MCP initialized, empty cart", names);
  } finally {
    await client.close();
    const revoked = await fetch(url.origin + "/api/auth/logout", { method: "POST", headers: { Authorization: authorization } });
    assert.equal(revoked.status, 204);
  }
}
smoke().catch(() => { console.error("Smoke failed at", stage); process.exitCode = 1; });