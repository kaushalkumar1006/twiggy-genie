import { describe, expect, it } from "vitest";
import { discovery, mealUnitCap, normalizedFood } from "./discovery.js";

const kitchen = { name: "River Cafe 17", cuisine: "South Indian" };
const dish = { name: "Masala Dosa", spiceLevel: 3 };

describe("food discovery", () => {
  it.each(["मसाला डोसा", "please find dosas", "mujhe dosa chahiye", "SOUTH-indian food", "Dosa, masala", "तीखा खाना"])("finds %s", keyword => {
    expect(discovery(keyword).matches(kitchen, dish)).toBe(true);
  });
  it("matches cuisine-only requests and keeps diet requirements", () => {
    expect(normalizedFood("mithai")).toBe("desserts");
    expect(discovery("dessert").matches({ ...kitchen, cuisine: "Desserts" }, dish)).toBe(true);
    expect(discovery("जैन खाना").diet).toBe("jain");
    expect(discovery("vegetarian dinner").diet).toBe("veg");
    expect(discovery("light lunch").matches(kitchen,dish)).toBe(false);
  });
  it("does not drop specific terms or confuse numbered venues", () => {
    expect(discovery("River Cafe 1").matches(kitchen,dish)).toBe(false);
    expect(discovery("RIVER-CAFE 17").matches(kitchen,dish)).toBe(true);
    expect(discovery("prawn dosa").matches(kitchen,dish)).toBe(false);
    expect(discovery("biriyani").matches(kitchen,{ ...dish, name: "Dum Biryani" })).toBe(true);
  });
});
describe("group budgeting", () => {
  it("floors the strictest total in integer paise, and preserves a lower unit ceiling", () => {
    expect(mealUnitCap(50001, 16000, 70000, 3)).toBe(16000);
    expect(mealUnitCap(50001, undefined, 49001, 3)).toBe(16333);
    expect(mealUnitCap(null, undefined, undefined, 3)).toBeUndefined();
    expect(mealUnitCap(null, undefined, 0, 3)).toBe(0);
  });
  it("matches ingredient aliases without matching unrelated items", () => {
    expect(discovery("gobhi").matches(kitchen, { ...dish, name: "Cauliflower Masala" })).toBe(true);
    expect(discovery("आलू").matches(kitchen, dish)).toBe(false);
    expect(discovery("आलू").matches(kitchen, { ...dish, name: "Potato Roast" })).toBe(true);
  });
});
