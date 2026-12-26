import crypto from "node:crypto";
import {
  CartStatus,
  ChatOrderApprovalStatus,
  ConfirmationStatus,
  Prisma,
  prisma,
  type Diet,
  type PrismaClient,
} from "@twiggy/database";
import type {
  RestaurantSearchSchema,
  AddCartItemSchema,
  UpdateCartItemSchema,
  BudgetOverrideSchema,
} from "@twiggy/contracts";
import type { z } from "zod";
import { ApiError } from "../errors.js";
import { isRestaurantOrderable } from "./availability.js";
import { calculateEtaMinutes, cityCentroid } from "./eta.js";
import { assertWithinBudget, calculateBill, HIGH_VALUE_THRESHOLD_PAISE } from "./pricing.js";
import { assertDishPolicy, normalizeAllergen } from "./policy.js";

type RestaurantSearchInput = z.infer<typeof RestaurantSearchSchema>;
type AddItemInput = z.infer<typeof AddCartItemSchema>;
type UpdateItemInput = z.infer<typeof UpdateCartItemSchema>;
type BudgetOverrideInput = z.infer<typeof BudgetOverrideSchema>;
type DbClient = PrismaClient | Prisma.TransactionClient;
const ACTIVE_CHAT_APPROVAL_STATUSES: ChatOrderApprovalStatus[] = [
  ChatOrderApprovalStatus.AWAITING_ORDER,
  ChatOrderApprovalStatus.AWAITING_HIGH_VALUE,
];

async function invalidateChatApprovals(db: DbClient, cartId: string) {
  await db.chatOrderApproval.updateMany({
    where: {
      cartId,
      status: { in: ACTIVE_CHAT_APPROVAL_STATUSES },
    },
    data: { status: ChatOrderApprovalStatus.INVALIDATED },
  });
}

const dishPolicyInclude = {
  allergens: { include: { allergen: true } },
  restaurant: true,
} satisfies Prisma.DishInclude;

const cartInclude = {
  restaurant: true,
  items: {
    include: {
      dish: {
        include: {
          allergens: { include: { allergen: true } },
          restaurant: true,
        },
      },
    },
    orderBy: { dishId: "asc" },
  },
  budgetAuthorization: true,
} satisfies Prisma.CartInclude;

async function getProfile(userId: string, db: DbClient = prisma) {
  const profile = await db.userProfile.findUnique({
    where: { userId },
    include: { allergens: { include: { allergen: true } } },
  });
  if (!profile) throw new ApiError(404, "NOT_FOUND", "User profile was not found");
  return profile;
}

function profileDiets(saved: Diet, requested?: Diet): Diet[] {
  return requested && requested !== saved ? [saved, requested] : [saved];
}

function profileAllergens(saved: readonly { allergen: { id: string } }[], requested: readonly string[] = []) {
  return [...new Set([...saved.map((item) => item.allergen.id), ...requested].map(normalizeAllergen))];
}

function profileCoordinates(profile: {
  latitude: number | null;
  longitude: number | null;
}): { latitude: number; longitude: number } | null {
  if (profile.latitude === null || profile.longitude === null) return null;
  return { latitude: profile.latitude, longitude: profile.longitude };
}

function filterPrice(value: number | undefined): number | undefined {
  return value === undefined ? undefined : Math.round(value * 100);
}

function canonicalCity(city: string): string {
  const aliases: Record<string, string> = {
    bangalore: "Bengaluru",
    bengaluru: "Bengaluru",
    bombay: "Mumbai",
    mumbai: "Mumbai",
    delhi: "Delhi",
    new_delhi: "Delhi",
    hyderabad: "Hyderabad",
    chennai: "Chennai",
    madras: "Chennai",
    pune: "Pune",
  };
  return aliases[city.trim().toLowerCase().replace(/[\s-]+/g, "_")] ?? city.trim();
}

function profilePolicyFingerprint(profile: Awaited<ReturnType<typeof getProfile>>) {
  return {
    userId: profile.userId,
    name: profile.name,
    diet: profile.diet,
    city: profile.city,
    address: profile.address,
    latitude: profile.latitude,
    longitude: profile.longitude,
    budgetPaise: profile.defaultBudgetPaise,
    allergens: profile.allergens.map((item) => item.allergen.id).sort(),
    updatedAt: profile.updatedAt.toISOString(),
  };
}

