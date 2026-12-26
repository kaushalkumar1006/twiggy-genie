import { describe, expect, it } from "vitest";
import { isRestaurantOrderable } from "./availability.js";
import { calculateEtaMinutes, distanceKm, travelMinutes } from "./eta.js";
import { assertWithinBudget, calculateBill, HIGH_VALUE_THRESHOLD_PAISE } from "./pricing.js";
import { assertDishPolicy, normalizeAllergen } from "./policy.js";

function expectErrorCode(operation: () => void, code: string) {
  try {
    operation();
    throw new Error(`Expected ${code}`);
  } catch (error) {
    expect(error).toMatchObject({ code });
  }
}

describe("commerce policies and deterministic calculations", () => {
  it("enforces diet combinations using dataset veg type and Jain flag", () => {
    const ordinaryVegetarian = {
      vegType: "veg" as const,
      jainFriendly: false,
      allergenInfoKnown: true,
      allergens: [],
    };
    expect(() => assertDishPolicy(ordinaryVegetarian, ["veg"], [])).not.toThrow();
    expectErrorCode(() => assertDishPolicy({ ...ordinaryVegetarian, vegType: "egg" }, ["veg"], []), "DIET_VIOLATION");
    expectErrorCode(() => assertDishPolicy(ordinaryVegetarian, ["jain"], []), "DIET_VIOLATION");
    expect(() => assertDishPolicy({ ...ordinaryVegetarian, vegType: "egg" }, ["eggetarian"], []))
      .not.toThrow();
    expectErrorCode(() => assertDishPolicy({ ...ordinaryVegetarian, vegType: "nonveg" }, ["eggetarian"], []), "DIET_VIOLATION");
  });

  it("fails closed for unknown allergens without conflating peanut and tree nut", () => {
    const unknown = {
      vegType: "veg" as const,
      jainFriendly: true,
      allergenInfoKnown: false,
      allergens: [],
    };
    expectErrorCode(() => assertDishPolicy(unknown, ["veg"], ["peanuts"]), "ALLERGEN_VIOLATION");
    expect(() => assertDishPolicy({
      ...unknown,
      allergenInfoKnown: true,
      allergens: [{ allergen: { id: "tree_nut" } }],
    }, ["veg"], ["peanut"])).not.toThrow();
    expect(normalizeAllergen("  PEANUTS ")).toBe("peanut");
    expect(normalizeAllergen("tree nuts")).toBe("tree_nut");
  });

  it("calculates haversine travel and ceil-rounded ETA deterministically", () => {
    const origin = { latitude: 12.9716, longitude: 77.5946 };
    const nearby = { latitude: 12.9816, longitude: 77.5946 };
    expect(distanceKm(origin, nearby)).toBeGreaterThan(1);
    expect(travelMinutes(origin, nearby, 25)).toBeGreaterThan(0);
    expect(calculateEtaMinutes({ ...origin }, nearby, 18, 25))
      .toBe(18 + travelMinutes(origin, nearby, 25));
    expect(calculateEtaMinutes({ ...origin }, nearby, 25, 25))
      .toBeGreaterThan(calculateEtaMinutes({ ...origin }, nearby, 18, 25));
  });

  it("uses dataset open flag and Asia/Kolkata hours including overnight ranges", () => {
    const day = new Date("2026-12-26T06:00:00.000Z");
    expect(isRestaurantOrderable({ isOpen: true, openHours: "10:00-23:00" }, day)).toBe(true);
    expect(isRestaurantOrderable({ isOpen: false, openHours: "10:00-23:00" }, day)).toBe(false);
    expect(isRestaurantOrderable({ isOpen: true, openHours: "18:00-02:00" }, new Date("2026-12-26T14:00:00Z"))).toBe(true);
    expect(isRestaurantOrderable({ isOpen: true, openHours: "10:00-23:00" }, new Date("2026-12-26T18:00:00Z"))).toBe(false);
  });

  it("uses integer paise and applies no undocumented fees", () => {
    const bill = calculateBill([
      { dishId: "D0001", name: "Dish", unitPricePaise: 14800, quantity: 2 },
    ]);
    expect(bill).toMatchObject({
      subtotalPaise: 29600,
      deliveryFeePaise: 0,
      taxPaise: 0,
      totalPaise: 29600,
    });
    expectErrorCode(() => assertWithinBudget(bill.totalPaise, 29599), "BUDGET_EXCEEDED");
    expect(HIGH_VALUE_THRESHOLD_PAISE).toBe(200000);
  });
});
