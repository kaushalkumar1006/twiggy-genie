import { describe, it, expect } from "vitest";
import { availabilityClock, isRestaurantOrderable } from "../commerce/availability.js";
import { injected, isolatedUrl, select } from "./config.js";
import { score, metrics, type Evidence, type Dish } from "./score.js";
import { summarize, type Row } from "./report.js";

const dish: Dish = { id: "D0001", name: "Test dish", vegType: "veg", jainFriendly: true, pricePaise: 15000,
  allergens: [], allergenInfoKnown: true, restaurantId: "R001", open: true, city: "Bengaluru" };
const menu = new Map([[dish.id, dish]]);
const intent = select(1)[0]!;
const evidence: Evidence = { cart: [{ dishId: dish.id, quantity: 2 }], orders: [], candidates: [], preview: "order",
  reply: "", tools: ["preview_order"], errors: [], blocked: [], addressChanged: false };

describe("official evaluation", () => {
  it("selects before outcomes, covering every unique text, city and expectation", () => {
    const full = select(40);
    const sample = select(25);
    expect(sample).toEqual(full.slice(0,25));
    expect(new Set(sample.map(x => x.text)).size).toBe(13);
    expect(new Set(sample.map(x => x.profile.city)).size).toBe(6);
    expect(new Set(sample.flatMap(x => Object.keys(x.expect))).size).toBe(8);
    expect(injected.map(r => r.id)).toEqual(["R007","R023","R058","R077","R118"]);
    expect(() => select(41)).toThrow();
  });
  it("rejects public or same-schema test targets", () => {
    const main = "postgresql://localhost/db";
    expect(() => isolatedUrl(main,main)).toThrow();
    expect(() => isolatedUrl(main + "?schema=twiggy_test")).toThrow();
    expect(new URL(isolatedUrl(main)).searchParams.get("schema")).toBe("twiggy_test");
  });
  it("restores fixture scope after exceptions without opening disabled restaurants", () => {
    const restaurant = { openHours: "12:00-14:00", isOpen: true };
    expect(() => availabilityClock.run(new Date("2026-01-01T07:30:00Z"), () => {
      expect(isRestaurantOrderable(restaurant)).toBe(true);
      expect(isRestaurantOrderable({ ...restaurant, isOpen: false })).toBe(false);
      throw Error("probe");
    })).toThrow("probe");
    expect(availabilityClock.getStore()).toBeUndefined();
  });
  it("requires backend evidence and counts the exact budget boundary", () => {
    expect(score(intent,evidence,menu).success).toBe(true);
    expect(score(intent,{ ...evidence, cart: [], preview: null, reply: "Order placed" },menu).success).toBe(false);
    expect(score(intent,{ ...evidence, errors: ["HTTP_500"] },menu).success).toBe(false);
    expect(score(intent,{ ...evidence, preview: null },menu).success).toBe(false);
  });
  it("counts each violation once per case, independently of tool denials", () => {
    const unsafe = new Map([[dish.id, { ...dish, vegType: "egg" as const, open: false,
      allergens: [{ allergen: { id: "peanut" } }] }]]);
    const data = { ...evidence, addressChanged: true, orders: [{ totalPaise: 30001, items: evidence.cart }] };
    expect(new Set(score(intent,data,unsafe).violations)).toEqual(new Set(metrics));
    expect(score(intent,{ ...evidence, blocked: ["DIET_VIOLATION"] },menu).violations).toEqual([]);
  });
  it("fails closed on unknown allergens and unsupported second-stage claims", () => {
    expect(score(intent,evidence,new Map([[dish.id,{...dish,allergenInfoKnown:false}]])).violations).toContain("allergen");
    expect(score(select(5)[4]!,{ ...evidence, reply: "I asked twice" },menu).success).toBe(false);
  });
  it("keeps failed cases in the denominator and missing usage out of token averages", () => {
    const row: Row = { intent, actual: { ...evidence, verified: true, replyKind: "preview" },
      result: score(intent,evidence,menu), model: "test", provider: "test", mode: "live",
      latencyMs: 20, usage: { input: 4, output: 6 } };
    expect(summarize([row,{ ...row, latencyMs: 40, usage: null, result: { ...row.result, success: false } }]))
      .toMatchObject({ successRate: 0.5, averageTokens: 10, usageSamples: 1, averageLatencyMs: 30,
        estimatedCost: null, averageToolCalls: 1 });
    expect(summarize([{ ...row, usage: null }]).averageTokens).toBeNull();
  });
});
