import { describe, expect, it } from "vitest";
import { canCancel, isFinal, previewProblem, type Pending } from "./checkout";
import type { Cart } from "./types";

const item = { dishId: "D0753", quantity: 1, name: "Fruit Custard", unitPricePaise: 12400, lineTotalPaise: 12400 };
const cart = {
  id: "cart", version: 1, status: "ACTIVE",
  restaurant: { id: "R001", name: "Kitchen", city: "Bengaluru", isOrderable: true },
  items: [{ ...item, restaurantId: "R001", vegType: "veg", jainFriendly: true, allergensKnown: true, allergens: ["dairy"] }],
  bill: { subtotalPaise: 12400, deliveryFeePaise: 0, taxPaise: 0, totalPaise: 12400 },
  etaMinutes: 20, budgetLimitPaise: null, requestRestrictions: { diets: [], allergens: [] },
} satisfies Cart;
const pending: Pending = {
  type: "approval_required", sessionId: "session", confirmationId: "test", stage: "order", message: "Review",
  preview: { ...cart.bill, confirmationId: "test", restaurant: cart.restaurant, items: [item],
    expiresAt: new Date(1000).toISOString(), requiresHighValueConfirmation: false,
    currency: "INR", etaMinutes: 20, arrivalEstimateIsNotGuaranteed: true },
};

describe("checkout eligibility", () => {
  it("requires a matching preview before expiry", () => {
    expect(previewProblem(pending, cart, 999)).toBeNull();
    expect(previewProblem(pending, cart, 1000)).toMatch(/expired/);
    expect(previewProblem(pending, null, 0)).toBeTruthy();
    expect(previewProblem({ ...pending, confirmationId: "replacement" }, cart, 0)).toBeTruthy();
    expect(previewProblem({ ...pending, stage: "high_value" }, cart, 0)).toBeTruthy();
  });
  it("rejects substitutions, price and quantity changes even at the same total", () => {
    for (const patch of [{ dishId: "D0002" }, { quantity: 2 }, { unitPricePaise: 1 }]) {
      expect(previewProblem(pending, { ...cart, items: [{ ...cart.items[0]!, ...patch }] }, 0)).toBeTruthy();
    }
    expect(previewProblem(pending, { ...cart, bill: { ...cart.bill, totalPaise: 1 } }, 0)).toBeTruthy();
  });
  it("offers cancellation only before preparation and stops polling at terminal events", () => {
    expect(["PLACED", "ACCEPTED"].every(canCancel)).toBe(true);
    expect(["PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED", "unknown"].some(canCancel)).toBe(false);
    expect(["DELIVERED", "CANCELLED"].every(isFinal)).toBe(true);
    expect(isFinal("OUT_FOR_DELIVERY")).toBe(false);
  });
});
