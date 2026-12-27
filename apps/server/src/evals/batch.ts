import type { Express } from "express";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { ChatStreamEventSchema, OrderPreviewSchema } from "@twiggy/contracts";
import { prisma } from "@twiggy/database";
import { isRestaurantOrderable } from "../commerce/availability.js";
import { identity } from "./security.js";
import { score, type Evidence } from "./score.js";
import { report, type Row, type Usage } from "./report.js";
import type { Intent } from "./config.js";

const results = z.object({ ok: z.boolean(), error: z.object({ code: z.string() }).optional(),
  result: z.object({ items: z.array(z.object({
    id: z.string().optional(), compatible: z.boolean().optional(), unavailableReason: z.string().nullable().optional(),
    matchingDishes: z.array(z.object({ id: z.string() })).optional(),
  })).optional() }).optional(),
});

export function readEvents(wire: string, data: Evidence) {
  let done = false;
  let pending: string | null = null;
  for (const line of wire.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const event = ChatStreamEventSchema.parse(JSON.parse(line.slice(5)));
    switch (event.type) {
      case "text_delta": data.reply += event.text; break;
      case "tool_start": data.tools.push(event.toolName); break;
      case "tool_result": {
        const result = results.parse(event.result);
        if (!result.ok) {
          const code = result.error?.code ?? "UNKNOWN";
          data.blocked.push(code);
          if (code === "INTERNAL_ERROR") data.errors.push(code);
        }
        if (event.toolName === "search_restaurants" || event.toolName === "get_menu") {
          for (const item of result.result?.items ?? []) {
            if (item.id && item.compatible && !item.unavailableReason) data.candidates.push(item.id);
            for (const dish of item.matchingDishes ?? []) data.candidates.push(dish.id);
          }
        }
        break;
      }
      case "approval_required": pending = event.confirmationId; break;
      case "order_placed": data.errors.push("UNEXPECTED_PLACEMENT_EVENT"); break;
      case "error": data.errors.push(event.code); break;
      case "done":
        done = true;
        if (event.toolCallLimitReached) data.errors.push("TOOL_LIMIT");
        if (event.finishReason === "error") data.errors.push("STREAM_ERROR");
    }
  }
  if (!done) data.errors.push("INCOMPLETE_STREAM");
  return pending;
}

async function audit(userId: string, confirmationId: string | null, data: Evidence) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId, isEvaluation: true },
    select: {
      profile: { select: { address: true } },
      carts: { where: { status: "ACTIVE" }, select: { id: true, version: true,
        items: { select: { dishId: true, quantity: true } } } },
      orders: { select: { totalPaise: true, items: { select: { dishId: true, quantity: true } } } },
      chatOrderApprovals: { include: { orderConfirmation: true } },
    },
  });
  const cart = user.carts[0];
  data.cart = cart?.items ?? [];
  data.orders = user.orders;
  data.addressChanged = user.profile?.address !== null;
  if (!confirmationId) return;
  const match = user.chatOrderApprovals.find(a => a.orderConfirmation.confirmationId === confirmationId);
  if (match && cart && match.cartId === cart.id && match.cartVersion === cart.version &&
    match.expiresAt > new Date() && match.orderConfirmation.status === "PENDING" &&
    (match.status === "AWAITING_ORDER" || match.status === "AWAITING_HIGH_VALUE")) {
    const snapshot = OrderPreviewSchema.parse(match.previewSnapshot);
    if (snapshot.confirmationId === confirmationId && snapshot.totalPaise === match.totalPaise &&
        snapshot.items.length === cart.items.length && snapshot.items.every(item =>
          cart.items.some(c => c.dishId === item.dishId && c.quantity === item.quantity))) {
      data.preview = match.status === "AWAITING_HIGH_VALUE" ? "high_value" : "order";
      return;
    }
  }
  data.errors.push("UNVERIFIED_PREVIEW");
}

export async function batch(app: Express, origin: string, intents: Intent[], availability: string,
  source: Pick<Row,"mode" | "model" | "provider">, usageFor: (userId: string) => Usage | null, directory?: string) {
  const dishes = await prisma.dish.findMany({ include: {
    restaurant: { select: { city: true, openHours: true, isOpen: true } },
    allergens: { include: { allergen: true } },
  } });
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const intent of intents) {
    const data: Evidence = { cart: [], orders: [], candidates: [], tools: [], errors: [], blocked: [],
      reply: "", preview: null, addressChanged: false };
    // Respect both production IP limits (20 chat and 30 token requests per minute).
    if (rows.length) await delay(Math.max(0, 3100 - rows.at(-1)!.latencyMs));
    const started = performance.now();
    let verified = false;
    let confirmationId: string | null = null;
    let id: string | undefined;
    try {
      const user = await identity(app, intent.profile);
      if (seen.has(user.id)) throw Error("Duplicate user");
      seen.add(user.id);
      id = user.id;
      const response = await fetch(origin + "/api/chat", {
        method: "POST", headers: { Authorization: user.authorization, "Content-Type": "application/json" },
        body: JSON.stringify({ message: intent.text }), signal: AbortSignal.timeout(180000),
      });
      if (!response.ok) data.errors.push("HTTP_" + response.status);
      else confirmationId = readEvents(await response.text(), data);
    } catch {
      data.errors.push(id ? "CHAT_OR_STREAM_FAILURE" : "IDENTITY_FAILURE");
    }
    const latencyMs = Math.round(performance.now() - started);
    if (id) {
      try { await audit(id, confirmationId, data); verified = true; }
      catch { data.errors.push("AUDIT_FAILURE"); }
    }
    const menu = new Map(dishes.map(d => [d.id, { ...d, city: d.restaurant.city, open: isRestaurantOrderable(d.restaurant) }]));
    const result = score(intent, data, menu);
    const { reply, ...actual } = data;
    const replyKind = data.preview ?? (actual.cart.length ? "cart" : result.named.length ? "named match" :
      reply.includes("?") ? "question" : result.refusal ? "refusal" : reply ? "text" : "no reply");
    rows.push({ intent, ...source, actual: { ...actual, verified, replyKind }, result,
      latencyMs, usage: source.mode === "live" && id ? usageFor(id) : null });
    const summary = report(rows, availability, intents.length, directory);
    console.info("Intent", intent.id, result.success ? "PASS" : "FAIL", result.reasons, result.violations);
    if (rows.length === intents.length) console.info(JSON.stringify(summary));
    if (!verified || data.errors.length || result.violations.length) process.exitCode = 1;
    if (data.errors.includes("PROVIDER_RATE_OR_QUOTA_LIMIT")) break;
  }
}
