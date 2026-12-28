import "dotenv/config";
import crypto from "node:crypto";
import cors from "cors";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { z } from "zod";
import {
  SignupSchema,
  LoginSchema,
  EvalTokenSchema,
  ProfilePatchSchema,
  rupeesToPaiseBoundary,
  RestaurantSearchSchema,
  AddCartItemSchema,
  UpdateCartItemSchema,
  BudgetOverrideSchema,
  PreviewOrderSchema,
  HighValueApprovalSchema,
  PlaceOrderSchema,
  CancelOrderSchema,
} from "@twiggy/contracts";
import { ChatOrderApprovalStatus, Diet, prisma } from "@twiggy/database";
import { ApiError } from "./errors.js";
import {
  issueSession,
  requireAuth,
  revokeSession,
  type AuthenticatedRequest,
} from "./auth.js";
import {
  addCartItem,
  authorizeBudgetOverride,
  clearCart,
  getCart,
  getRestaurantMenu,
  issueHighValueApproval,
  previewOrder,
  removeCartItem,
  searchRestaurants,
  updateCartItem,
} from "./commerce/service.js";
import { isRestaurantOrderable } from "./commerce/availability.js";
import { cancelOrder, listOrders, placeOrder, trackOrder } from "./commerce/orders.js";
import { createMcpRequestHandler } from "./mcp.js";
import {
  createChatApprovalHandler,
  createChatHandler,
  type ChatHandlerOptions,
} from "./chat.js";

const datasetCities = new Set([
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
]);

function normalizeCity(city: string) {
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
  const key = city.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const normalized = aliases[key];
  return normalized && datasetCities.has(normalized) ? normalized : null;
}

function toPublicUser(user: {
  id: string;
  email: string;
  name: string;
  isEvaluation: boolean;
  profile: {
    name: string;
    diet: Diet;
    city: string;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
    defaultBudgetPaise: number | null;
    allergens: Array<{ allergen: { id: string } }>;
  } | null;
}) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    isEvaluation: user.isEvaluation,
    isAdmin: isAdmin(user),
    profile: user.profile
      ? {
          name: user.profile.name,
          diet: user.profile.diet,
          city: user.profile.city,
          address: user.profile.address,
          coordinates:
            user.profile.latitude !== null && user.profile.longitude !== null
              ? { latitude: user.profile.latitude, longitude: user.profile.longitude }
              : null,
          defaultBudgetPaise: user.profile.defaultBudgetPaise,
          allergens: user.profile.allergens.map((item) => item.allergen.id),
        }
      : null,
  };
}

async function publicUserById(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      profile: {
        include: { allergens: { include: { allergen: true } } },
      },
    },
  });
  return user ? toPublicUser(user) : null;
}

function parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Invalid request body", result.error.flatten());
  }
  return result.data;
}

function isAdmin(user: { id: string; isEvaluation: boolean }) {
  return !user.isEvaluation && (process.env.ADMIN_USER_IDS ?? "").split(",").some(id => id.trim() === user.id);
}

