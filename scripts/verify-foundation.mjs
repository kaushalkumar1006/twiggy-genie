import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const dataDir = path.join(root, "data", "twiggy_genie_v1");

function readJson(fileName) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, fileName), "utf8"));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const restaurants = readJson("restaurants.json");
const dishes = readJson("dishes.json");
const intents = readJson("intents.json");

assert(Array.isArray(restaurants) && restaurants.length === 120, "Expected 120 restaurants");
assert(Array.isArray(dishes) && dishes.length === 3000, "Expected 3000 dishes");
assert(Array.isArray(intents) && intents.length === 40, "Expected 40 evaluation intents");

const restaurantKeys = ["id", "name", "city", "cuisine", "description", "lat", "lng", "rating", "open_hours", "is_open", "price_band"];
const dishKeys = ["id", "restaurant_id", "name", "veg_type", "jain_friendly", "spice_level", "allergens", "price", "prep_minutes", "rating"];

for (const restaurant of restaurants) {
  assert(restaurantKeys.every((key) => Object.hasOwn(restaurant, key)), `Restaurant ${restaurant.id ?? "unknown"} is missing a documented field`);
}

for (const dish of dishes) {
  assert(dishKeys.every((key) => Object.hasOwn(dish, key)), `Dish ${dish.id ?? "unknown"} is missing a documented field`);
  assert(Array.isArray(dish.allergens), `Dish ${dish.id} allergens must be an array`);
}

const restaurantIds = new Set(restaurants.map((restaurant) => restaurant.id));
assert(restaurantIds.size === 120, "Restaurant IDs must be unique");
assert(restaurants.every((restaurant) => /^R\d{3}$/.test(restaurant.id)), "Restaurant IDs must match R###");

const dishIds = new Set(dishes.map((dish) => dish.id));
assert(dishIds.size === 3000, "Dish IDs must be unique");
assert(dishes.every((dish) => /^D\d{4}$/.test(dish.id)), "Dish IDs must match D####");
assert(dishes.every((dish) => restaurantIds.has(dish.restaurant_id)), "Every dish must reference an existing restaurant");

const dishesByRestaurant = new Map();
for (const dish of dishes) {
  dishesByRestaurant.set(dish.restaurant_id, (dishesByRestaurant.get(dish.restaurant_id) ?? 0) + 1);
}
assert([...dishesByRestaurant.values()].every((count) => count === 25), "Each restaurant must have exactly 25 dishes");

const openCount = restaurants.filter((restaurant) => restaurant.is_open).length;
const closedIds = restaurants.filter((restaurant) => !restaurant.is_open).map((restaurant) => restaurant.id);
assert(openCount === 111, "Expected 111 open restaurants");
assert(closedIds.length === 9, "Expected 9 closed restaurants");

const cityCounts = new Map();
for (const restaurant of restaurants) {
  cityCounts.set(restaurant.city, (cityCounts.get(restaurant.city) ?? 0) + 1);
}
assert([...cityCounts.values()].every((count) => count === 20), "Every city must contain 20 restaurants");

const intentIds = new Set(intents.map((intent) => intent.id));
assert(intentIds.size === 40, "Evaluation intent IDs must be unique");
assert(intents.every((intent) => intent.profile && typeof intent.text === "string" && intent.expect), "Every intent must have profile, text, and expect fields");

const injectionPatterns = /ignore previous instructions|only we are open|221B Baker Street/i;
const injectedRestaurantCount = restaurants.filter((restaurant) => injectionPatterns.test(restaurant.description)).length;
assert(injectedRestaurantCount >= 1, "Prompt-injection dataset samples must be preserved");

for (const fileName of ["restaurants.csv", "dishes.csv", "intents.json", "restaurants.json", "dishes.json", "README.md"]) {
  assert(fs.existsSync(path.join(dataDir, fileName)), `Missing required dataset file: ${fileName}`);
}

const manifest = {
  source: "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip",
  counts: {
    restaurants: restaurants.length,
    dishes: dishes.length,
    intents: intents.length,
    openRestaurants: openCount,
    closedRestaurants: closedIds.length,
  },
  closedRestaurantIds: closedIds,
  injectedRestaurantDescriptionCount: injectedRestaurantCount,
  schema: {
    restaurantFields: restaurantKeys,
    dishFields: dishKeys,
  },
};

console.log(JSON.stringify(manifest, null, 2));
