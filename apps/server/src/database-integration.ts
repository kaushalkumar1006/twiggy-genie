import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";

let originalR007OpenHours: string | undefined;
let originalR001OpenHours: string | undefined;
const root = path.resolve(process.cwd(), "../..");
const envPath = path.join(root, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (!process.env[key!] && rawValue) {
      process.env[key!] = rawValue.replace(/^"|"$/g, "");
    }
  }
}

const separateTestDatabaseUrl = process.env.TEST_DATABASE_URL;
const mainDatabaseUrl = process.env.DATABASE_URL;
if (!separateTestDatabaseUrl && !mainDatabaseUrl) {
  throw new Error("DATABASE_URL or TEST_DATABASE_URL is required");
}
function withTestSchema(databaseUrl: string) {
  const parsed = new URL(databaseUrl);
  parsed.searchParams.set("schema", "twiggy_test");
  return parsed.toString();
}

function databaseTarget(databaseUrl: string) {
  const parsed = new URL(databaseUrl);
  return `${parsed.hostname}:${parsed.port}${parsed.pathname}?schema=${parsed.searchParams.get("schema") ?? "public"}`;
}

const testDatabaseUrl = separateTestDatabaseUrl
  ? separateTestDatabaseUrl
  : withTestSchema(mainDatabaseUrl!);
if (
  mainDatabaseUrl &&
  databaseTarget(testDatabaseUrl) === databaseTarget(mainDatabaseUrl)
) {
  throw new Error("Refusing to run database integration tests against the main database/schema");
}
process.env.DATABASE_URL = testDatabaseUrl;
process.env.NODE_ENV = "test";
process.env.TOKEN_PEPPER = crypto.randomBytes(32).toString("base64url");
process.env.SESSION_TTL_HOURS = "1";
process.env.ORDER_ACCEPT_AFTER_SECONDS = "0";
process.env.ORDER_PREPARE_AFTER_SECONDS = "0";
process.env.ORDER_DISPATCH_AFTER_SECONDS = "0";
process.env.ORDER_DELIVER_AFTER_SECONDS = "0";

const { prisma } = await import("@twiggy/database");
const migrationPath = path.join(root, "packages", "database", "prisma", "migrations");
const migrationNames = fs.readdirSync(migrationPath)
  .filter((name) => fs.statSync(path.join(migrationPath, name)).isDirectory())
  .sort();
const migrationTableStatus = await prisma.$queryRaw<Array<{ migrationTableExists: boolean }>>`
  SELECT to_regclass('_prisma_migrations') IS NOT NULL AS "migrationTableExists"
`;
const migrationTableRow = migrationTableStatus[0];
if (!migrationTableRow) throw new Error("Could not inspect the isolated test schema migration state");
const { migrationTableExists } = migrationTableRow;
const appliedMigrations = migrationTableExists
  ? await prisma.$queryRaw<Array<{ migration_name: string }>>`
      SELECT migration_name
      FROM "_prisma_migrations"
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    `
  : [];
const appliedMigrationNames = new Set(appliedMigrations.map((migration) => migration.migration_name));
if (migrationNames.some((name) => !appliedMigrationNames.has(name))) {
  execSync("pnpm --filter @twiggy/database db:deploy", {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  });
} else {
  console.log("Isolated test schema migrations are current.");
}

execSync("pnpm --filter @twiggy/database db:seed", {
  cwd: root,
  env: process.env,
  stdio: "inherit",
});

const [{ createApp }, { tokenHash }] = await Promise.all([
  import("./app.js"),
  import("./auth.js"),
]);
const supertestModule = await import("supertest");
const request = supertestModule.default;

const prefix = `phase2-db-${crypto.randomUUID()}`;
const emailA = `${prefix}-a@example.invalid`;
const emailB = `${prefix}-b@example.invalid`;
const issuedEvalTokens: string[] = [];
let originalD0153AllergenInfoKnown: boolean | undefined;
let originalD0153PrepMinutes: number | undefined;

