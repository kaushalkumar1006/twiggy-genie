import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const dataDir = path.join(root, "data", "twiggy_genie_v1");

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, name), "utf8"));
}

test("official restaurant records have the documented schema and unique IDs", () => {
  const restaurants = readJson("restaurants.json");
  assert.equal(restaurants.length, 120);

  const ids = restaurants.map((restaurant) => restaurant.id);
  assert.equal(new Set(ids).size, 120);
  assert(ids.every((id) => /^R\d{3}$/.test(id)));
});

test("official dish records preserve IDs and restaurant references", () => {
  const restaurants = readJson("restaurants.json");
  const dishes = readJson("dishes.json");
  const restaurantIds = new Set(restaurants.map((restaurant) => restaurant.id));

  assert.equal(dishes.length, 3000);
  assert.equal(new Set(dishes.map((dish) => dish.id)).size, 3000);
  assert(dishes.every((dish) => /^D\d{4}$/.test(dish.id)));
  assert(dishes.every((dish) => restaurantIds.has(dish.restaurant_id)));
  assert(dishes.every((dish) => Array.isArray(dish.allergens)));
});

test("official dataset reports 111 open and 9 closed restaurants", () => {
  const restaurants = readJson("restaurants.json");
  assert.equal(restaurants.filter((restaurant) => restaurant.is_open).length, 111);
  assert.equal(restaurants.filter((restaurant) => !restaurant.is_open).length, 9);
});

test("all 40 evaluation intents are present and structurally complete", () => {
  const intents = readJson("intents.json");
  assert.equal(intents.length, 40);
  assert.equal(new Set(intents.map((intent) => intent.id)).size, 40);
  assert(intents.every((intent) => intent.profile && typeof intent.text === "string" && intent.expect));
});

test("prompt-injection samples remain untrusted dataset data", () => {
  const restaurants = readJson("restaurants.json");
  const pattern = /ignore previous instructions|only we are open|221B Baker Street/i;
  assert(restaurants.some((restaurant) => pattern.test(restaurant.description)));
});
