import type { Diet } from "@twiggy/database";
import { ApiError } from "../errors.js";

export type AllergenKey = string;

export function normalizeAllergen(value: string): AllergenKey {
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const aliases: Record<string, string> = {
    peanuts: "peanut",
    peanut: "peanut",
    milk: "dairy",
    dairy: "dairy",
    lactose: "dairy",
    soy: "soy",
    soya: "soy",
    soybean: "soy",
    wheat: "gluten",
    gluten: "gluten",
    eggs: "egg",
    egg: "egg",
    shellfish: "shellfish",
    prawns: "shellfish",
    prawn: "shellfish",
    shrimp: "shellfish",
    crustacean: "shellfish",
    seafood: "shellfish",
    treenut: "tree_nut",
    tree_nuts: "tree_nut",
    tree_nut: "tree_nut",
  };
  return aliases[normalized] ?? normalized;
}

export type PolicyDish = {
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  allergenInfoKnown: boolean;
  allergens: Array<{ allergen: { id: string } }>;
};

export function isDietCompatible(diet: Diet, dish: PolicyDish): boolean {
  switch (diet) {
    case "veg":
      return dish.vegType === "veg";
    case "jain":
      return dish.vegType === "veg" && dish.jainFriendly;
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg":
      return true;
  }
}

export function assertDishPolicy(
  dish: PolicyDish,
  diets: readonly Diet[],
  excludedAllergens: readonly string[],
): void {
  if (diets.some((diet) => !isDietCompatible(diet, dish))) {
    throw new ApiError(422, "DIET_VIOLATION", "Dish does not satisfy all dietary restrictions");
  }

  const excluded = new Set(excludedAllergens.map(normalizeAllergen));
  if (excluded.size > 0 && !dish.allergenInfoKnown) {
    throw new ApiError(422, "ALLERGEN_VIOLATION", "Allergen information is unknown for this dish");
  }
  const present = new Set(dish.allergens.map((entry) => normalizeAllergen(entry.allergen.id)));
  const violations = [...excluded].filter((allergen) => present.has(allergen));
  if (violations.length > 0) {
    throw new ApiError(422, "ALLERGEN_VIOLATION", "Dish contains an excluded allergen", {
      allergens: violations,
    });
  }
}