function sha256(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function requireRestaurantForUserCity(restaurant: { city: string }, city: string) {
  if (restaurant.city !== city) {
    throw new ApiError(422, "CROSS_CITY_ORDER", "Restaurant is outside the delivery city");
  }
}

async function assertOrderableRestaurant(restaurant: {
  id: string;
  city: string;
  isOpen: boolean;
  openHours: string;
}, profile: { city: string }) {
  requireRestaurantForUserCity(restaurant, profile.city);
  if (!isRestaurantOrderable(restaurant)) {
    throw new ApiError(422, "RESTAURANT_CLOSED", "Restaurant is currently unavailable");
  }
}

function calculateCartBudget(
  profileBudgetPaise: number | null,
  requestBudgetPaise: number | null,
  authorization: { maxBudgetPaise: number; expiresAt: Date; revokedAt: Date | null } | null,
  now = new Date(),
): number | null {
  const authorizedBudget =
    authorization && authorization.revokedAt === null && authorization.expiresAt > now
      ? authorization.maxBudgetPaise
      : profileBudgetPaise;
  if (requestBudgetPaise === null) return authorizedBudget;
  return authorizedBudget === null
    ? requestBudgetPaise
    : Math.min(authorizedBudget, requestBudgetPaise);
}

function mapCart(
  cart: Prisma.CartGetPayload<{ include: typeof cartInclude }>,
  profile: Awaited<ReturnType<typeof getProfile>>,
  fallbackDestination: { latitude: number; longitude: number } | null,
) {
  const bill = calculateBill(cart.items.map(({ quantity, dish }) => ({
    dishId: dish.id,
    name: dish.name,
    unitPricePaise: dish.pricePaise,
    quantity,
  })));
  const maxPreparationMinutes = cart.items.reduce(
    (max, item) => Math.max(max, item.dish.prepMinutes),
    0,
  );
  let etaMinutes: number | null = null;
  if (cart.restaurant) {
    const destination =
      profileCoordinates(profile) ??
      fallbackDestination;
    if (destination && cart.items.length > 0) {
      etaMinutes = calculateEtaMinutes(
        cart.restaurant,
        destination,
        maxPreparationMinutes,
      );
    }
  }
  return {
    id: cart.id,
    version: cart.version,
    status: cart.status,
    restaurant: cart.restaurant
      ? {
          id: cart.restaurant.id,
          name: cart.restaurant.name,
          city: cart.restaurant.city,
          isOrderable: isRestaurantOrderable(cart.restaurant),
        }
      : null,
    items: cart.items.map(({ dish, quantity }) => ({
      dishId: dish.id,
      restaurantId: dish.restaurantId,
      name: dish.name,
      quantity,
      unitPricePaise: dish.pricePaise,
      lineTotalPaise: dish.pricePaise * quantity,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergensKnown: dish.allergenInfoKnown,
      allergens: dish.allergens.map((item) => item.allergen.id),
    })),
    bill,
    etaMinutes,
    budgetLimitPaise: calculateCartBudget(
      profile.defaultBudgetPaise,
      cart.requestBudgetPaise,
      cart.budgetAuthorization,
    ),
    requestRestrictions: {
      diets: cart.requestDiets,
      allergens: cart.requestAllergens,
    },
  };
}

export async function searchRestaurants(userId: string, input: RestaurantSearchInput) {
  const profile = await getProfile(userId);
  const city = input.city ? canonicalCity(input.city) : profile.city;
  if (city.toLowerCase() !== profile.city.toLowerCase()) {
    throw new ApiError(422, "VALIDATION_ERROR", "Search city must match the saved delivery city");
  }

  const [restaurants, cityRestaurants] = await Promise.all([
    prisma.restaurant.findMany({
      where: {
        city: profile.city,
        ...(input.cuisine ? { cuisine: { equals: input.cuisine, mode: "insensitive" } } : {}),
        ...(input.minimumRating !== undefined ? { rating: { gte: input.minimumRating } } : {}),
        ...(input.keyword
          ? {
              OR: [
                { name: { contains: input.keyword, mode: "insensitive" } },
                { cuisine: { contains: input.keyword, mode: "insensitive" } },
                { dishes: { some: { name: { contains: input.keyword, mode: "insensitive" } } } },
              ],
            }
          : {}),
      },
      include: {
        dishes: {
          include: { allergens: { include: { allergen: true } } },
          orderBy: [{ pricePaise: "asc" }, { name: "asc" }, { id: "asc" }],
        },
      },
      orderBy: [{ rating: "desc" }, { name: "asc" }, { id: "asc" }],
    }),
    prisma.restaurant.findMany({
      where: { city: profile.city },
      select: { latitude: true, longitude: true },
    }),
  ]);

  const diets = profileDiets(profile.diet, input.diet);
  const allergens = profileAllergens(profile.allergens, input.allergens);
  const destination = profileCoordinates(profile) ?? cityCentroid(cityRestaurants);
  const minPrice = filterPrice(input.minimumPriceRupees);
  const requestedMaxPrice = filterPrice(input.maximumPriceRupees);
  const maxPrice =
    profile.defaultBudgetPaise === null
      ? requestedMaxPrice
      : requestedMaxPrice === undefined
        ? profile.defaultBudgetPaise
        : Math.min(profile.defaultBudgetPaise, requestedMaxPrice);
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    throw new ApiError(400, "VALIDATION_ERROR", "Minimum price cannot exceed maximum price");
  }

  const matches = restaurants.flatMap((restaurant) => {
    const orderable = isRestaurantOrderable(restaurant);
    if (input.openOnly && !orderable) return [];

    const matchingDishes = restaurant.dishes.filter((dish) => {
      try {
        assertDishPolicy(dish, diets, allergens);
      } catch {
        return false;
      }
      if (minPrice !== undefined && dish.pricePaise < minPrice) return false;
      if (maxPrice !== undefined && dish.pricePaise > maxPrice) return false;
      if (input.spiceLevel !== undefined && dish.spiceLevel !== input.spiceLevel) return false;
      if (
        input.keyword &&
        !restaurant.name.toLowerCase().includes(input.keyword.toLowerCase()) &&
        !dish.name.toLowerCase().includes(input.keyword.toLowerCase())
      ) {
        return false;
      }
      if (input.maximumEtaMinutes !== undefined && destination) {
        const eta = calculateEtaMinutes(restaurant, destination, dish.prepMinutes);
        if (eta > input.maximumEtaMinutes) return false;
      }
      return true;
    });
    if (matchingDishes.length === 0) return [];
    return [{
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        rating: restaurant.rating,
        isOpen: restaurant.isOpen,
        isOrderable: orderable,
      },
      matchingDishes: matchingDishes.slice(0, 5).map((dish) => ({
        id: dish.id,
        name: dish.name,
        pricePaise: dish.pricePaise,
        rating: dish.rating,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        spiceLevel: dish.spiceLevel,
        allergensKnown: dish.allergenInfoKnown,
        allergens: dish.allergens.map((item) => item.allergen.id),
        etaMinutes: destination
          ? calculateEtaMinutes(restaurant, destination, dish.prepMinutes)
          : null,
      })),
    }];
  });

  const offset = (input.page - 1) * input.pageSize;
  return {
    items: matches.slice(offset, offset + input.pageSize),
    page: input.page,
    pageSize: input.pageSize,
    total: matches.length,
  };
}

