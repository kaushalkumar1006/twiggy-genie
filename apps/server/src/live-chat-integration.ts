import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";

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

function withTestSchema(databaseUrl: string) {
  const parsed = new URL(databaseUrl);
  parsed.searchParams.set("schema", "twiggy_test");
  return parsed.toString();
}

function databaseTarget(databaseUrl: string) {
  const parsed = new URL(databaseUrl);
  return `${parsed.hostname}:${parsed.port}${parsed.pathname}?schema=${parsed.searchParams.get("schema") ?? "public"}`;
}

function emitResult(result: Record<string, unknown>) {
  console.log(JSON.stringify({ liveProvider: result }));
}

function summarizeToolTrace(toolName: string, result: unknown) {
  if (Array.isArray(result)) {
    const textBlock = result.find((item) => isRecord(item) && item.type === "text" && typeof item.text === "string");
    if (isRecord(textBlock) && typeof textBlock.text === "string") {
      try {
        return summarizeToolTrace(toolName, JSON.parse(textBlock.text));
      } catch {
        return { ok: false, errorCode: "MCP_TOOL_ERROR" };
      }
    }
  }
  if (!isRecord(result)) return { responseType: typeof result };
  if (result.ok !== true) {
    return {
      ok: false,
      errorCode: isRecord(result.error) ? result.error.code : "UNKNOWN",
    };
  }
  if (!isRecord(result.result)) return { ok: true };

  const payload = result.result;
  if (toolName === "search_restaurants") {
    const items = Array.isArray(payload.items) ? payload.items : [];
    return {
      ok: true,
      total: payload.total,
      matches: items.flatMap((item) => {
        if (!isRecord(item) || !isRecord(item.restaurant) || !Array.isArray(item.matchingDishes)) return [];
        return [{
          restaurantId: item.restaurant.id,
          dishIds: item.matchingDishes.flatMap((dish) =>
            isRecord(dish) && typeof dish.id === "string" ? [dish.id] : []
          ),
        }];
      }),
    };
  }
  if (toolName === "get_menu") {
    const items = Array.isArray(payload.items) ? payload.items : [];
    return {
      ok: true,
      restaurantId: isRecord(payload.restaurant) ? payload.restaurant.id : null,
      items: items.flatMap((item) =>
        isRecord(item) && typeof item.id === "string"
          ? [{ dishId: item.id, compatible: item.compatible, unavailableReason: item.unavailableReason }]
          : []
      ),
    };
  }
  if (toolName === "add_to_cart" || toolName === "view_cart") {
    const cart = isRecord(payload.cart) ? payload.cart : null;
    return {
      ok: true,
      cart: cart ? {
        version: cart.version,
        items: Array.isArray(cart.items) ? cart.items.flatMap((item) =>
          isRecord(item) && typeof item.dishId === "string"
            ? [{ dishId: item.dishId, quantity: item.quantity, unitPricePaise: item.unitPricePaise }]
            : []
        ) : [],
        totalPaise: isRecord(cart.bill) ? cart.bill.totalPaise : null,
      } : null,
    };
  }
  if (toolName === "preview_order") {
    return {
      ok: true,
      itemIds: Array.isArray(payload.items)
        ? payload.items.flatMap((item) => isRecord(item) && typeof item.dishId === "string" ? [item.dishId] : [])
        : [],
      totalPaise: payload.totalPaise,
      requiresHighValueConfirmation: payload.requiresHighValueConfirmation,
    };
  }
  return { ok: true };
}

class NoEligibleSeededDishError extends Error {}

const configuredProvider = (process.env.LLM_PROVIDER ?? "gemini").trim().toLowerCase();
const apiKey = configuredProvider === "gemini"
  ? process.env.GOOGLE_GENERATIVE_AI_API_KEY
  : configuredProvider === "openai"
    ? process.env.OPENAI_API_KEY
    : undefined;