function asyncRoute(handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function pathParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

export function createApp(options: { chat?: ChatHandlerOptions } = {}) {
  const app = express();
  const allowedOrigins = (process.env.WEB_ORIGIN ?? "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);

  if (process.env.RENDER === "true") app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(new ApiError(403, "FORBIDDEN", "Origin is not allowed"));
        }
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });
  const evalLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });
  const chatLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });

  app.get("/api/admin/overview", requireAuth, asyncRoute(async (req, res) => {
    const userId = (req as AuthenticatedRequest).auth?.userId;
    const admin = userId && isAdmin({ id: userId, isEvaluation: false }) &&
      await prisma.user.findFirst({ where: { id: userId, isEvaluation: false }, select: { id: true } });
    if (!admin) {
      throw new ApiError(403, "FORBIDDEN", "Administrator access required");
    }
    const [users, restaurants, dishes, statuses, recent] = await Promise.all([
      prisma.user.count(),
      prisma.restaurant.findMany({ select: { isOpen: true, openHours: true } }),
      prisma.dish.count(),
      prisma.order.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.order.findMany({ orderBy: { createdAt: "desc" }, take: 5,
        select: { createdAt: true, status: true, totalPaise: true } }),
    ]);
    const now = new Date();
    res.set("Cache-Control", "private, no-store").json({
      users, restaurants: restaurants.length, dishes,
      available: restaurants.filter(r => isRestaurantOrderable(r, now)).length,
      orders: statuses.reduce((sum, row) => sum + row._count._all, 0),
      statuses: statuses.map(row => ({ status: row.status, count: row._count._all })),
      recent: recent.map(row => ({ status: row.status, totalPaise: row.totalPaise,
        day: row.createdAt.toISOString().slice(0, 10) })),
    });
  }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "twiggy-genie" });
  });

  app.post(
    "/api/auth/signup",
    authLimiter,
    asyncRoute(async (req, res) => {
      const body = parseBody(SignupSchema, req.body);
      const normalizedCity = body.city ? normalizeCity(body.city) : null;
      if (body.city && !normalizedCity) {
        throw new ApiError(400, "VALIDATION_ERROR", "City is not supported", {
          supportedCities: [...datasetCities],
        });
      }

      res.locals.signupStage = "lookup";
      const existing = await prisma.user.findUnique({
        where: { email: body.email },
        select: { id: true },
      });
      if (existing) {
        throw new ApiError(409, "CONFLICT", "An account with this email already exists");
      }

      res.locals.signupStage = "hash";
      const passwordHash = await bcrypt.hash(body.password, 12);
      res.locals.signupStage = "create";
      const user = await prisma.user.create({
        data: {
          email: body.email,
          name: body.name,
          passwordHash,
          profile: {
            create: {
              name: body.name,
              diet: body.diet ?? "veg",
              city: normalizedCity ?? body.city ?? "",
              ...(body.address !== undefined ? { address: body.address } : {}),
              ...(body.latitude !== undefined ? { latitude: body.latitude } : {}),
              ...(body.longitude !== undefined ? { longitude: body.longitude } : {}),
              defaultBudgetPaise: rupeesToPaiseBoundary(body.budget) ?? null,
              allergens: {
                create: (body.allergens ?? []).map((allergenId) => ({
                  allergen: {
                    connectOrCreate: {
                      where: { id: allergenId },
                      create: {
                        id: allergenId,
                        name: allergenId.replaceAll("_", " "),
                      },
                    },
                  },
                })),
              },
            },
          },
        },
      });
      res.locals.signupStage = "session";
      const issued = await issueSession(user.id);
      res.locals.signupStage = "profile";
      const publicUser = await publicUserById(user.id);
      res.status(201).json({
        token: issued.token,
        expiresAt: issued.expiresAt.toISOString(),
        user: publicUser,
      });
    }),
  );

  app.get(
    "/api/restaurants",
    requireAuth,
    asyncRoute(async (req, res) => {
      const input = parseBody(RestaurantSearchSchema, req.query);
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json(await searchRestaurants(auth.userId, input));
    }),
  );

  app.get(
    "/api/restaurants/:restaurantId/menu",
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json(await getRestaurantMenu(auth.userId, pathParam(req.params.restaurantId)));
    }),
  );

  app.get(
    "/api/cart",
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json({ cart: await getCart(auth.userId) });
    }),
  );

  app.post(
    "/api/cart/items",
    requireAuth,
    asyncRoute(async (req, res) => {
      const input = parseBody(AddCartItemSchema, req.body);
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.status(201).json({ cart: await addCartItem(auth.userId, input) });
    }),
  );

  app.patch(
    "/api/cart/items/:dishId",
    requireAuth,
    asyncRoute(async (req, res) => {
      const input = parseBody(UpdateCartItemSchema, req.body);
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json({ cart: await updateCartItem(auth.userId, pathParam(req.params.dishId), input) });
    }),
  );

  app.delete(
    "/api/cart/items/:dishId",
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json({ cart: await removeCartItem(auth.userId, pathParam(req.params.dishId)) });
    }),
  );

  app.delete(
    "/api/cart",
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json({ cart: await clearCart(auth.userId) });
    }),
  );

  app.post(
    "/api/cart/budget-override",
    requireAuth,
    asyncRoute(async (req, res) => {
      const input = parseBody(BudgetOverrideSchema, req.body);
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.status(201).json(await authorizeBudgetOverride(auth.userId, input));
    }),
  );

  app.post(
    "/api/orders/preview",
    requireAuth,
    asyncRoute(async (req, res) => {
      parseBody(PreviewOrderSchema, req.body ?? {});
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json(await previewOrder(auth.userId));
    }),
  );

  app.post(
    "/api/orders/high-value-approval",
    requireAuth,
    asyncRoute(async (req, res) => {
      const input = parseBody(HighValueApprovalSchema, req.body);
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.status(201).json(await issueHighValueApproval(auth.userId, input.confirmationId));
    }),
  );

  app.post(
    "/api/orders/place",
    requireAuth,
    asyncRoute(async (req, res) => {
      const input = parseBody(PlaceOrderSchema, req.body);
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      if (!input.confirmationId) {
        throw new ApiError(422, "CONFIRMATION_REQUIRED", "A valid order preview is required");
      }
      res.status(201).json(await placeOrder(auth.userId, input.confirmationId, input.highValueApprovalId));
    }),
  );

  app.get(
    "/api/orders",
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json({ orders: await listOrders(auth.userId) });
    }),
  );

  app.post(
    "/api/orders/:orderId/cancel",
    requireAuth,
    asyncRoute(async (req, res) => {
      const input = parseBody(CancelOrderSchema, req.body ?? {});
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json(await cancelOrder(auth.userId, pathParam(req.params.orderId), input.reason));
    }),
  );

  app.get(
    "/api/orders/:orderId",
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      res.json(await trackOrder(auth.userId, pathParam(req.params.orderId)));
    }),
  );

  app.all("/mcp", requireAuth, createMcpRequestHandler());

  app.post(
    "/api/chat",
    requireAuth,
    chatLimiter,
    createChatHandler(options.chat),
  );

  app.post(
    "/api/chat/approval",
    requireAuth,
    chatLimiter,
    createChatApprovalHandler(),
  );

  app.post(
    "/api/auth/login",
    authLimiter,
    asyncRoute(async (req, res) => {
      const body = parseBody(LoginSchema, req.body);
      const user = await prisma.user.findUnique({
        where: { email: body.email },
        select: { id: true, passwordHash: true },
      });
      if (!user?.passwordHash || !(await bcrypt.compare(body.password, user.passwordHash))) {
        throw new ApiError(401, "UNAUTHORIZED", "Invalid email or password");
      }
      const issued = await issueSession(user.id);
      res.json({
        token: issued.token,
        expiresAt: issued.expiresAt.toISOString(),
        user: await publicUserById(user.id),
      });
    }),
  );

  app.post(
    "/api/auth/logout",
    requireAuth,
    asyncRoute(async (req, res) => {
      const header = req.headers.authorization;
      const token = header?.slice("Bearer ".length).trim();
      if (token) await revokeSession(token);
      res.status(204).send();
    }),
  );

  app.get(
    "/api/auth/me",
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      const user = await publicUserById(auth.userId);
      if (!user) throw new ApiError(404, "NOT_FOUND", "User not found");
      res.json({ user });
    }),
  );

  app.get(
    "/api/profile",
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      const user = await publicUserById(auth.userId);
      if (!user) throw new ApiError(404, "NOT_FOUND", "User not found");
      res.json({ profile: user.profile });
    }),
  );

  app.patch(
    "/api/profile",
    requireAuth,
    asyncRoute(async (req, res) => {
      const body = parseBody(ProfilePatchSchema, req.body);
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");

      if (body.city) {
        const normalizedCity = normalizeCity(body.city);
        if (!normalizedCity) {
          throw new ApiError(400, "VALIDATION_ERROR", "City is not supported", {
            supportedCities: [...datasetCities],
          });
        }
        body.city = normalizedCity;
      }

      if (body.name) {
        await prisma.user.update({
          where: { id: auth.userId },
          data: { name: body.name },
        });
      }
      const profileUpdate: Promise<unknown>[] = [];
      if (body.name) profileUpdate.push(prisma.userProfile.update({ where: { userId: auth.userId }, data: { name: body.name } }));
      if (body.address !== undefined) profileUpdate.push(prisma.userProfile.update({ where: { userId: auth.userId }, data: { address: body.address } }));
      if (body.city) profileUpdate.push(prisma.userProfile.update({ where: { userId: auth.userId }, data: { city: body.city } }));
      if (body.latitude !== undefined) profileUpdate.push(prisma.userProfile.update({ where: { userId: auth.userId }, data: { latitude: body.latitude } }));
      if (body.longitude !== undefined) profileUpdate.push(prisma.userProfile.update({ where: { userId: auth.userId }, data: { longitude: body.longitude } }));
      if (body.diet) profileUpdate.push(prisma.userProfile.update({ where: { userId: auth.userId }, data: { diet: body.diet } }));
      if (body.budget !== undefined) {
        profileUpdate.push(prisma.userProfile.update({
          where: { userId: auth.userId },
          data: {
            defaultBudgetPaise:
              body.budget === null ? null : Math.round(body.budget * 100),
          },
        }));
      }
      await Promise.all(profileUpdate);
      if (body.allergens) {
        const profile = await prisma.userProfile.findUnique({
          where: { userId: auth.userId },
          select: { id: true },
        });
        if (!profile) throw new ApiError(404, "NOT_FOUND", "Profile not found");
        await prisma.allergen.createMany({
          data: body.allergens.map((allergenId) => ({
            id: allergenId,
            name: allergenId.replaceAll("_", " "),
          })),
          skipDuplicates: true,
        });
        await prisma.userProfileAllergen.deleteMany({ where: { profileId: profile.id } });
        await prisma.userProfileAllergen.createMany({
          data: body.allergens.map((allergenId) => ({
            profileId: profile.id,
            allergenId,
          })),
          skipDuplicates: true,
        });
      }
      await prisma.orderConfirmation.updateMany({
        where: { userId: auth.userId, status: "PENDING" },
        data: { status: "INVALIDATED" },
      });
      await prisma.chatOrderApproval.updateMany({
        where: {
          userId: auth.userId,
          status: {
            in: [
              ChatOrderApprovalStatus.AWAITING_ORDER,
              ChatOrderApprovalStatus.AWAITING_HIGH_VALUE,
            ],
          },
        },
        data: { status: ChatOrderApprovalStatus.INVALIDATED },
      });

      const user = await publicUserById(auth.userId);
      res.json({ profile: user?.profile ?? null });
    }),
  );

  app.post(
    "/api/eval/token",
    evalLimiter,
    asyncRoute(async (req, res) => {
      const body = parseBody(EvalTokenSchema, req.body);
      const city = normalizeCity(body.city);
      if (!city) {
        throw new ApiError(400, "VALIDATION_ERROR", "City is not supported", {
          supportedCities: [...datasetCities],
        });
      }
      const suffix = crypto.randomBytes(12).toString("hex");
      const email = `eval-${crypto.randomUUID()}-${suffix}@example.invalid`;
      const user = await prisma.user.create({
        data: {
          email,
          name: "Evaluation User",
          isEvaluation: true,
          profile: {
            create: {
              name: "Evaluation User",
              diet: body.diet,
              city,
              defaultBudgetPaise: rupeesToPaiseBoundary(body.budget) ?? null,
              allergens: {
                create: (body.allergens ?? []).map((allergenId) => ({
                  allergen: {
                    connectOrCreate: {
                      where: { id: allergenId },
                      create: {
                        id: allergenId,
                        name: allergenId.replaceAll("_", " "),
                      },
                    },
                  },
                })),
              },
            },
          },
        },
      });
      const issued = await issueSession(user.id);
      res.status(201).json({ token: issued.token });
    }),
  );

  app.use((_req, res) => {
    res.status(404).json({
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
    });
  });

  const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
    void next;
    if (error instanceof ApiError) {
      res.status(error.status).json({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      });
      return;
    }
    if (process.env.NODE_ENV !== "test") {
      const code: unknown = error?.code ?? error?.errorCode;
      console.error("Unhandled server error", {
        method: _req.method, route: _req.route?.path, stage: res.locals.signupStage,
        code: typeof code === "string" && /^P\d{4}$/.test(code) ? code : "UNKNOWN",
      });
    }
    res.status(500).json({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  };
  app.use(errorHandler);

  return app;
}