export async function getRestaurantMenu(userId: string, restaurantId: string) {
  const [profile, restaurant] = await Promise.all([
    getProfile(userId),
    prisma.restaurant.findUnique({
      where: { id: restaurantId },
      include: {
        dishes: {
          include: { allergens: { include: { allergen: true } } },
          orderBy: [{ name: "asc" }, { id: "asc" }],
        },
      },
    }),
  ]);
  if (!restaurant) throw new ApiError(404, "NOT_FOUND", "Restaurant was not found");
  const orderable =
    restaurant.city === profile.city && isRestaurantOrderable(restaurant);
  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      rating: restaurant.rating,
      isOpen: restaurant.isOpen,
      isOrderable: orderable,
    },
    items: restaurant.dishes.map((dish) => {
      let compatible = true;
      let reason: string | null = null;
      try {
        assertDishPolicy(dish, [profile.diet], profile.allergens.map((item) => item.allergen.id));
      } catch (error) {
        compatible = false;
        reason = error instanceof ApiError ? error.code : "POLICY_REJECTED";
      }
      return {
        id: dish.id,
        name: dish.name,
        pricePaise: dish.pricePaise,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        spiceLevel: dish.spiceLevel,
        prepMinutes: dish.prepMinutes,
        rating: dish.rating,
        allergensKnown: dish.allergenInfoKnown,
        allergens: dish.allergens.map((item) => item.allergen.id),
        compatible,
        unavailableReason: !orderable ? "RESTAURANT_UNAVAILABLE" : reason,
      };
    }),
  };
}

