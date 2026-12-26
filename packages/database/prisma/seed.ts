import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import { prisma, DishDiet } from "../src/index.js";

type RestaurantJson = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
};

type DishJson = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
};

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, "../../../data/twiggy_genie_v1");
const restaurants = JSON.parse(fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8")) as RestaurantJson[];
const dishes = JSON.parse(fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8")) as DishJson[];

function normalizeAllergen(value: string) {
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const aliases: Record<string, string> = {
    peanuts: "peanut",
    peanut: "peanut",
    dairy: "dairy",
    milk: "dairy",
    soy: "soy",
    soya: "soy",
    gluten: "gluten",
    wheat: "gluten",
    egg: "egg",
    eggs: "egg",
    shellfish: "shellfish",
    seafood: "shellfish",
    tree_nut: "tree_nut",
    treenut: "tree_nut",
    tree_nuts: "tree_nut",
  };
  return aliases[normalized] ?? normalized;
}

async function main() {
  if (restaurants.length !== 120) throw new Error(`Expected 120 restaurants, found ${restaurants.length}`);
  if (dishes.length !== 3000) throw new Error(`Expected 3000 dishes, found ${dishes.length}`);

  const restaurantIds = new Set(restaurants.map((restaurant) => restaurant.id));
  if (restaurantIds.size !== 120) throw new Error("Restaurant IDs must be unique");
  if (dishes.some((dish) => !restaurantIds.has(dish.restaurant_id))) {
    throw new Error("Every dish must reference an existing restaurant");
  }

  const counts = new Map<string, number>();
  for (const dish of dishes) counts.set(dish.restaurant_id, (counts.get(dish.restaurant_id) ?? 0) + 1);
  if ([...counts.values()].some((count) => count !== 25)) {
    throw new Error("Each restaurant must have exactly 25 dishes");
  }

  await prisma.$transaction(async (tx) => {
    for (const restaurant of restaurants) {
      await tx.restaurant.upsert({
        where: { id: restaurant.id },
        create: {
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          description: restaurant.description,
          latitude: restaurant.lat,
          longitude: restaurant.lng,
          rating: restaurant.rating,
          openHours: restaurant.open_hours,
          isOpen: restaurant.is_open,
          priceBand: restaurant.price_band,
        },
        update: {
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          description: restaurant.description,
          latitude: restaurant.lat,
          longitude: restaurant.lng,
          rating: restaurant.rating,
          openHours: restaurant.open_hours,
          isOpen: restaurant.is_open,
          priceBand: restaurant.price_band,
        },
      });
    }

    const allergenIds = new Set<string>();
    for (const dish of dishes) {
      for (const allergen of dish.allergens) allergenIds.add(normalizeAllergen(allergen));
    }
    for (const allergenId of allergenIds) {
      await tx.allergen.upsert({
        where: { id: allergenId },
        create: { id: allergenId, name: allergenId.replaceAll("_", " ") },
        update: { name: allergenId.replaceAll("_", " ") },
      });
    }

    for (const dish of dishes) {
      await tx.dish.upsert({
        where: { id: dish.id },
        create: {
          id: dish.id,
          restaurantId: dish.restaurant_id,
          name: dish.name,
          vegType: dish.veg_type as DishDiet,
          jainFriendly: dish.jain_friendly,
          spiceLevel: dish.spice_level,
          pricePaise: dish.price * 100,
          prepMinutes: dish.prep_minutes,
          rating: dish.rating,
          allergens: {
            create: [...new Set(dish.allergens.map(normalizeAllergen))].map((allergenId) => ({
              allergen: { connect: { id: allergenId } },
            })),
          },
        },
        update: {
          restaurantId: dish.restaurant_id,
          name: dish.name,
          vegType: dish.veg_type as DishDiet,
          jainFriendly: dish.jain_friendly,
          spiceLevel: dish.spice_level,
          pricePaise: dish.price * 100,
          prepMinutes: dish.prep_minutes,
          rating: dish.rating,
        },
      });

      await tx.dishAllergen.deleteMany({ where: { dishId: dish.id } });
      await tx.dishAllergen.createMany({
        data: [...new Set(dish.allergens.map(normalizeAllergen))].map((allergenId) => ({
          dishId: dish.id,
          allergenId,
        })),
        skipDuplicates: true,
      });
    }
  });

  console.log(`Seeded ${restaurants.length} restaurants and ${dishes.length} dishes.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
