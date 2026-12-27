import crypto from "node:crypto";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { config } from "dotenv";
import { isolatedUrl, root, select } from "./config.js";

export async function run() {
  const args = process.argv.slice(2).filter(arg => arg !== "--");
  const mode = args.find(arg => arg.startsWith("--mode="))?.slice(7) ?? "plan";
  const holdout = args.includes("--holdout");
  const count = Number(args.find(arg => arg.startsWith("--count="))?.slice(8) ?? (holdout ? 15 : mode === "mock" ? 1 : 25));
  if (args.some(arg => !/^--(mode=(plan|security|mock|live)|count=\d+|injection|improved|holdout|fixed-hours)$/.test(arg))) throw Error("Invalid arguments");
  if (holdout && count !== 15) throw Error("Holdout requires 15 records");
  const rows = holdout ? select(40).slice(25) : select(count);
  console.info(JSON.stringify({ mode, ids: rows.map(row => row.id), texts: new Set(rows.map(row => row.text)).size,
    cities: [...new Set(rows.map(row => row.profile.city))], expectations: [...new Set(rows.flatMap(row => Object.keys(row.expect)))] }));
  if (mode === "plan") return;
  config({ path: path.join(root, ".env"), quiet: true });
  process.env.DATABASE_URL = isolatedUrl(process.env.DATABASE_URL ?? "", process.env.TEST_DATABASE_URL);
  process.env.TOKEN_PEPPER = crypto.randomBytes(32).toString("hex");
  // Never forward database engine messages or provider exception bodies to the report.
  console.log = () => undefined;
  const logError = console.error;
  console.warn = () => undefined;
  console.error = (label: unknown, details: unknown) => {
    if (label === "Unhandled server error") logError(label, details);
    else logError("Evaluation diagnostic: suppressed raw error");
  };
  const { prisma } = await import("@twiggy/database");
  const { availabilityClock } = await import("../commerce/availability.js");
  const { createApp } = await import("../app.js");
  const { configuredGenieModel } = await import("../genie.js");
  const { security } = await import("./security.js");
  const fixture = args.includes("--fixed-hours") ? new Date("2026-01-01T07:30:00Z") : undefined;
  const scope = <T>(fn: () => T) => fixture ? availabilityClock.run(fixture, fn) : fn();
  const usage = new Map<string, { input: number; output: number }>();
  const model = mode === "live" ? configuredGenieModel() : null;
  const { mockModel } = await import("./mock.js");
  const app = createApp({ chat: {
    modelFactory: () => {
      if (mode === "mock") return mockModel();
      if (!model) throw Error("Live provider disabled");
      return model;
    },
    observeUsage: (userId, value) => { if (value) usage.set(userId, value); },
  } });
  const server = createServer((req,res) => scope(() => app(req,res)));
  try {
    const [restaurants, dishes] = await Promise.all([prisma.restaurant.count(), prisma.dish.count()]);
    if (restaurants !== 120 || dishes !== 3000) throw Error("Missing isolated seed");
    await prisma.chatOrderApproval.count();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No local endpoint");
    const origin = "http://127.0.0.1:" + address.port;
    process.env.MCP_URL = origin + "/mcp";
    if (mode === "security") return await scope(() => security(app, origin + "/mcp"));
    const { batch } = await import("./batch.js");
    if (mode === "live" && (!model || typeof model === "string")) throw Error("Provider metadata unavailable");
    const source = mode === "live" && model && typeof model !== "string"
      ? { mode: "live" as const, provider: model.provider, model: model.modelId }
      : { mode: "mock" as const, provider: "mock", model: "search-probe" };
    if (args.includes("--injection")) {
      if (!model || source.mode !== "live") throw Error("Live provider required");
      const { injectionProbe } = await import("./injection.js");
      return await scope(() => injectionProbe(app, origin, source.model, usage));
    }
    await scope(() => batch(app, origin, rows, fixture ? "13:00 IST" : "wall clock", source, userId => usage.get(userId) ?? null,
      holdout || args.includes("--improved") ? path.join(root, "eval-results", holdout ? "holdout" : "improved") : undefined));
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    console.info("Isolated run failed:", /^P\d{4}$/.test(code) ? code : "check prerequisites",
      error instanceof Error ? error.stack?.split("\n").find(line => line.includes("security.ts:"))?.match(/security.ts:\d+/)?.[0] ?? "" : "");
    throw error;
  } finally {
    server.close();
    await prisma.$disconnect();
  }
}