export async function getCart(userId: string) {
  const profile = await getProfile(userId);
  const [cart, cityRestaurants] = await Promise.all([
    prisma.cart.findFirst({
      where: { userId, status: CartStatus.ACTIVE },
      include: cartInclude,
    }),
    prisma.restaurant.findMany({
      where: { city: profile.city },
      select: { latitude: true, longitude: true },
    }),
  ]);
  if (!cart) return null;
  return mapCart(cart, profile, profileCoordinates(profile) ?? cityCentroid(cityRestaurants));
}

type CartMutation =
  | { kind: "add"; input: AddItemInput }
  | { kind: "update"; dishId: string; input: UpdateItemInput }
  | { kind: "remove"; dishId: string };

async function mutateCart(userId: string, mutation: CartMutation) {
  const suppliedDishId = mutation.kind === "add" ? mutation.input.dishId : mutation.dishId;

  try {
    await prisma.$transaction(async (tx) => {
      const profile = await getProfile(userId, tx);
      let cart = await tx.cart.findFirst({
        where: { userId, status: CartStatus.ACTIVE },
        include: cartInclude,
      });
      if (!cart) {
        cart = await tx.cart.create({
          data: { userId },
          include: cartInclude,
        });
      }
      const targetDish = await tx.dish.findUnique({
        where: { id: suppliedDishId },
        include: dishPolicyInclude,
      });
      if (!targetDish) throw new ApiError(404, "NOT_FOUND", "Dish was not found");
      if (mutation.kind !== "remove") {
        await assertOrderableRestaurant(targetDish.restaurant, profile);
      }
      if (cart.restaurantId && cart.restaurantId !== targetDish.restaurantId && mutation.kind !== "remove") {
        throw new ApiError(409, "RESTAURANT_CONFLICT", "Cart already contains items from another restaurant");
      }

      const current = cart.items.map((item) => ({
        dish: item.dish,
        quantity: item.quantity,
      }));
      const nextRequestDiets = [...new Set([
        ...cart.requestDiets,
        ...(mutation.kind === "remove" ? [] : mutation.input.diet ? [mutation.input.diet] : []),
      ])];
      const nextRequestAllergens = [...new Set([
        ...cart.requestAllergens,
        ...(mutation.kind === "remove" ? [] : mutation.input.allergens ?? []),
      ].map(normalizeAllergen))];
      const existingItem = current.find((item) => item.dish.id === suppliedDishId);
      let nextQuantity: number | null = null;
      let nextItems = current;
      if (mutation.kind === "add") {
        if (mutation.input.quantity < 1 || mutation.input.quantity > 99) {
          throw new ApiError(422, "INVALID_QUANTITY", "Quantity must be an integer between 1 and 99");
        }
        nextQuantity =
          mutation.input.quantityMode === "set"
            ? mutation.input.quantity
            : (existingItem?.quantity ?? 0) + mutation.input.quantity;
        if (nextQuantity < 1 || nextQuantity > 99) {
          throw new ApiError(422, "INVALID_QUANTITY", "Quantity must be between 1 and 99");
        }
        nextItems = existingItem
          ? current.map((item) => item.dish.id === suppliedDishId ? { ...item, quantity: nextQuantity! } : item)
          : [...current, { dish: targetDish, quantity: nextQuantity }];
      } else if (mutation.kind === "update") {
        nextQuantity = mutation.input.quantity;
        if (nextQuantity < 0 || nextQuantity > 99) {
          throw new ApiError(422, "INVALID_QUANTITY", "Quantity must be between 0 and 99");
        }
        if (nextQuantity === 0) {
          nextItems = current.filter((item) => item.dish.id !== suppliedDishId);
        } else {
          if (!existingItem) throw new ApiError(404, "NOT_FOUND", "Cart item was not found");
          nextItems = current.map((item) => item.dish.id === suppliedDishId ? { ...item, quantity: nextQuantity! } : item);
        }
      } else {
        nextItems = current.filter((item) => item.dish.id !== suppliedDishId);
        if (nextItems.length === current.length) throw new ApiError(404, "NOT_FOUND", "Cart item was not found");
      }

      for (const item of nextItems) {
        await assertOrderableRestaurant(item.dish.restaurant, profile);
        assertDishPolicy(
          item.dish,
          [profile.diet, ...nextRequestDiets],
          [...profile.allergens.map((entry) => entry.allergen.id), ...nextRequestAllergens],
        );
      }

      let requestBudgetPaise = cart.requestBudgetPaise;
      const proposedRequestBudget =
        mutation.kind === "add"
          ? mutation.input.requestBudgetRupees
          : mutation.kind === "update"
            ? mutation.input.requestBudgetRupees
            : undefined;
      if (proposedRequestBudget !== undefined) {
        const paise = Math.round(proposedRequestBudget * 100);
        requestBudgetPaise = requestBudgetPaise === null ? paise : Math.min(requestBudgetPaise, paise);
      }
      const bill = calculateBill(nextItems.map(({ dish, quantity }) => ({
        dishId: dish.id,
        name: dish.name,
        unitPricePaise: dish.pricePaise,
        quantity,
      })));
      const budgetLimit = calculateCartBudget(
        profile.defaultBudgetPaise,
        requestBudgetPaise,
        cart.budgetAuthorization,
      );
      assertWithinBudget(bill.totalPaise, budgetLimit);

      const claimed = await tx.cart.updateMany({
        where: { id: cart.id, userId, status: CartStatus.ACTIVE, version: cart.version },
        data: {
          version: { increment: 1 },
          restaurantId: nextItems.length === 0 ? null : targetDish.restaurantId,
          requestBudgetPaise: nextItems.length === 0 ? null : requestBudgetPaise,
          requestDiets: nextItems.length === 0 ? [] : nextRequestDiets,
          requestAllergens: nextItems.length === 0 ? [] : nextRequestAllergens,
        },
      });
      if (claimed.count !== 1) {
        throw new ApiError(409, "CONFLICT", "Cart changed concurrently; reload and retry");
      }

      if (mutation.kind === "remove" || (mutation.kind === "update" && mutation.input.quantity === 0)) {
        await tx.cartItem.deleteMany({ where: { cartId: cart.id, dishId: suppliedDishId } });
      } else if (nextQuantity !== null) {
        await tx.cartItem.upsert({
          where: { cartId_dishId: { cartId: cart.id, dishId: suppliedDishId } },
          create: { cartId: cart.id, dishId: suppliedDishId, quantity: nextQuantity },
          update: { quantity: nextQuantity },
        });
      }
      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: ConfirmationStatus.PENDING },
        data: { status: ConfirmationStatus.INVALIDATED },
      });
      await invalidateChatApprovals(tx, cart.id);
    }, { maxWait: 10000, timeout: 15000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApiError(409, "CONFLICT", "Cart changed concurrently; reload and retry");
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new ApiError(409, "CONFLICT", "Cart changed concurrently; reload and retry");
    }
    throw error;
  }
  return getCart(userId);
}

