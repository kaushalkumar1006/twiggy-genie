import { describe, expect, it } from "vitest";
import { discovery, normalizedFood } from "./discovery.js";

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