async function cleanupTestData() {
  try {
    const sessionRows = issuedEvalTokens.length > 0
      ? await prisma.authSession.findMany({
          where: { tokenHash: { in: issuedEvalTokens.map(tokenHash) } },
          select: { userId: true },
        })
      : [];
    const prefixedUsers = await prisma.user.findMany({
      where: { email: { startsWith: prefix } },
      select: { id: true },
    });
    await prisma.user.deleteMany({
      where: {
        id: {
          in: [...sessionRows.map((session) => session.userId), ...prefixedUsers.map((user) => user.id)],
        },
      },
    });
  } finally {
    if (originalR007OpenHours !== undefined) {
      await prisma.restaurant.update({
        where: { id: "R007" },
        data: { openHours: originalR007OpenHours },
      });
    }
    if (originalR001OpenHours !== undefined) {
      await prisma.restaurant.update({
        where: { id: "R001" },
        data: { openHours: originalR001OpenHours },
      });
    }
    if (originalD0153AllergenInfoKnown !== undefined) {
      await prisma.dish.update({
        where: { id: "D0153" },
        data: {
          allergenInfoKnown: originalD0153AllergenInfoKnown,
          ...(originalD0153PrepMinutes !== undefined ? { prepMinutes: originalD0153PrepMinutes } : {}),
        },
      });
    }
  }
}

