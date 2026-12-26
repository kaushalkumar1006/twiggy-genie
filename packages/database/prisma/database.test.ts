import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dataDir = path.resolve(import.meta.dirname, "../../../data/twiggy_genie_v1");

describe("official seed source", () => {
  it("contains the exact official Phase 2 dataset counts", () => {
    const restaurants = JSON.parse(fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8"));
    const dishes = JSON.parse(fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8"));
    expect(restaurants).toHaveLength(120);
    expect(dishes).toHaveLength(3000);
    expect(restaurants.filter((restaurant: { is_open: boolean }) => restaurant.is_open)).toHaveLength(111);
    expect(restaurants.filter((restaurant: { is_open: boolean }) => !restaurant.is_open)).toHaveLength(9);
  });

  it("preserves 25 dish references per restaurant", () => {
    const dishes = JSON.parse(fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8"));
    const counts = new Map<string, number>();
    for (const dish of dishes as Array<{ restaurant_id: string }>) {
      counts.set(dish.restaurant_id, (counts.get(dish.restaurant_id) ?? 0) + 1);
    }
    expect(counts.size).toBe(120);
    expect([...counts.values()].every((count) => count === 25)).toBe(true);
  });
});