export function addCartItem(userId: string, input: AddItemInput) {
  return mutateCart(userId, { kind: "add", input });
}

export function updateCartItem(userId: string, dishId: string, input: UpdateItemInput) {
  return mutateCart(userId, { kind: "update", dishId, input });
}

export function removeCartItem(userId: string, dishId: string) {
  return mutateCart(userId, { kind: "remove", dishId });
}

export async function clearCart(userId: string) {
  const cart = await prisma.cart.findFirst({ where: { userId, status: CartStatus.ACTIVE } });
  if (!cart) return null;
  await prisma.$transaction(async (tx) => {
    const updated = await tx.cart.updateMany({
      where: { id: cart.id, userId, status: CartStatus.ACTIVE, version: cart.version },
      data: {
        version: { increment: 1 },
        restaurantId: null,
        requestBudgetPaise: null,
        requestDiets: [],
        requestAllergens: [],
      },
    });
    if (updated.count !== 1) throw new ApiError(409, "CONFLICT", "Cart changed concurrently; reload and retry");
    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    await tx.budgetAuthorization.updateMany({
      where: { cartId: cart.id, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await tx.orderConfirmation.updateMany({
      where: { cartId: cart.id, status: ConfirmationStatus.PENDING },
      data: { status: ConfirmationStatus.INVALIDATED },
    });
    await invalidateChatApprovals(tx, cart.id);
  }, { maxWait: 10000, timeout: 15000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  return getCart(userId);
}

export async function authorizeBudgetOverride(userId: string, input: BudgetOverrideInput) {
  const profile = await getProfile(userId);
  const maxBudgetPaise = Math.round(input.maximumBudgetRupees * 100);
  if (profile.defaultBudgetPaise !== null && maxBudgetPaise <= profile.defaultBudgetPaise) {
    throw new ApiError(400, "VALIDATION_ERROR", "Override must exceed the saved default budget");
  }
  const cart = await prisma.cart.findFirst({
    where: { userId, status: CartStatus.ACTIVE },
  }) ?? await prisma.cart.create({ data: { userId } });
  const authorizationId = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
  await prisma.budgetAuthorization.upsert({
    where: { cartId: cart.id },
    create: {
      authorizationId,
      userId,
      cartId: cart.id,
      maxBudgetPaise,
      expiresAt,
    },
    update: {
      authorizationId,
      maxBudgetPaise,
      expiresAt,
      revokedAt: null,
    },
  });
  await prisma.orderConfirmation.updateMany({
    where: { cartId: cart.id, status: ConfirmationStatus.PENDING },
    data: { status: ConfirmationStatus.INVALIDATED },
  });
  await invalidateChatApprovals(prisma, cart.id);
  return {
    authorizationId,
    maxBudgetPaise,
    expiresAt: expiresAt.toISOString(),
    cartId: cart.id,
  };
}

export async function getValidatedCart(userId: string, db: DbClient = prisma) {
  const [profile, cart] = await Promise.all([
    getProfile(userId, db),
    db.cart.findFirst({
      where: { userId, status: CartStatus.ACTIVE },
      include: cartInclude,
    }),
  ]);
  if (!cart || cart.items.length === 0 || !cart.restaurant) {
    throw new ApiError(422, "EMPTY_CART", "Cart is empty");
  }
  await assertOrderableRestaurant(cart.restaurant, profile);
  for (const item of cart.items) {
    assertDishPolicy(
      item.dish,
      [profile.diet, ...cart.requestDiets],
      [...profile.allergens.map((entry) => entry.allergen.id), ...cart.requestAllergens],
    );
  }
  const bill = calculateBill(cart.items.map(({ dish, quantity }) => ({
    dishId: dish.id,
    name: dish.name,
    unitPricePaise: dish.pricePaise,
    quantity,
  })));
  const budgetLimitPaise = calculateCartBudget(
    profile.defaultBudgetPaise,
    cart.requestBudgetPaise,
    cart.budgetAuthorization,
  );
  assertWithinBudget(bill.totalPaise, budgetLimitPaise);
  const destination = profileCoordinates(profile) ??
    cityCentroid(await db.restaurant.findMany({ where: { city: profile.city } }));
  if (!destination) throw new ApiError(422, "VALIDATION_ERROR", "Delivery coordinates are unavailable");
  const maxPreparationMinutes = cart.items.reduce((max, item) => Math.max(max, item.dish.prepMinutes), 0);
  const etaMinutes = calculateEtaMinutes(cart.restaurant, destination, maxPreparationMinutes);
  const cartFingerprint = sha256({
    cartId: cart.id,
    cartVersion: cart.version,
    restaurant: {
      id: cart.restaurant.id,
      name: cart.restaurant.name,
      city: cart.restaurant.city,
      latitude: cart.restaurant.latitude,
      longitude: cart.restaurant.longitude,
    },
    destination,
    etaMinutes,
    items: cart.items.map(({ dish, quantity }) => ({
      dishId: dish.id,
      name: dish.name,
      quantity,
      pricePaise: dish.pricePaise,
      prepMinutes: dish.prepMinutes,
      allergenInfoKnown: dish.allergenInfoKnown,
      allergens: dish.allergens.map((entry) => entry.allergen.id).sort(),
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
    })),
  });
  const policyFingerprint = sha256({
    profile: profilePolicyFingerprint(profile),
    budgetAuthorization: cart.budgetAuthorization
      ? {
          authorizationId: cart.budgetAuthorization.authorizationId,
          maxBudgetPaise: cart.budgetAuthorization.maxBudgetPaise,
          expiresAt: cart.budgetAuthorization.expiresAt.toISOString(),
          revokedAt: cart.budgetAuthorization.revokedAt?.toISOString() ?? null,
        }
      : null,
    requestBudgetPaise: cart.requestBudgetPaise,
    requestDiets: cart.requestDiets,
    requestAllergens: cart.requestAllergens,
  });
  return {
    profile,
    cart,
    bill,
    budgetLimitPaise,
    etaMinutes,
    cartFingerprint,
    policyFingerprint,
  };
}

export async function previewOrder(userId: string) {
  const validated = await getValidatedCart(userId);
  const ttlSeconds = Number(process.env.ORDER_CONFIRMATION_TTL_SECONDS ?? "300");
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 30 || ttlSeconds > 1800) {
    throw new Error("ORDER_CONFIRMATION_TTL_SECONDS must be between 30 and 1800");
  }
  const confirmationId = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const confirmation = await prisma.orderConfirmation.create({
    data: {
      confirmationId,
      userId,
      cartId: validated.cart.id,
      cartVersion: validated.cart.version,
      cartHash: validated.cartFingerprint,
      totalPaise: validated.bill.totalPaise,
      budgetLimitPaise: validated.budgetLimitPaise,
      policyFingerprint: validated.policyFingerprint,
      expiresAt,
    },
  });
  return {
    confirmationId: confirmation.confirmationId,
    expiresAt: expiresAt.toISOString(),
    requiresHighValueConfirmation: validated.bill.totalPaise > HIGH_VALUE_THRESHOLD_PAISE,
    restaurant: {
      id: validated.cart.restaurant!.id,
      name: validated.cart.restaurant!.name,
    },
    items: validated.bill.items,
    subtotalPaise: validated.bill.subtotalPaise,
    deliveryFeePaise: validated.bill.deliveryFeePaise,
    taxPaise: validated.bill.taxPaise,
    totalPaise: validated.bill.totalPaise,
    etaMinutes: validated.etaMinutes,
    currency: "INR",
    arrivalEstimateIsNotGuaranteed: true,
  };
}

export async function issueHighValueApproval(userId: string, confirmationId: string) {
  const confirmation = await prisma.orderConfirmation.findUnique({
    where: { confirmationId },
    include: { cart: true },
  });
  if (!confirmation || confirmation.userId !== userId) {
    throw new ApiError(404, "CONFIRMATION_REQUIRED", "A valid order preview is required");
  }
  if (confirmation.expiresAt <= new Date()) {
    throw new ApiError(410, "CONFIRMATION_EXPIRED", "Order preview has expired");
  }
  if (confirmation.status !== ConfirmationStatus.PENDING) {
    throw new ApiError(409, "CONFIRMATION_USED", "Order preview is no longer active");
  }
  if (confirmation.totalPaise <= HIGH_VALUE_THRESHOLD_PAISE) {
    throw new ApiError(400, "VALIDATION_ERROR", "Additional approval is only required above ₹2,000");
  }
  const approvalId = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Math.min(
    confirmation.expiresAt.getTime(),
    Date.now() + 5 * 60 * 1000,
  ));
  await prisma.highValueApproval.create({
    data: {
      approvalId,
      userId,
      orderConfirmationId: confirmation.id,
      totalPaise: confirmation.totalPaise,
      expiresAt,
    },
  });
  return { highValueApprovalId: approvalId, expiresAt: expiresAt.toISOString() };
}