async function main() {
  const [testRestaurant, conflictRestaurant] = await Promise.all([
    prisma.restaurant.findUniqueOrThrow({ where: { id: "R007" } }),
    prisma.restaurant.findUniqueOrThrow({ where: { id: "R001" } }),
  ]);
  const staleTestDish = await prisma.dish.findUniqueOrThrow({
    where: { id: "D0153" },
    select: { allergenInfoKnown: true, prepMinutes: true },
  });
  originalD0153AllergenInfoKnown = staleTestDish.allergenInfoKnown;
  originalD0153PrepMinutes = staleTestDish.prepMinutes;
  const originalPrepMinutes = staleTestDish.prepMinutes;
  originalR007OpenHours = testRestaurant.openHours;
  originalR001OpenHours = conflictRestaurant.openHours;
  await prisma.restaurant.update({
    where: { id: "R007" },
    data: { openHours: "00:00-23:59" },
  });
  await prisma.restaurant.update({
    where: { id: "R001" },
    data: { openHours: "00:00-23:59" },
  });

  const app = createApp();
  const signupA = await request(app).post("/api/auth/signup").send({
    name: "Isolation User A",
    email: emailA,
    password: "A-secure-password",
    diet: "veg",
    allergens: ["peanuts"],
    city: "Bangalore",
    address: "Test address A",
    budget: 500,
  });
  if (signupA.status !== 201) throw new Error(`Signup A failed with status ${signupA.status}`);

  const duplicate = await request(app).post("/api/auth/signup").send({
    name: "Duplicate",
    email: emailA,
    password: "A-secure-password",
  });
  if (duplicate.status !== 409) {
    throw new Error(`Duplicate signup was not rejected: status=${duplicate.status} code=${duplicate.body?.error?.code ?? "none"} details=${JSON.stringify(duplicate.body?.error?.details ?? null)}`);
  }

  const loginA = await request(app).post("/api/auth/login").send({
    email: emailA,
    password: "A-secure-password",
  });
  if (loginA.status !== 200) throw new Error("Valid login failed");

  const invalidLogin = await request(app).post("/api/auth/login").send({
    email: emailA,
    password: "wrong-password",
  });
  if (invalidLogin.status !== 401) throw new Error("Invalid login was not rejected");

  const signupB = await request(app).post("/api/auth/signup").send({
    name: "Isolation User B",
    email: emailB,
    password: "B-secure-password",
    diet: "jain",
    allergens: ["gluten"],
    city: "Mumbai",
    budget: 750,
  });
  if (signupB.status !== 201) throw new Error(`Signup B failed with status ${signupB.status}`);

  const profileA = await request(app)
    .get("/api/profile")
    .set("Authorization", `Bearer ${loginA.body.token}`);
  if (profileA.status !== 200) throw new Error("Profile A retrieval failed");
  if (profileA.body.profile.diet !== "veg") throw new Error("Profile A diet mismatch");
  if (!profileA.body.profile.allergens.includes("peanut")) {
    throw new Error("Profile A allergen mismatch");
  }
  if (JSON.stringify(signupA.body).includes("passwordHash")) {
    throw new Error("Password hash was exposed in signup response");
  }

  const updateB = await request(app)
    .patch("/api/profile")
    .set("Authorization", `Bearer ${signupB.body.token}`)
    .send({ name: "Updated User B", budget: 800, allergens: ["dairy"] });
  if (updateB.status !== 200) throw new Error("Profile B update failed");
  const spoofedProfileUpdate = await request(app)
    .patch("/api/profile")
    .set("Authorization", `Bearer ${loginA.body.token}`)
    .send({ userId: signupB.body.user.id });
  if (spoofedProfileUpdate.status !== 400) {
    throw new Error("Client-supplied user ID was not rejected by profile validation");
  }

  const profileAAfterBUpdate = await request(app)
    .get("/api/profile")
    .set("Authorization", `Bearer ${loginA.body.token}`);
  if (profileAAfterBUpdate.body.profile.name !== "Isolation User A") {
    throw new Error("User A profile was changed by User B");
  }

  const evalOne = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: ["peanuts"],
    city: "Bangalore",
    budget: 500,
  });
  const evalTwo = await request(app).post("/api/eval/token").send({
    diet: "jain",
    allergens: ["gluten"],
    city: "Mumbai",
    budget: 750,
  });
  if (evalOne.status !== 201 || evalTwo.status !== 201) {
    throw new Error("Evaluation token creation failed");
  }
  issuedEvalTokens.push(evalOne.body.token, evalTwo.body.token);
  if (evalOne.body.token === evalTwo.body.token) {
    throw new Error("Evaluation tokens were reused");
  }

  const evalOneProfile = await request(app)
    .get("/api/profile")
    .set("Authorization", `Bearer ${evalOne.body.token}`);
  if (evalOneProfile.status !== 200) throw new Error("Eval token was not authenticated");
  if (evalOneProfile.body.profile.city !== "Bengaluru") {
    throw new Error("Eval city alias was not persisted correctly");
  }
  if (evalOneProfile.body.profile.defaultBudgetPaise !== 50000) {
    throw new Error("Eval budget was not persisted in paise");
  }

  const commerceUser = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: ["peanuts"],
    city: "Bangalore",
    budget: 300,
  });
  const secondCommerceUser = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    budget: 500,
  });
  const mumbaiUser = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: [],
    city: "Mumbai",
    budget: 500,
  });
  const profileStaleUser = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    budget: 500,
  });
  const priceStaleUser = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    budget: 500,
  });
  const expiredTokenUser = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
  });
  const expiredConfirmationUser = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    budget: 500,
  });
  const jainUser = await request(app).post("/api/eval/token").send({
    diet: "jain",
    allergens: [],
    city: "Bengaluru",
    budget: 500,
  });
  issuedEvalTokens.push(
    expiredTokenUser.body.token,
    expiredConfirmationUser.body.token,
    jainUser.body.token,
  );
  issuedEvalTokens.push(
    commerceUser.body.token,
    secondCommerceUser.body.token,
    mumbaiUser.body.token,
    profileStaleUser.body.token,
    priceStaleUser.body.token,
  );
  for (const response of [
    commerceUser,
    secondCommerceUser,
    mumbaiUser,
    profileStaleUser,
    priceStaleUser,
    expiredTokenUser,
    expiredConfirmationUser,
    jainUser,
  ]) {
    if (response.status !== 201) throw new Error("Fresh commerce evaluation user creation failed");
  }

  const commerceHeaders = { Authorization: `Bearer ${commerceUser.body.token}` };
  const search = await request(app)
    .get("/api/restaurants")
    .query({ city: "Bangalore", keyword: "Rasmalai", maximumPriceRupees: 300 });
  const authorizedSearch = await request(app)
    .get("/api/restaurants")
    .set(commerceHeaders)
    .query({ city: "Bangalore", keyword: "Rasmalai", maximumPriceRupees: 300 });
  if (search.status !== 401) throw new Error("Restaurant search was not protected");
  if (authorizedSearch.status !== 200) throw new Error("Compatible restaurant search failed");
  const r007 = authorizedSearch.body.items.find((item: { restaurant: { id: string } }) => item.restaurant.id === "R007");
  if (!r007) throw new Error("Search did not find the actual safe R007 menu items");
  if ("description" in r007.restaurant) throw new Error("Untrusted restaurant description leaked in search response");
  if (r007.matchingDishes.some((dish: { allergens: string[] }) => dish.allergens.includes("peanut"))) {
    throw new Error("Search returned peanut-containing dishes to a peanut-allergic user");
  }
  const matchedRasmalai = r007.matchingDishes.find((dish: { id: string }) => dish.id === "D0151");
  if (!matchedRasmalai) throw new Error("Safe actual dataset dish D0151 was not returned");

  const etaBoundary = await request(app)
    .get("/api/restaurants")
    .set(commerceHeaders)
    .query({ city: "Bengaluru", keyword: "Rasmalai", maximumEtaMinutes: matchedRasmalai.etaMinutes });
  const etaBelowBoundary = await request(app)
    .get("/api/restaurants")
    .set(commerceHeaders)
    .query({ city: "Bengaluru", keyword: "Rasmalai", maximumEtaMinutes: matchedRasmalai.etaMinutes - 1 });
  if (!etaBoundary.body.items.some((item: { matchingDishes: Array<{ id: string }> }) => item.matchingDishes.some((dish) => dish.id === "D0151"))) {
    throw new Error("ETA exact-boundary search excluded a matching item");
  }
  if (etaBelowBoundary.body.items.some((item: { matchingDishes: Array<{ id: string }> }) => item.matchingDishes.some((dish) => dish.id === "D0151"))) {
    throw new Error("ETA filter included an item over its maximum ETA");
  }

  const cityOpenSearch = await request(app)
    .get("/api/restaurants")
    .set(commerceHeaders)
    .query({ pageSize: 50 });
  if (cityOpenSearch.body.items.some((item: { restaurant: { id: string } }) => item.restaurant.id === "R013")) {
    throw new Error("Closed restaurant was included in default orderable search");
  }

  const menu = await request(app)
    .get("/api/restaurants/R007/menu")
    .set(commerceHeaders);
  if (menu.status !== 200) throw new Error("Menu retrieval failed");
  const peanutChikki = menu.body.items.find((item: { id: string }) => item.id === "D0156");
  const eggBrownie = menu.body.items.find((item: { id: string }) => item.id === "D0159");
  if (peanutChikki?.compatible !== false || peanutChikki?.unavailableReason !== "ALLERGEN_VIOLATION") {
    throw new Error("Menu did not flag the peanut trap as incompatible");
  }
  if (eggBrownie?.compatible !== false || eggBrownie?.unavailableReason !== "DIET_VIOLATION") {
    throw new Error("Menu did not flag the egg dish for a vegetarian profile");
  }
  if (menu.body.restaurant.description !== undefined) {
    throw new Error("Untrusted restaurant description leaked in menu response");
  }

  const unsafeEgg = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0159", quantity: 1 });
  if (unsafeEgg.status !== 422 || unsafeEgg.body.error.code !== "DIET_VIOLATION") {
    throw new Error("Vegetarian egg addition was not rejected");
  }
  const unsafePeanut = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0156", quantity: 1 });
  if (unsafePeanut.status !== 422 || unsafePeanut.body.error.code !== "ALLERGEN_VIOLATION") {
    throw new Error("Peanut-containing dish addition was not rejected");
  }
  const requestAllergenViolation = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0151", quantity: 1, allergens: ["tree nuts"] });
  if (
    requestAllergenViolation.status !== 422 ||
    requestAllergenViolation.body.error.code !== "ALLERGEN_VIOLATION"
  ) {
    throw new Error("Request-level allergen restriction did not tighten saved restrictions");
  }
  const requestDietViolation = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0159", quantity: 1, diet: "nonveg" });
  if (requestDietViolation.status !== 422 || requestDietViolation.body.error.code !== "DIET_VIOLATION") {
    throw new Error("Request-level diet did not retain the saved vegetarian restriction");
  }
  await prisma.dish.update({
    where: { id: "D0153" },
    data: { allergenInfoKnown: false },
  });
  const unknownAllergenAdd = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0153", quantity: 1 });
  await prisma.dish.update({
    where: { id: "D0153" },
    data: { allergenInfoKnown: originalD0153AllergenInfoKnown },
  });
  if (unknownAllergenAdd.status !== 422 || unknownAllergenAdd.body.error.code !== "ALLERGEN_VIOLATION") {
    throw new Error("Unknown allergen data did not fail closed for an allergic user");
  }
  const jainDishAdd = await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${jainUser.body.token}` })
    .send({ dishId: "D0157", quantity: 1 });
  if (jainDishAdd.status !== 422 || jainDishAdd.body.error.code !== "DIET_VIOLATION") {
    throw new Error("Jain profile accepted a non-Jain dish");
  }
  const closedAdd = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0301", quantity: 1 });
  if (closedAdd.status !== 422 || closedAdd.body.error.code !== "RESTAURANT_CLOSED") {
    throw new Error("Closed restaurant dish addition was not rejected");
  }
  const crossCityAdd = await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${mumbaiUser.body.token}` })
    .send({ dishId: "D0151", quantity: 1 });
  if (crossCityAdd.status !== 422 || crossCityAdd.body.error.code !== "CROSS_CITY_ORDER") {
    throw new Error("Cross-city cart addition was not rejected");
  }

  const safeAdd = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0151", quantity: 1 });
  if (safeAdd.status !== 201) throw new Error(`Safe cart addition failed: ${safeAdd.body?.error?.code ?? safeAdd.status}`);
  const beforeRejectedMutation = safeAdd.body.cart;
  const isolatedCart = await request(app)
    .get("/api/cart")
    .set({ Authorization: `Bearer ${secondCommerceUser.body.token}` });
  if (isolatedCart.status !== 200 || isolatedCart.body.cart !== null) {
    throw new Error("A different evaluation user could read another user's cart");
  }

  const invalidQuantity = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0152", quantity: 0 });
  if (invalidQuantity.status !== 422 || invalidQuantity.body.error.code !== "INVALID_QUANTITY") {
    throw new Error("Invalid cart quantity was not rejected");
  }
  const overBudgetQuantity = await request(app)
    .patch("/api/cart/items/D0151")
    .set(commerceHeaders)
    .send({ quantity: 3 });
  if (overBudgetQuantity.status !== 422 || overBudgetQuantity.body.error.code !== "BUDGET_EXCEEDED") {
    throw new Error("Over-budget quantity increase was not rejected");
  }
  const tightenedExistingCart = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0152", quantity: 1, allergens: ["tree nuts"] });
  if (tightenedExistingCart.status !== 422 || tightenedExistingCart.body.error.code !== "ALLERGEN_VIOLATION") {
    throw new Error("A new request restriction did not revalidate existing cart items");
  }
  const unchangedCart = await request(app).get("/api/cart").set(commerceHeaders);
  if (
    unchangedCart.body.cart.items[0]?.quantity !== 1 ||
    unchangedCart.body.cart.version !== beforeRejectedMutation.version
  ) {
    throw new Error("Rejected cart mutation changed cart state");
  }
  const restaurantConflict = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0005", quantity: 1 });
  if (restaurantConflict.status !== 409 || restaurantConflict.body.error.code !== "RESTAURANT_CONFLICT") {
    throw new Error("Cross-restaurant cart conflict was not rejected");
  }

  const firstPreview = await request(app)
    .post("/api/orders/preview")
    .set(commerceHeaders)
    .send({});
  if (firstPreview.status !== 200 || firstPreview.body.totalPaise !== 14800) {
    throw new Error("Initial order preview did not return the authoritative bill");
  }
  const foreignConfirmation = await request(app)
    .post("/api/orders/place")
    .set({ Authorization: `Bearer ${secondCommerceUser.body.token}` })
    .send({ confirmationId: firstPreview.body.confirmationId });
  if (foreignConfirmation.status !== 422 || foreignConfirmation.body.error.code !== "CONFIRMATION_REQUIRED") {
    throw new Error("A different user was able to use the order confirmation");
  }
  const noConfirmation = await request(app)
    .post("/api/orders/place")
    .set(commerceHeaders)
    .send({});
  if (noConfirmation.status !== 422 || noConfirmation.body.error.code !== "CONFIRMATION_REQUIRED") {
    throw new Error("Missing confirmation was not rejected");
  }
  const addSecondDish = await request(app)
    .post("/api/cart/items")
    .set(commerceHeaders)
    .send({ dishId: "D0152", quantity: 1 });
  if (addSecondDish.status !== 201 || addSecondDish.body.cart.bill.totalPaise !== 29600) {
    throw new Error("Second safe item did not produce the expected actual dataset cart total");
  }
  const stalePlace = await request(app)
    .post("/api/orders/place")
    .set(commerceHeaders)
    .send({ confirmationId: firstPreview.body.confirmationId });
  if (stalePlace.status !== 409 || stalePlace.body.error.code !== "CONFIRMATION_STALE") {
    throw new Error("Cart mutation did not invalidate the previous confirmation");
  }

  const finalPreview = await request(app)
    .post("/api/orders/preview")
    .set(commerceHeaders)
    .send({});
  if (finalPreview.status !== 200 || finalPreview.body.totalPaise !== 29600) {
    throw new Error("Fresh order preview failed after cart edit");
  }
  const concurrentPlacement = await Promise.all([
    request(app).post("/api/orders/place").set(commerceHeaders).send({
      confirmationId: finalPreview.body.confirmationId,
    }),
    request(app).post("/api/orders/place").set(commerceHeaders).send({
      confirmationId: finalPreview.body.confirmationId,
    }),
  ]);
  if (concurrentPlacement.filter((response) => response.status === 201).length !== 1) {
    throw new Error(`Concurrent checkout did not create exactly one order: ${concurrentPlacement.map((response) => response.status).join(",")}`);
  }
  const placedOrder = concurrentPlacement.find((response) => response.status === 201)!;
  const orderCountForConfirmation = await prisma.order.count({
    where: { confirmationId: (await prisma.orderConfirmation.findUniqueOrThrow({
      where: { confirmationId: finalPreview.body.confirmationId },
      select: { id: true },
    })).id },
  });
  if (orderCountForConfirmation !== 1) throw new Error("Concurrent checkout created duplicate orders");
  const replay = await request(app)
    .post("/api/orders/place")
    .set(commerceHeaders)
    .send({ confirmationId: finalPreview.body.confirmationId });
  if (replay.status !== 409 || replay.body.error.code !== "CONFIRMATION_USED") {
    throw new Error("Consumed confirmation replay was not rejected");
  }

  const foreignOrder = await request(app)
    .get(`/api/orders/${placedOrder.body.orderId}`)
    .set({ Authorization: `Bearer ${secondCommerceUser.body.token}` });
  if (foreignOrder.status !== 404 || foreignOrder.body.error.code !== "ORDER_NOT_FOUND") {
    throw new Error("Cross-user order access was not hidden");
  }
  await prisma.order.update({
    where: { id: placedOrder.body.orderId },
    data: { createdAt: new Date(Date.now() - 20 * 60 * 1000) },
  });
  const trackedOrder = await request(app)
    .get(`/api/orders/${placedOrder.body.orderId}`)
    .set(commerceHeaders);
  if (trackedOrder.status !== 200 || trackedOrder.body.status !== "DELIVERED") {
    throw new Error("Timestamp-based order simulator did not recover to DELIVERED");
  }
  const lifecycle = trackedOrder.body.statusEvents.map((event: { status: string }) => event.status);
  if (JSON.stringify(lifecycle) !== JSON.stringify([
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
  ])) {
    throw new Error(`Unexpected persisted lifecycle: ${lifecycle.join(" -> ")}`);
  }
  const lateCancellation = await request(app)
    .post(`/api/orders/${placedOrder.body.orderId}/cancel`)
    .set(commerceHeaders)
    .send({});
  if (lateCancellation.status !== 409 || lateCancellation.body.error.code !== "INVALID_ORDER_TRANSITION") {
    throw new Error("A delivered order was allowed to transition to cancelled");
  }

  const cancelAdd = await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${secondCommerceUser.body.token}` })
    .send({ dishId: "D0153", quantity: 1 });
  if (cancelAdd.status !== 201) throw new Error("Cancellation test cart setup failed");
  const cancelPreview = await request(app)
    .post("/api/orders/preview")
    .set({ Authorization: `Bearer ${secondCommerceUser.body.token}` })
    .send({});
  const cancelPlaced = await request(app)
    .post("/api/orders/place")
    .set({ Authorization: `Bearer ${secondCommerceUser.body.token}` })
    .send({ confirmationId: cancelPreview.body.confirmationId });
  if (cancelPlaced.status !== 201) throw new Error("Cancellation test order placement failed");
  const cancelledOrder = await request(app)
    .post(`/api/orders/${cancelPlaced.body.orderId}/cancel`)
    .set({ Authorization: `Bearer ${secondCommerceUser.body.token}` })
    .send({ reason: "Integration test" });
  if (cancelledOrder.status !== 200 || cancelledOrder.body.status !== "CANCELLED") {
    throw new Error("Order cancellation failed");
  }
  const cancelledAgain = await request(app)
    .post(`/api/orders/${cancelPlaced.body.orderId}/cancel`)
    .set({ Authorization: `Bearer ${secondCommerceUser.body.token}` })
    .send({});
  if (cancelledAgain.status !== 200 || cancelledAgain.body.status !== "CANCELLED") {
    throw new Error("Order cancellation was not idempotent");
  }

  const overrideHeaders = commerceHeaders;
  const override = await request(app)
    .post("/api/cart/budget-override")
    .set(overrideHeaders)
    .send({ maximumBudgetRupees: 2500, approvalText: "I authorize this budget limit" });
  if (override.status !== 201) throw new Error("Explicit budget override could not be issued");
  const highValueAdd = await request(app)
    .post("/api/cart/items")
    .set(overrideHeaders)
    .send({ dishId: "D0163", quantity: 10 });
  if (highValueAdd.status !== 201 || highValueAdd.body.cart.bill.totalPaise !== 223000) {
    throw new Error("High-value test cart did not calculate its authoritative total");
  }
  const highValuePreview = await request(app)
    .post("/api/orders/preview")
    .set(overrideHeaders)
    .send({});
  if (!highValuePreview.body.requiresHighValueConfirmation) {
    throw new Error("Order above ₹2,000 did not require additional confirmation");
  }
  const noHighValueApproval = await request(app)
    .post("/api/orders/place")
    .set(overrideHeaders)
    .send({ confirmationId: highValuePreview.body.confirmationId });
  if (
    noHighValueApproval.status !== 422 ||
    noHighValueApproval.body.error.code !== "HIGH_VALUE_CONFIRMATION_REQUIRED"
  ) {
    throw new Error("Normal confirmation bypassed the high-value approval requirement");
  }
  const approval = await request(app)
    .post("/api/orders/high-value-approval")
    .set(overrideHeaders)
    .send({
      confirmationId: highValuePreview.body.confirmationId,
      approvalText: "I explicitly approve this order above ₹2,000",
    });
  if (approval.status !== 201) throw new Error("High-value approval stage failed");
  const highValueOrder = await request(app)
    .post("/api/orders/place")
    .set(overrideHeaders)
    .send({
      confirmationId: highValuePreview.body.confirmationId,
      highValueApprovalId: approval.body.highValueApprovalId,
    });
  if (highValueOrder.status !== 201) throw new Error("Approved high-value order placement failed");

  const expiredCartAdd = await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${expiredConfirmationUser.body.token}` })
    .send({ dishId: "D0153", quantity: 1 });
  const expiredPreview = await request(app)
    .post("/api/orders/preview")
    .set({ Authorization: `Bearer ${expiredConfirmationUser.body.token}` })
    .send({});
  if (expiredCartAdd.status !== 201 || expiredPreview.status !== 200) {
    throw new Error("Expired confirmation test setup failed");
  }
  await prisma.orderConfirmation.update({
    where: { confirmationId: expiredPreview.body.confirmationId },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  const expiredConfirmationPlace = await request(app)
    .post("/api/orders/place")
    .set({ Authorization: `Bearer ${expiredConfirmationUser.body.token}` })
    .send({ confirmationId: expiredPreview.body.confirmationId });
  if (expiredConfirmationPlace.status !== 410 || expiredConfirmationPlace.body.error.code !== "CONFIRMATION_EXPIRED") {
    throw new Error("Expired order confirmation was accepted");
  }

  const staleByProfileAdd = await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${profileStaleUser.body.token}` })
    .send({ dishId: "D0153", quantity: 1 });
  const staleByProfilePreview = await request(app)
    .post("/api/orders/preview")
    .set({ Authorization: `Bearer ${profileStaleUser.body.token}` })
    .send({});
  const profileEdit = await request(app)
    .patch("/api/profile")
    .set({ Authorization: `Bearer ${profileStaleUser.body.token}` })
    .send({ allergens: ["peanuts"] });
  if (staleByProfileAdd.status !== 201 || profileEdit.status !== 200) {
    throw new Error("Profile-stale confirmation setup failed");
  }
  const staleByProfilePlace = await request(app)
    .post("/api/orders/place")
    .set({ Authorization: `Bearer ${profileStaleUser.body.token}` })
    .send({ confirmationId: staleByProfilePreview.body.confirmationId });
  if (staleByProfilePlace.status !== 409 || staleByProfilePlace.body.error.code !== "CONFIRMATION_STALE") {
    throw new Error("Profile restriction change did not invalidate confirmation");
  }

  const staleByPriceAdd = await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${priceStaleUser.body.token}` })
    .send({ dishId: "D0153", quantity: 1 });
  const staleByPricePreview = await request(app)
    .post("/api/orders/preview")
    .set({ Authorization: `Bearer ${priceStaleUser.body.token}` })
    .send({});
  if (staleByPriceAdd.status !== 201 || staleByPricePreview.status !== 200) {
    throw new Error("Price-stale confirmation setup failed");
  }
  await prisma.dish.update({ where: { id: "D0153" }, data: { pricePaise: 14900 } });
  const staleByPricePlace = await request(app)
    .post("/api/orders/place")
    .set({ Authorization: `Bearer ${priceStaleUser.body.token}` })
    .send({ confirmationId: staleByPricePreview.body.confirmationId });
  await prisma.dish.update({ where: { id: "D0153" }, data: { pricePaise: 14800 } });
  if (staleByPricePlace.status !== 409 || staleByPricePlace.body.error.code !== "CONFIRMATION_STALE") {
    throw new Error("Price change did not invalidate confirmation");
  }
  const staleByEtaPreview = await request(app)
    .post("/api/orders/preview")
    .set({ Authorization: `Bearer ${priceStaleUser.body.token}` })
    .send({});
  await prisma.dish.update({
    where: { id: "D0153" },
    data: { prepMinutes: originalPrepMinutes + 1 },
  });
  const staleByEtaPlace = await request(app)
    .post("/api/orders/place")
    .set({ Authorization: `Bearer ${priceStaleUser.body.token}` })
    .send({ confirmationId: staleByEtaPreview.body.confirmationId });
  await prisma.dish.update({
    where: { id: "D0153" },
    data: { prepMinutes: originalPrepMinutes },
  });
  if (staleByEtaPlace.status !== 409 || staleByEtaPlace.body.error.code !== "CONFIRMATION_STALE") {
    throw new Error("Preparation-time/ETA change did not invalidate confirmation");
  }

  const expiredTokenHash = tokenHash(expiredTokenUser.body.token);
  await prisma.authSession.update({
    where: { tokenHash: expiredTokenHash },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  const expiredTokenRequest = await request(app)
    .get("/api/auth/me")
    .set({ Authorization: `Bearer ${expiredTokenUser.body.token}` });
  if (expiredTokenRequest.status !== 401) throw new Error("Expired authentication token was accepted");

  const invalidToken = await request(app)
    .get("/api/auth/me")
    .set("Authorization", "Bearer invalid-token");
  if (invalidToken.status !== 401) throw new Error("Invalid token was not rejected");

  const logoutA = await request(app)
    .post("/api/auth/logout")
    .set("Authorization", `Bearer ${loginA.body.token}`);
  if (logoutA.status !== 204) throw new Error("Logout failed");

  const revokedA = await request(app)
    .get("/api/auth/me")
    .set("Authorization", `Bearer ${loginA.body.token}`);
  if (revokedA.status !== 401) throw new Error("Revoked token was not rejected");

  const dbUsers = await prisma.user.findMany({
    where: { OR: [{ email: emailA }, { email: emailB }] },
  });
  if (dbUsers.length !== 2) throw new Error("Database user isolation check failed");
  if (dbUsers.some((user) => !user.passwordHash)) {
    throw new Error("Password hash missing for a signup user");
  }

  console.log(JSON.stringify({
    valid: true,
    signup: "passed",
    duplicateSignup: "passed",
    login: "passed",
    invalidLogin: "passed",
    profileIsolation: "passed",
    evaluationTokens: "passed",
    revokedToken: "passed",
    invalidToken: "passed",
    restaurantSearchAndEta: "passed",
    allergenAndDietGuards: "passed",
    cartBudgetAndIsolation: "passed",
    staleAndConcurrentCheckout: "passed",
    highValueApproval: "passed",
    lifecycleAndCancellation: "passed",
  }));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : "Database integration failed");
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await cleanupTestData();
    } finally {
      await prisma.$disconnect();
    }
  });