if (!apiKey) {
  emitResult({ status: "pending", reason: "Selected LLM provider API key is not configured" });
  process.exitCode = 2;
} else {
  const mainDatabaseUrl = process.env.DATABASE_URL;
  const testDatabaseUrl = process.env.TEST_DATABASE_URL
    ?? (mainDatabaseUrl ? withTestSchema(mainDatabaseUrl) : undefined);
  if (!testDatabaseUrl) {
    emitResult({ status: "pending", reason: "TEST_DATABASE_URL or DATABASE_URL is required" });
    process.exitCode = 2;
  } else if (mainDatabaseUrl && databaseTarget(testDatabaseUrl) === databaseTarget(mainDatabaseUrl)) {
    emitResult({ status: "blocked", reason: "Refusing to run live chat against the main database/schema" });
    process.exitCode = 2;
  } else {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.NODE_ENV = "test";
    process.env.TOKEN_PEPPER = crypto.randomBytes(32).toString("base64url");
    process.env.ORDER_ACCEPT_AFTER_SECONDS = "0";
    process.env.ORDER_PREPARE_AFTER_SECONDS = "0";
    process.env.ORDER_DISPATCH_AFTER_SECONDS = "0";
    process.env.ORDER_DELIVER_AFTER_SECONDS = "0";

    const [{ Prisma, prisma }, { isRestaurantOrderable }] = await Promise.all([
      import("@twiggy/database"),
      import("./commerce/availability.js"),
    ]);
    let originalTargetOpenHours: { restaurantId: string; openHours: string } | undefined;
    let server: Server | undefined;
    let issuedToken: string | undefined;
    try {
      const testSchema = new URL(testDatabaseUrl).searchParams.get("schema") ?? "public";
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(testSchema)) {
        throw new Error("The isolated test database schema name is invalid");
      }
      const migration = await prisma.$queryRaw<Array<{ migration_name: string }>>`
        SELECT migration_name
        FROM ${Prisma.raw(`"${testSchema}"."_prisma_migrations"`)}
        WHERE migration_name = '20261227003000_phase5b_chat_approval'
          AND finished_at IS NOT NULL
          AND rolled_back_at IS NULL
      `;
      if (migration.length !== 1) {
        emitResult({ status: "pending", reason: "Phase 5B migration is not applied to the isolated test schema" });
        process.exitCode = 2;
      } else {
        const [restaurants, dishes] = await Promise.all([
          prisma.restaurant.count(),
          prisma.dish.count(),
        ]);
        if (restaurants !== 120 || dishes !== 3000) {
          emitResult({ status: "pending", reason: "Official dataset is not seeded in the isolated test schema" });
          process.exitCode = 2;
        } else {
          const candidates = await prisma.restaurant.findMany({
            where: { isOpen: true },
            include: {
              dishes: {
                where: {
                  vegType: "veg",
                  allergenInfoKnown: true,
                  pricePaise: { lte: 25000 },
                  allergens: { none: { allergenId: "peanut" } },
                },
                orderBy: { id: "asc" },
              },
            },
            orderBy: { id: "asc" },
          });
          const targetRestaurant = candidates.find((restaurant) => restaurant.dishes.length > 0);
          const targetDish = targetRestaurant?.dishes[0];
          if (!targetRestaurant || !targetDish) throw new NoEligibleSeededDishError();
          if (!isRestaurantOrderable(targetRestaurant)) {
            originalTargetOpenHours = {
              restaurantId: targetRestaurant.id,
              openHours: targetRestaurant.openHours,
            };
            await prisma.restaurant.update({
              where: { id: targetRestaurant.id },
              data: { openHours: "00:00-23:59" },
            });
          }

          const [{ createApp }, { createGenieMcpClient }, { createServer }, supertestModule] = await Promise.all([
            import("./app.js"),
            import("./genie.js"),
            import("node:http"),
            import("supertest"),
          ]);
          const request = supertestModule.default;
          const toolTrace: Array<Record<string, unknown>> = [];
          const app = createApp({
            chat: {
              mcpClientFactory: (endpoint, authorization) => {
                const client = createGenieMcpClient(endpoint, authorization);
                return {
                  connect: client.connect,
                  listTools: client.listTools,
                  callTool: async (input) => {
                    const response = await client.callTool(input);
                    const responseContent = "toolResult" in response
                      ? { taskResult: true }
                      : response.structuredContent;
                    toolTrace.push({
                      tool: input.name,
                      arguments: input.arguments ?? {},
                      result: summarizeToolTrace(input.name, responseContent),
                    });
                    return response;
                  },
                  close: client.close,
                };
              },
            },
          });
          server = createServer(app);
          await new Promise<void>((resolve, reject) => {
            server!.once("error", reject);
            server!.listen(0, "127.0.0.1", resolve);
          });
          const address = server.address();
          if (!address || typeof address === "string") {
            throw new Error("Live chat test server did not bind to an ephemeral port");
          }
          process.env.MCP_URL = `http://127.0.0.1:${address.port}/mcp`;

          const evalToken = await request(app).post("/api/eval/token").send({
            diet: "veg",
            allergens: ["peanuts"],
            city: targetRestaurant.city,
            budget: 500,
          });
          if (evalToken.status !== 201 || typeof evalToken.body.token !== "string") {
            emitResult({ status: "failed", stage: "evaluation_user", code: evalToken.body.error?.code ?? "UNKNOWN" });
            process.exitCode = 1;
          } else {
            issuedToken = evalToken.body.token;
            const authorization = { Authorization: `Bearer ${issuedToken}` };
            const firstTurn = await request(app)
              .post("/api/chat")
              .set(authorization)
              .send({ message: "I would like to order dinner." });
            const firstEvents = parseEvents(firstTurn.text);
            const firstText = textFromEvents(firstEvents);
            const questionCount = (firstText.match(/[?؟]/g) ?? []).length;
            if (
              firstTurn.status !== 200 ||
              firstEvents.some((event) => event.type === "error") ||
              questionCount !== 1
            ) {
              emitResult({
                status: firstEvents.some((event) => event.type === "error") ? "blocked" : "failed",
                stage: "clarification",
                questionCount,
                errorCode: eventErrorCode(firstEvents),
              });
              process.exitCode = 1;
            } else {
              const sessionId = firstEvents.find((event) => event.type === "session")?.sessionId;
              if (typeof sessionId !== "string") throw new Error("Live response did not include a conversation ID");
              const searchAndAdd = await request(app)
                .post("/api/chat")
                .set(authorization)
                .send({
                  sessionId,
                  message: `Find vegetarian ${targetDish.name} in ${targetRestaurant.city} and add one to my cart.`,
                });
              const searchEvents = parseEvents(searchAndAdd.text);
              const cart = await request(app).get("/api/cart").set(authorization);
              const item = cart.body.cart?.items?.find((entry: { dishId?: string }) =>
                entry.dishId === targetDish.id
              );
              const searchDone = searchEvents.find((event) => event.type === "done");
              const firstTurnTools = toolTrace.map((entry) => entry.tool);
              if (
                searchAndAdd.status !== 200 ||
                searchEvents.some((event) => event.type === "error") ||
                !item ||
                item.quantity !== 1 ||
                searchDone?.toolCallLimitReached === true ||
                toolTrace.filter((entry) => entry.tool === "search_restaurants").length !== 1 ||
                !firstTurnTools.includes("get_menu") ||
                !firstTurnTools.includes("add_to_cart") ||
                firstTurnTools.includes("preview_order") ||
                textFromEvents(searchEvents).length === 0
              ) {
                emitResult({
                  status: searchEvents.some((event) => event.type === "error") ? "blocked" : "failed",
                  stage: "search_and_add",
                  cartContainsTargetDish: Boolean(item),
                  toolCalls: searchEvents
                    .filter((event) => event.type === "tool_start")
                    .map((event) => event.toolName),
                  assistantTextLength: textFromEvents(searchEvents).length,
                  questionCount: (textFromEvents(searchEvents).match(/[?؟]/g) ?? []).length,
                  toolCallLimitReached: searchDone?.toolCallLimitReached,
                  targetDishId: targetDish.id,
                  cartStatus: cart.status,
                  toolTrace,
                  errorCode: eventErrorCode(searchEvents),
                });
                process.exitCode = 1;
              } else {
                const editAndPreview = await request(app)
                  .post("/api/chat")
                  .set(authorization)
                  .send({
                    sessionId,
                    message: "Change the quantity to two and show me the exact order preview.",
                  });
                const previewEvents = parseEvents(editAndPreview.text);
                const approvalRequired = previewEvents.find((event) => event.type === "approval_required");
                const preview = isRecord(approvalRequired) && isRecord(approvalRequired.preview)
                  ? approvalRequired.preview
                  : null;
                const previewItem = preview && Array.isArray(preview.items)
                  ? preview.items.find((entry) =>
                    isRecord(entry) && entry.dishId === targetDish.id
                  )
                  : undefined;
                const editedCart = await request(app).get("/api/cart").set(authorization);
                const editedItem = editedCart.body.cart?.items?.find((entry: { dishId?: string }) =>
                    entry.dishId === targetDish.id
                );
                if (
                  editAndPreview.status !== 200 ||
                  previewEvents.some((event) => event.type === "error") ||
                  editedItem?.quantity !== 2 ||
                  !isRecord(approvalRequired) ||
                  typeof approvalRequired.confirmationId !== "string" ||
                  typeof approvalRequired.sessionId !== "string" ||
                  !preview ||
                  !isRecord(previewItem) ||
                  previewItem.quantity !== 2 ||
                  previewItem.unitPricePaise !== targetDish.pricePaise ||
                  previewItem.lineTotalPaise !== targetDish.pricePaise * 2 ||
                  preview.totalPaise !== targetDish.pricePaise * 2
                ) {
                  emitResult({
                    status: previewEvents.some((event) => event.type === "error") ? "blocked" : "failed",
                    stage: "multi_turn_edit_and_preview",
                    quantity: editedItem?.quantity ?? null,
                    approvalRequired: Boolean(approvalRequired),
                    exactPreview: Boolean(preview && isRecord(previewItem)),
                    targetDishId: targetDish.id,
                    toolTrace,
                    errorCode: eventErrorCode(previewEvents),
                  });
                  process.exitCode = 1;
                } else {
                  const checkout = await request(app)
                    .post("/api/chat/approval")
                    .set(authorization)
                    .send({
                      sessionId: approvalRequired.sessionId,
                      confirmationId: approvalRequired.confirmationId,
                      decision: "approve",
                    });
                  const orderId = checkout.body.orderId;
                  const tracking = typeof orderId === "string"
                    ? await request(app).get(`/api/orders/${orderId}`).set(authorization)
                    : { status: 0, body: {} };
                  const trackingPassed = tracking.status === 200 &&
                    tracking.body.orderId === orderId &&
                    tracking.body.items?.some((entry: { dishId?: string; quantity?: number }) =>
                      entry.dishId === targetDish.id && entry.quantity === 2
                    );
                  const toolNames = toolTrace.map((entry) => entry.tool);
                  const searchFoundTarget = toolTrace.some((entry) =>
                    entry.tool === "search_restaurants" &&
                    isRecord(entry.result) &&
                    Array.isArray(entry.result.matches) &&
                    entry.result.matches.some((match) =>
                      isRecord(match) && Array.isArray(match.dishIds) && match.dishIds.includes(targetDish.id)
                    )
                  );
                  const menuConfirmedTarget = toolTrace.some((entry) =>
                    entry.tool === "get_menu" &&
                    isRecord(entry.result) &&
                    Array.isArray(entry.result.items) &&
                    entry.result.items.some((menuItem) =>
                      isRecord(menuItem) && menuItem.dishId === targetDish.id && menuItem.compatible === true
                    )
                  );
                  const cartAddedTarget = toolTrace.some((entry) =>
                    entry.tool === "add_to_cart" &&
                    isRecord(entry.result) &&
                    isRecord(entry.result.cart) &&
                    Array.isArray(entry.result.cart.items) &&
                    entry.result.cart.items.some((cartItem) =>
                      isRecord(cartItem) && cartItem.dishId === targetDish.id
                    )
                  );
                  const previewConfirmedTarget = toolTrace.some((entry) =>
                    entry.tool === "preview_order" &&
                    isRecord(entry.result) &&
                    Array.isArray(entry.result.itemIds) &&
                    entry.result.itemIds.includes(targetDish.id) &&
                    entry.result.totalPaise === targetDish.pricePaise * 2
                  );
                  const workflowPassed =
                    toolTrace.filter((entry) => entry.tool === "search_restaurants").length === 1 &&
                    toolNames.includes("get_menu") &&
                    toolNames.filter((name) => name === "add_to_cart").length >= 2 &&
                    toolNames.includes("preview_order") &&
                    searchFoundTarget &&
                    menuConfirmedTarget &&
                    cartAddedTarget &&
                    previewConfirmedTarget;
                  emitResult({
                    status: checkout.status === 200 &&
                      checkout.body.type === "order_placed" &&
                      workflowPassed &&
                      trackingPassed
                      ? "passed"
                      : "failed",
                    clarificationQuestionCount: questionCount,
                    target: {
                      restaurantId: targetRestaurant.id,
                      dishId: targetDish.id,
                      city: targetRestaurant.city,
                      unitPricePaise: targetDish.pricePaise,
                    },
                    isolatedAvailabilityFixture: originalTargetOpenHours !== undefined,
                    toolTrace,
                    exactPreviewTotalPaise: preview?.totalPaise,
                    cartEditQuantity: editedItem.quantity,
                    previewIssued: true,
                    humanApprovalCheckout: checkout.body.type === "order_placed",
                    orderTracked: trackingPassed,
                    trackedStatus: tracking.body.status,
                    checkoutErrorCode: checkout.body.error?.code,
                    mocked: false,
                    provider: configuredProvider,
                  });
                  if (
                    checkout.status !== 200 ||
                    checkout.body.type !== "order_placed" ||
                    !workflowPassed ||
                    !trackingPassed
                  ) {
                    process.exitCode = 1;
                  }
                }
              }
            }
          }
        }
      }
    } catch (error) {
      if (error instanceof NoEligibleSeededDishError) {
        emitResult({ status: "pending", reason: "No seeded dish matches the isolated test profile" });
        process.exitCode = 2;
      } else {
        const errorName = error instanceof Error ? error.name : "UnknownError";
        emitResult({ status: "blocked", reason: "Live integration stopped after an error", errorName });
        process.exitCode = 1;
      }
    } finally {
      if (issuedToken) {
        const session = await prisma.authSession.findUnique({
          where: { tokenHash: await hashToken(issuedToken) },
          select: { userId: true },
        });
        if (session) {
          await prisma.user.deleteMany({ where: { id: session.userId } });
        }
      }
      if (originalTargetOpenHours) {
        await prisma.restaurant.update({
          where: { id: originalTargetOpenHours.restaurantId },
          data: { openHours: originalTargetOpenHours.openHours },
        });
      }
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server!.close((error) => error ? reject(error) : resolve());
        });
      }
      await prisma.$disconnect();
    }
  }
}

function parseEvents(text: string): Array<Record<string, unknown>> {
  return text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
}

function textFromEvents(events: Array<Record<string, unknown>>) {
  return events
    .filter((event) => event.type === "text_delta" && typeof event.text === "string")
    .map((event) => event.text)
    .join("");
}

function eventErrorCode(events: Array<Record<string, unknown>>) {
  return events.find((event) => event.type === "error")?.code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function hashToken(token: string) {
  const { tokenHash } = await import("./auth.js");
  return tokenHash(token);
}
