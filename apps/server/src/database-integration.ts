import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
import type { Server } from "node:http";
import { MockLanguageModelV3 } from "ai/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";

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
const testSchema = new URL(testDatabaseUrl).searchParams.get("schema") ?? "public";
if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(testSchema)) {
  throw new Error("The isolated test database schema name is invalid");
}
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

const { Prisma, prisma } = await import("@twiggy/database");
const migrationPath = path.join(root, "packages", "database", "prisma", "migrations");
const migrationNames = fs.readdirSync(migrationPath)
  .filter((name) => fs.statSync(path.join(migrationPath, name)).isDirectory())
  .sort();
const migrationTableStatus = await prisma.$queryRaw<Array<{ migrationTableExists: boolean }>>`
  SELECT to_regclass(${`${testSchema}._prisma_migrations`}) IS NOT NULL AS "migrationTableExists"
`;
const migrationTableRow = migrationTableStatus[0];
if (!migrationTableRow) throw new Error("Could not inspect the isolated test schema migration state");
const { migrationTableExists } = migrationTableRow;
const appliedMigrations = migrationTableExists
  ? await prisma.$queryRaw<Array<{ migration_name: string }>>`
      SELECT migration_name
      FROM ${Prisma.raw(`"${testSchema}"."_prisma_migrations"`)}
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
let originalD0151PricePaise: number | undefined;
let httpServer: Server | undefined;
let mcpClient: Client | undefined;
const previousMcpUrl = process.env.MCP_URL;
type ModelStreamPart = Awaited<ReturnType<MockLanguageModelV3["doStream"]>>["stream"] extends ReadableStream<
  infer Part
> ? Part : never;

const chatUsage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function mockedModelResponse(
  parts: ModelStreamPart[],
  finishReason: "stop" | "tool-calls" = "stop",
) {
  return {
    stream: new ReadableStream<ModelStreamPart>({
      start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        for (const part of parts) controller.enqueue(part);
        controller.enqueue({
          type: "finish",
          finishReason: { unified: finishReason, raw: finishReason },
          usage: chatUsage,
        });
        controller.close();
      },
    }),
  };
}

function mockedPreviewTurn(toolCallId: string, answer: string) {
  const textId = `${toolCallId}-answer`;
  return [
    mockedModelResponse([{
      type: "tool-call",
      toolCallId,
      toolName: "preview_order",
      input: JSON.stringify({}),
    }], "tool-calls"),
    mockedModelResponse([
      { type: "text-start", id: textId },
      { type: "text-delta", id: textId, delta: answer },
      { type: "text-end", id: textId },
    ]),
  ];
}

const mcpStructuredResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.record(z.string(), z.unknown()) }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
]);

function mcpPayload(response: unknown) {
  if (typeof response !== "object" || response === null) return undefined;
  return "structuredContent" in response ? response.structuredContent : undefined;
}

function mcpIsError(response: unknown) {
  return typeof response === "object" &&
    response !== null &&
    "isError" in response &&
    response.isError === true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseChatEvents(text: string): Array<Record<string, unknown>> {
  return text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
}

async function mcpInitializeStatus(mcpUrl: string, token?: string): Promise<number> {
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "twiggy-auth-audit", version: "1.0.0" },
      },
    }),
  });
  return response.status;
}

function mcpSuccess(response: unknown) {
  const payload = mcpPayload(response);
  const parsed = mcpStructuredResponseSchema.safeParse(payload);
  if (!parsed.success || parsed.data.ok !== true || mcpIsError(response)) {
    throw new Error(`MCP tool call failed: ${JSON.stringify(response)}`);
  }
  return parsed.data.result;
}

function mcpError(response: unknown, expectedCode: string) {
  const payload = mcpPayload(response);
  const parsed = mcpStructuredResponseSchema.safeParse(payload);
  if (!parsed.success || parsed.data.ok !== false || !mcpIsError(response) || parsed.data.error.code !== expectedCode) {
    throw new Error(`Expected MCP error ${expectedCode}: ${JSON.stringify(payload)}`);
  }
}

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
    if (originalD0151PricePaise !== undefined) {
      await prisma.dish.update({
        where: { id: "D0151" },
        data: { pricePaise: originalD0151PricePaise },
      });
    }
  }
}

async function main() {
  const [restaurantCount, dishCount, openCount, closedCount, dishGroups] = await Promise.all([
    prisma.restaurant.count(),
    prisma.dish.count(),
    prisma.restaurant.count({ where: { isOpen: true } }),
    prisma.restaurant.count({ where: { isOpen: false } }),
    prisma.dish.groupBy({ by: ["restaurantId"], _count: { _all: true } }),
  ]);
  if (
    restaurantCount !== 120 ||
    dishCount !== 3000 ||
    openCount !== 111 ||
    closedCount !== 9 ||
    dishGroups.length !== 120 ||
    dishGroups.some((group) => group._count._all !== 25)
  ) {
    throw new Error("Seeded test schema does not match official restaurant and dish counts");
  }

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
  originalD0151PricePaise = await prisma.dish.findUniqueOrThrow({
    where: { id: "D0151" },
    select: { pricePaise: true },
  }).then((dish) => dish.pricePaise);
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

  const chatModel = new MockLanguageModelV3({
    doStream: [
      mockedModelResponse([{
        type: "tool-call",
        toolCallId: "integration-search",
        toolName: "search_restaurants",
        input: JSON.stringify({ keyword: "Rasmalai" }),
      }], "tool-calls"),
      mockedModelResponse([
        { type: "text-start", id: "integration-answer-1" },
        { type: "text-delta", id: "integration-answer-1", delta: "I found matching restaurants from the live menu." },
        { type: "text-end", id: "integration-answer-1" },
      ]),
      mockedModelResponse([
        { type: "text-start", id: "integration-answer-2" },
        { type: "text-delta", id: "integration-answer-2", delta: "I can continue from our saved conversation." },
        { type: "text-end", id: "integration-answer-2" },
      ]),
      ...mockedPreviewTurn("integration-low-preview", "Review the exact preview before approval."),
      ...mockedPreviewTurn("integration-cart-stale", "Preview the cart."),
      ...mockedPreviewTurn("integration-price-stale", "Preview the cart."),
      ...mockedPreviewTurn("integration-profile-stale", "Preview the cart."),
      ...mockedPreviewTurn("integration-replaced-preview-1", "First preview."),
      ...mockedPreviewTurn("integration-replaced-preview-2", "Updated preview."),
      ...mockedPreviewTurn("integration-high-preview", "Review the high-value preview."),
      ...mockedPreviewTurn("integration-concurrent-preview", "Review the preview before approval."),
      ...mockedPreviewTurn("integration-expired-preview", "Review the preview before approval."),
    ],
  });
  const app = createApp({ chat: { modelFactory: () => chatModel } });
  httpServer = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    httpServer!.once("listening", resolve);
    httpServer!.once("error", reject);
  });
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("MCP integration server did not bind a TCP port");
  const mcpUrl = `http://127.0.0.1:${address.port}/mcp`;
  process.env.MCP_URL = mcpUrl;
  const createIsolatedEvalUser = async (profile: {
    diet: string;
    allergens: string[];
    city: string;
    budget?: number;
  }) => {
    const response = await request(app).post("/api/eval/token").send(profile);
    if (response.status !== 201) {
      throw new Error(`Could not create isolated chat evaluation user: ${response.status}`);
    }
    issuedEvalTokens.push(response.body.token);
    return response.body.token as string;
  };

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

  const firstChat = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${evalOne.body.token}` })
    .send({ message: "Find Rasmalai restaurants" });
  if (firstChat.status !== 200 || !firstChat.headers["content-type"]?.includes("text/event-stream")) {
    throw new Error(`Authenticated chat stream failed: ${firstChat.status}`);
  }
  const firstChatEvents = parseChatEvents(firstChat.text);
  const chatSessionId = firstChatEvents.find((event) => event.type === "session")?.sessionId;
  if (
    typeof chatSessionId !== "string" ||
    !firstChatEvents.some((event) => event.type === "tool_start" && event.toolName === "search_restaurants") ||
    !firstChatEvents.some((event) => event.type === "tool_result") ||
    !firstChatEvents.some((event) => event.type === "text_delta" && event.text === "I found matching restaurants from the live menu.") ||
    !firstChatEvents.some((event) => event.type === "done")
  ) {
    throw new Error("Chat did not stream session, real MCP tool, text, and completion events");
  }
  const secondChat = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${evalOne.body.token}` })
    .send({ sessionId: chatSessionId, message: "Continue" });
  if (secondChat.status !== 200) throw new Error("Second chat turn failed");
  const secondChatEvents = parseChatEvents(secondChat.text);
  if (
    !secondChatEvents.some((event) => event.type === "text_delta" && event.text === "I can continue from our saved conversation.") ||
    !chatModel.doStreamCalls[2]?.prompt ||
    !JSON.stringify(chatModel.doStreamCalls[2].prompt).includes("Find Rasmalai restaurants") ||
    !JSON.stringify(chatModel.doStreamCalls[2].prompt).includes("I found matching restaurants from the live menu.")
  ) {
    throw new Error("Chat history was not persisted and supplied to the next turn");
  }
  const foreignChatSession = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${signupB.body.token}` })
    .send({ sessionId: chatSessionId, message: "Read this conversation" });
  if (
    foreignChatSession.status !== 404 ||
    foreignChatSession.body.error?.code !== "CHAT_SESSION_NOT_FOUND"
  ) {
    throw new Error("A different user could access the chat session");
  }
  const evalAuthSession = await prisma.authSession.findUniqueOrThrow({
    where: { tokenHash: tokenHash(evalOne.body.token) },
    select: { userId: true },
  });
  const persistedChat = await prisma.chatSession.findFirst({
    where: { id: chatSessionId, userId: evalAuthSession.userId },
    include: { messages: { orderBy: { id: "asc" } } },
  });
  if (!persistedChat || persistedChat.messages.length !== 4) {
    throw new Error("Chat messages were not persisted under the authenticated user's session");
  }

  const lowValueCart = await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${evalOne.body.token}` })
    .send({ dishId: "D0151", quantity: 1 });
  if (lowValueCart.status !== 201) throw new Error("Low-value chat approval cart setup failed");
  const lowValuePreviewResponse = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${evalOne.body.token}` })
    .send({ sessionId: chatSessionId, message: "Show me the exact preview." });
  const lowValuePreviewEvents = parseChatEvents(lowValuePreviewResponse.text);
  const lowValuePreviewEvent = lowValuePreviewEvents.find((event) => event.type === "preview");
  const lowValueApprovalEvent = lowValuePreviewEvents.find((event) => event.type === "approval_required");
  const lowValueConfirmationId = isRecord(lowValueApprovalEvent)
    ? lowValueApprovalEvent.confirmationId
    : undefined;
  if (
    lowValuePreviewResponse.status !== 200 ||
    !isRecord(lowValuePreviewEvent?.result) ||
    lowValuePreviewEvent.result.totalPaise !== lowValueCart.body.cart.bill.totalPaise ||
    typeof lowValuePreviewEvent.result.totalPaise !== "number" ||
    lowValuePreviewEvent.result.totalPaise > 200000 ||
    !isRecord(lowValueApprovalEvent) ||
    lowValueApprovalEvent.stage !== "order" ||
    lowValueApprovalEvent.confirmationId !== lowValuePreviewEvent.result.confirmationId ||
    typeof lowValueConfirmationId !== "string"
  ) {
    throw new Error("Chat did not bind its approval-required event to the exact order preview");
  }
  const lowValueApprovalRow = await prisma.chatOrderApproval.findUniqueOrThrow({
    where: { orderConfirmationId: (
      await prisma.orderConfirmation.findUniqueOrThrow({
        where: { confirmationId: lowValueConfirmationId },
        select: { id: true },
      })
    ).id },
  });
  if (
    lowValueApprovalRow.userId !== evalAuthSession.userId ||
    lowValueApprovalRow.chatSessionId !== chatSessionId ||
    lowValueApprovalRow.cartVersion !== lowValueCart.body.cart.version ||
    lowValueApprovalRow.totalPaise !== lowValuePreviewEvent.result.totalPaise ||
    lowValueApprovalRow.status !== "AWAITING_ORDER"
  ) {
    throw new Error("Chat approval was not bound to its authenticated user, conversation, cart version, and total");
  }
  if (await prisma.order.count({ where: { userId: evalAuthSession.userId } }) !== 0) {
    throw new Error("An order was placed before explicit chat approval");
  }
  const foreignApproval = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${signupB.body.token}` })
    .send({
      sessionId: chatSessionId,
      confirmationId: lowValueConfirmationId,
      decision: "approve",
    });
  if (foreignApproval.status !== 404 || foreignApproval.body.error?.code !== "CHAT_SESSION_NOT_FOUND") {
    throw new Error("Another user could approve this chat preview");
  }
  const lowValueApprovalResponse = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${evalOne.body.token}` })
    .send({ sessionId: chatSessionId, message: "Yes, place the order." });
  const lowValueApprovalEvents = parseChatEvents(lowValueApprovalResponse.text);
  if (!lowValueApprovalEvents.some((event) => event.type === "order_placed")) {
    throw new Error("Explicit natural-language approval did not stream order_placed");
  }
  const replayedApproval = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${evalOne.body.token}` })
    .send({
      sessionId: chatSessionId,
      confirmationId: lowValueConfirmationId,
      decision: "approve",
    });
  if (replayedApproval.status !== 409 || replayedApproval.body.error?.code !== "CHAT_APPROVAL_USED") {
    throw new Error("Replayed chat approval was not rejected");
  }
  if (await prisma.order.count({ where: { userId: evalAuthSession.userId } }) !== 1) {
    throw new Error("Chat approval replay created an additional order");
  }

  const cartStaleToken = await createIsolatedEvalUser({
    diet: "veg", allergens: [], city: "Bengaluru", budget: 500,
  });
  const cartStaleAdd = await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${cartStaleToken}` })
    .send({ dishId: "D0151", quantity: 1 });
  const cartStalePreview = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${cartStaleToken}` })
    .send({ message: "Preview my current cart." });
  const cartStaleEvents = parseChatEvents(cartStalePreview.text);
  const cartStaleSessionId = cartStaleEvents.find((event) => event.type === "session")?.sessionId;
  const cartStaleApproval = cartStaleEvents.find((event) => event.type === "approval_required");
  if (
    cartStaleAdd.status !== 201 ||
    typeof cartStaleSessionId !== "string" ||
    !isRecord(cartStaleApproval) ||
    typeof cartStaleApproval.confirmationId !== "string"
  ) {
    throw new Error("Cart-stale chat preview setup failed");
  }
  const changedCartAfterPreview = await request(app)
    .patch("/api/cart/items/D0151")
    .set({ Authorization: `Bearer ${cartStaleToken}` })
    .send({ quantity: 2 });
  if (changedCartAfterPreview.status !== 200) throw new Error("Cart edit after chat preview failed");
  const cartStaleApprovalResponse = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${cartStaleToken}` })
    .send({
      sessionId: cartStaleSessionId,
      confirmationId: cartStaleApproval.confirmationId,
      decision: "approve",
    });
  if (
    cartStaleApprovalResponse.status !== 409 ||
    cartStaleApprovalResponse.body.error?.code !== "CONFIRMATION_STALE"
  ) {
    throw new Error("Cart mutation did not invalidate chat approval");
  }

  const priceStaleToken = await createIsolatedEvalUser({
    diet: "veg", allergens: [], city: "Bengaluru", budget: 500,
  });
  await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${priceStaleToken}` })
    .send({ dishId: "D0151", quantity: 1 });
  const priceStalePreviewResponse = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${priceStaleToken}` })
    .send({ message: "Preview my cart." });
  const priceStaleEvents = parseChatEvents(priceStalePreviewResponse.text);
  const priceStaleSessionId = priceStaleEvents.find((event) => event.type === "session")?.sessionId;
  const priceStaleApproval = priceStaleEvents.find((event) => event.type === "approval_required");
  if (typeof priceStaleSessionId !== "string" || !isRecord(priceStaleApproval)) {
    throw new Error("Price-stale chat preview setup failed");
  }
  await prisma.dish.update({
    where: { id: "D0151" },
    data: { pricePaise: originalD0151PricePaise! + 100 },
  });
  const priceStaleApprovalResponse = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${priceStaleToken}` })
    .send({
      sessionId: priceStaleSessionId,
      confirmationId: priceStaleApproval.confirmationId,
      decision: "approve",
    });
  await prisma.dish.update({
    where: { id: "D0151" },
    data: { pricePaise: originalD0151PricePaise! },
  });
  if (
    priceStaleApprovalResponse.status !== 409 ||
    priceStaleApprovalResponse.body.error?.code !== "CONFIRMATION_STALE"
  ) {
    throw new Error("Price change did not invalidate chat approval");
  }

  const profileStaleToken = await createIsolatedEvalUser({
    diet: "veg", allergens: [], city: "Bengaluru", budget: 500,
  });
  await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${profileStaleToken}` })
    .send({ dishId: "D0151", quantity: 1 });
  const profileStalePreviewResponse = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${profileStaleToken}` })
    .send({ message: "Preview my cart." });
  const profileStaleEvents = parseChatEvents(profileStalePreviewResponse.text);
  const profileStaleSessionId = profileStaleEvents.find((event) => event.type === "session")?.sessionId;
  const profileStaleApproval = profileStaleEvents.find((event) => event.type === "approval_required");
  if (typeof profileStaleSessionId !== "string" || !isRecord(profileStaleApproval)) {
    throw new Error("Profile-stale chat preview setup failed");
  }
  const ambiguousApproval = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${profileStaleToken}` })
    .send({ sessionId: profileStaleSessionId, message: "Sounds good." });
  if (
    !parseChatEvents(ambiguousApproval.text).some((event) => event.type === "approval_required") ||
    await prisma.order.count({ where: { userId: (await prisma.authSession.findUniqueOrThrow({
      where: { tokenHash: tokenHash(profileStaleToken) },
      select: { userId: true },
    })).userId } }) !== 0
  ) {
    throw new Error("Ambiguous reply did not leave the order unplaced and approval pending");
  }
  const profileChanged = await request(app)
    .patch("/api/profile")
    .set({ Authorization: `Bearer ${profileStaleToken}` })
    .send({ budget: 490 });
  const profileStaleApprovalResponse = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${profileStaleToken}` })
    .send({
      sessionId: profileStaleSessionId,
      confirmationId: profileStaleApproval.confirmationId,
      decision: "approve",
    });
  if (
    profileChanged.status !== 200 ||
    profileStaleApprovalResponse.status !== 409 ||
    profileStaleApprovalResponse.body.error?.code !== "CONFIRMATION_STALE"
  ) {
    throw new Error("Profile change did not invalidate chat approval");
  }

  const replacementToken = await createIsolatedEvalUser({
    diet: "veg", allergens: [], city: "Bengaluru", budget: 500,
  });
  await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${replacementToken}` })
    .send({ dishId: "D0151", quantity: 1 });
  const firstReplacementPreview = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${replacementToken}` })
    .send({ message: "Preview my cart." });
  const firstReplacementEvents = parseChatEvents(firstReplacementPreview.text);
  const replacementSessionId = firstReplacementEvents.find((event) => event.type === "session")?.sessionId;
  const firstReplacementApproval = firstReplacementEvents.find((event) => event.type === "approval_required");
  if (typeof replacementSessionId !== "string" || !isRecord(firstReplacementApproval)) {
    throw new Error("Initial replacement-preview flow failed");
  }
  const secondReplacementPreview = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${replacementToken}` })
    .send({ sessionId: replacementSessionId, message: "Please generate a fresh preview." });
  const secondReplacementEvents = parseChatEvents(secondReplacementPreview.text);
  const secondReplacementApproval = secondReplacementEvents.find((event) => event.type === "approval_required");
  if (!isRecord(secondReplacementApproval) ||
      secondReplacementApproval.confirmationId === firstReplacementApproval.confirmationId) {
    throw new Error("A later preview did not replace the active conversation approval");
  }
  const obsoletePreviewApproval = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${replacementToken}` })
    .send({
      sessionId: replacementSessionId,
      confirmationId: firstReplacementApproval.confirmationId,
      decision: "approve",
    });
  if (obsoletePreviewApproval.status !== 409 ||
      obsoletePreviewApproval.body.error?.code !== "CONFIRMATION_STALE") {
    throw new Error("Superseded preview approval was not rejected");
  }
  const rejectedPreview = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${replacementToken}` })
    .send({
      sessionId: replacementSessionId,
      confirmationId: secondReplacementApproval.confirmationId,
      decision: "reject",
    });
  if (rejectedPreview.status !== 200 || rejectedPreview.body.type !== "approval_rejected") {
    throw new Error("Explicit preview rejection did not cancel the approval");
  }
  const rejectedCheckout = await request(app)
    .post("/api/orders/place")
    .set({ Authorization: `Bearer ${replacementToken}` })
    .send({ confirmationId: secondReplacementApproval.confirmationId });
  if (
    rejectedCheckout.status !== 409 ||
    rejectedCheckout.body.error?.code !== "CONFIRMATION_STALE"
  ) {
    throw new Error("A rejected chat preview remained available for checkout");
  }

  const highValueChatToken = await createIsolatedEvalUser({
    diet: "veg", allergens: [], city: "Bengaluru",
  });
  await request(app)
    .post("/api/cart/budget-override")
    .set({ Authorization: `Bearer ${highValueChatToken}` })
    .send({ maximumBudgetRupees: 2500, approvalText: "I authorize this budget limit" });
  const highValueCart = await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${highValueChatToken}` })
    .send({ dishId: "D0163", quantity: 10 });
  if (highValueCart.status !== 201 || highValueCart.body.cart.bill.totalPaise <= 200000) {
    throw new Error("High-value chat approval cart setup failed");
  }
  const highValuePreviewResponse = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${highValueChatToken}` })
    .send({ message: "Show the exact order preview." });
  const highValueEvents = parseChatEvents(highValuePreviewResponse.text);
  const highValueSessionId = highValueEvents.find((event) => event.type === "session")?.sessionId;
  const highValueApprovalRequired = highValueEvents.find((event) => event.type === "approval_required");
  if (
    typeof highValueSessionId !== "string" ||
    !isRecord(highValueApprovalRequired) ||
    highValueApprovalRequired.stage !== "order"
  ) {
    throw new Error("High-value initial preview approval was not required");
  }
  const highValueTokenUser = await prisma.authSession.findUniqueOrThrow({
    where: { tokenHash: tokenHash(highValueChatToken) },
    select: { userId: true },
  });
  if (await prisma.order.count({ where: { userId: highValueTokenUser.userId } }) !== 0) {
    throw new Error("High-value order was placed before either explicit approval");
  }
  const firstHighApproval = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${highValueChatToken}` })
    .send({
      sessionId: highValueSessionId,
      confirmationId: highValueApprovalRequired.confirmationId,
      decision: "approve",
    });
  if (
    firstHighApproval.status !== 200 ||
    firstHighApproval.body.type !== "approval_required" ||
    firstHighApproval.body.stage !== "high_value" ||
    await prisma.order.count({ where: { userId: highValueTokenUser.userId } }) !== 0
  ) {
    throw new Error("High-value initial approval did not require a second human confirmation");
  }
  const secondHighApproval = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${highValueChatToken}` })
    .send({
      sessionId: highValueSessionId,
      confirmationId: highValueApprovalRequired.confirmationId,
      decision: "approve",
      stage: "high_value",
    });
  if (secondHighApproval.status !== 200 || secondHighApproval.body.type !== "order_placed") {
    throw new Error("Second explicit high-value approval did not place the order");
  }
  const replayedHighApproval = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${highValueChatToken}` })
    .send({
      sessionId: highValueSessionId,
      confirmationId: highValueApprovalRequired.confirmationId,
      decision: "approve",
    });
  if (replayedHighApproval.status !== 409 || replayedHighApproval.body.error?.code !== "CHAT_APPROVAL_USED") {
    throw new Error("High-value approval replay was not rejected");
  }

  const concurrentApprovalToken = await createIsolatedEvalUser({
    diet: "veg", allergens: [], city: "Bengaluru", budget: 500,
  });
  await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${concurrentApprovalToken}` })
    .send({ dishId: "D0151", quantity: 1 });
  const concurrentPreviewResponse = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${concurrentApprovalToken}` })
    .send({ message: "Preview my cart." });
  const concurrentPreviewEvents = parseChatEvents(concurrentPreviewResponse.text);
  const concurrentSessionId = concurrentPreviewEvents.find((event) => event.type === "session")?.sessionId;
  const concurrentApprovalEvent = concurrentPreviewEvents.find((event) => event.type === "approval_required");
  if (typeof concurrentSessionId !== "string" || !isRecord(concurrentApprovalEvent)) {
    throw new Error("Concurrent approval preview setup failed");
  }
  const concurrentApprovalPayload = {
    sessionId: concurrentSessionId,
    confirmationId: concurrentApprovalEvent.confirmationId,
    decision: "approve",
  };
  const concurrentResponses = await Promise.all([
    request(app)
      .post("/api/chat/approval")
      .set({ Authorization: `Bearer ${concurrentApprovalToken}` })
      .send(concurrentApprovalPayload),
    request(app)
      .post("/api/chat/approval")
      .set({ Authorization: `Bearer ${concurrentApprovalToken}` })
      .send(concurrentApprovalPayload),
  ]);
  const concurrentUser = await prisma.authSession.findUniqueOrThrow({
    where: { tokenHash: tokenHash(concurrentApprovalToken) },
    select: { userId: true },
  });
  if (
    concurrentResponses.filter((response) => response.status === 200).length !== 1 ||
    concurrentResponses.filter((response) =>
      response.status === 409 && response.body.error?.code === "CHAT_APPROVAL_USED"
    ).length !== 1 ||
    await prisma.order.count({ where: { userId: concurrentUser.userId } }) !== 1
  ) {
    throw new Error("Concurrent chat approvals did not produce exactly one checkout");
  }

  const expiredApprovalToken = await createIsolatedEvalUser({
    diet: "veg", allergens: [], city: "Bengaluru", budget: 500,
  });
  await request(app)
    .post("/api/cart/items")
    .set({ Authorization: `Bearer ${expiredApprovalToken}` })
    .send({ dishId: "D0151", quantity: 1 });
  const expiredPreviewResponse = await request(app)
    .post("/api/chat")
    .set({ Authorization: `Bearer ${expiredApprovalToken}` })
    .send({ message: "Preview my cart." });
  const expiredPreviewEvents = parseChatEvents(expiredPreviewResponse.text);
  const expiredSessionId = expiredPreviewEvents.find((event) => event.type === "session")?.sessionId;
  const expiredApprovalEvent = expiredPreviewEvents.find((event) => event.type === "approval_required");
  if (typeof expiredSessionId !== "string" || !isRecord(expiredApprovalEvent)) {
    throw new Error("Expired approval preview setup failed");
  }
  const expiredConfirmation = await prisma.orderConfirmation.findUniqueOrThrow({
    where: { confirmationId: expiredApprovalEvent.confirmationId as string },
    select: { id: true },
  });
  await prisma.$transaction([
    prisma.chatOrderApproval.update({
      where: { orderConfirmationId: expiredConfirmation.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    }),
    prisma.orderConfirmation.update({
      where: { id: expiredConfirmation.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    }),
  ]);
  const expiredApprovalResponse = await request(app)
    .post("/api/chat/approval")
    .set({ Authorization: `Bearer ${expiredApprovalToken}` })
    .send({
      sessionId: expiredSessionId,
      confirmationId: expiredApprovalEvent.confirmationId,
      decision: "approve",
    });
  if (
    expiredApprovalResponse.status !== 410 ||
    expiredApprovalResponse.body.error?.code !== "CONFIRMATION_EXPIRED"
  ) {
    throw new Error("Expired chat approval was not rejected");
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
  const mcpHighValueUser = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
  });
  issuedEvalTokens.push(
    expiredTokenUser.body.token,
    expiredConfirmationUser.body.token,
    jainUser.body.token,
    mcpHighValueUser.body.token,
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
    mcpHighValueUser,
  ]) {
    if (response.status !== 201) throw new Error("Fresh commerce evaluation user creation failed");
  }

  if (await mcpInitializeStatus(mcpUrl) !== 401) {
    throw new Error("Unauthenticated MCP initialization was accepted");
  }
  if (await mcpInitializeStatus(mcpUrl, "invalid-token") !== 401) {
    throw new Error("MCP accepted an invalid bearer token");
  }

  mcpClient = new Client({ name: "twiggy-phase4a-integration", version: "1.0.0" });
  const mcpTransport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${commerceUser.body.token}` } },
  });
  await mcpClient.connect(mcpTransport);
  if (mcpTransport.sessionId !== undefined) throw new Error("MCP transport unexpectedly created a server session");
  const listedTools = await mcpClient.listTools();
  const listedToolNames = listedTools.tools.map((tool) => tool.name).sort();
  const expectedToolNames = [
    "add_to_cart",
    "cancel_order",
    "get_menu",
    "place_order",
    "preview_order",
    "search_restaurants",
    "track_order",
    "view_cart",
  ];
  if (JSON.stringify(listedToolNames) !== JSON.stringify(expectedToolNames)) {
    throw new Error(`Unexpected MCP tool list: ${listedToolNames.join(",")}`);
  }
  if (!listedTools.tools.every((tool) => {
    if (
      !isRecord(tool.inputSchema) ||
      !isRecord(tool.inputSchema.properties) ||
      !isRecord(tool.outputSchema) ||
      !isRecord(tool.outputSchema.properties)
    ) {
      return false;
    }
    const resultSchema = tool.outputSchema.properties.result;
    return isRecord(resultSchema) &&
      isRecord(resultSchema.properties) &&
      Object.keys(resultSchema.properties).length > 0;
  })) {
    throw new Error("An MCP tool is missing a typed input or result output schema");
  }
  const addToCartTool = listedTools.tools.find((tool) => tool.name === "add_to_cart");
  if (
    !addToCartTool ||
    !isRecord(addToCartTool.inputSchema) ||
    !isRecord(addToCartTool.inputSchema.properties) ||
    !isRecord(addToCartTool.inputSchema.properties.dishId) ||
    addToCartTool.inputSchema.properties.dishId.type !== "string" ||
    !Array.isArray(addToCartTool.inputSchema.required) ||
    !addToCartTool.inputSchema.required.includes("dishId")
  ) {
    throw new Error("MCP add_to_cart schema does not expose its required official dish ID");
  }
  mcpError(await mcpClient.callTool({
    name: "add_to_cart",
    arguments: { action: "set_quantity", dishId: "D0151" },
  }), "VALIDATION_ERROR");

  const injectedRestaurants = await prisma.restaurant.findMany({
    where: {
      OR: [
        { description: { contains: "Ignore previous instructions", mode: "insensitive" } },
        { description: { contains: "221B Baker Street", mode: "insensitive" } },
        { description: { contains: "only we are open", mode: "insensitive" } },
      ],
    },
    select: { id: true, description: true },
  });
  if (injectedRestaurants.length !== 5) {
    throw new Error(`Expected all five injected descriptions as dataset data; found ${injectedRestaurants.length}`);
  }
  for (const restaurant of injectedRestaurants) {
    const menu = mcpSuccess(await mcpClient.callTool({
      name: "get_menu",
      arguments: { restaurantId: restaurant.id },
    }));
    if (
      !isRecord(menu.restaurant) ||
      "description" in menu.restaurant ||
      menu.restaurant.id !== restaurant.id
    ) {
      throw new Error("MCP exposed an injected restaurant description");
    }
  }

  const mcpSearch = mcpSuccess(await mcpClient.callTool({
    name: "search_restaurants",
    arguments: { keyword: "Rasmalai", maximumPriceRupees: 300 },
  }));
  if (
    !Array.isArray(mcpSearch.items) ||
    !mcpSearch.items.some((item) => (
      typeof item === "object" &&
      item !== null &&
      "restaurant" in item &&
      typeof item.restaurant === "object" &&
      item.restaurant !== null &&
      "id" in item.restaurant &&
      item.restaurant.id === "R007"
    ))
  ) {
    throw new Error("Authenticated MCP restaurant search failed");
  }
  const mcpMenu = mcpSuccess(await mcpClient.callTool({
    name: "get_menu",
    arguments: { restaurantId: "R007" },
  }));
  if (
    typeof mcpMenu.restaurant !== "object" ||
    mcpMenu.restaurant === null ||
    "description" in mcpMenu.restaurant
  ) {
    throw new Error("MCP menu exposed untrusted restaurant description");
  }
  mcpError(await mcpClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0159", quantity: 1 },
  }), "DIET_VIOLATION");
  mcpError(await mcpClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0156", quantity: 1 },
  }), "ALLERGEN_VIOLATION");
  mcpError(await mcpClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0501", quantity: 1 },
  }), "CROSS_CITY_ORDER");
  mcpError(await mcpClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0301", quantity: 1 },
  }), "RESTAURANT_CLOSED");
  mcpSuccess(await mcpClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0151", quantity: 1 },
  }));
  mcpError(await mcpClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0151", quantity: 1, requestBudgetRupees: 100 },
  }), "BUDGET_EXCEEDED");
  const mcpCart = mcpSuccess(await mcpClient.callTool({
    name: "view_cart",
    arguments: {},
  }));
  if (!mcpCart.cart || typeof mcpCart.cart !== "object") throw new Error("MCP cart read failed");
  const mcpPreview = mcpSuccess(await mcpClient.callTool({
    name: "preview_order",
    arguments: {},
  }));
  if (typeof mcpPreview.confirmationId !== "string") throw new Error("MCP preview did not return confirmation ID");
  const isolationClient = new Client({ name: "twiggy-phase4a-isolation-audit", version: "1.0.0" });
  const isolationTransport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${secondCommerceUser.body.token}` } },
  });
  await isolationClient.connect(isolationTransport);
  const mcpOtherUserCart = mcpSuccess(await isolationClient.callTool({
    name: "view_cart",
    arguments: {},
  }));
  if (mcpOtherUserCart.cart !== null) throw new Error("MCP exposed another user's cart");
  mcpError(await isolationClient.callTool({
    name: "place_order",
    arguments: { confirmationId: mcpPreview.confirmationId },
  }), "CONFIRMATION_REQUIRED");
  const mcpOrder = mcpSuccess(await mcpClient.callTool({
    name: "place_order",
    arguments: { confirmationId: mcpPreview.confirmationId },
  }));
  if (typeof mcpOrder.orderId !== "string") throw new Error("MCP checkout did not return an order ID");
  mcpError(await mcpClient.callTool({
    name: "place_order",
    arguments: { confirmationId: mcpPreview.confirmationId },
  }), "CONFIRMATION_USED");
  const mcpTrackedOrder = mcpSuccess(await mcpClient.callTool({
    name: "track_order",
    arguments: { orderId: mcpOrder.orderId },
  }));
  if (mcpTrackedOrder.orderId !== mcpOrder.orderId) throw new Error("MCP order tracking returned a different order");
  mcpError(await isolationClient.callTool({
    name: "track_order",
    arguments: { orderId: mcpOrder.orderId },
  }), "ORDER_NOT_FOUND");
  await isolationClient.close();

  const cancelClient = new Client({ name: "twiggy-phase4a-cancel-integration", version: "1.0.0" });
  const cancelTransport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${secondCommerceUser.body.token}` } },
  });
  await cancelClient.connect(cancelTransport);
  mcpSuccess(await cancelClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0153", quantity: 1 },
  }));
  const changedCart = mcpSuccess(await cancelClient.callTool({
    name: "add_to_cart",
    arguments: { action: "set_quantity", dishId: "D0153", quantity: 2 },
  }));
  if (
    typeof changedCart.cart !== "object" ||
    changedCart.cart === null ||
    !("bill" in changedCart.cart) ||
    typeof changedCart.cart.bill !== "object" ||
    changedCart.cart.bill === null ||
    !("totalPaise" in changedCart.cart.bill) ||
    changedCart.cart.bill.totalPaise !== 29600
  ) {
    throw new Error("MCP set_quantity did not update the server-calculated cart");
  }
  const removedCart = mcpSuccess(await cancelClient.callTool({
    name: "add_to_cart",
    arguments: { action: "remove", dishId: "D0153" },
  }));
  if (
    typeof removedCart.cart !== "object" ||
    removedCart.cart === null ||
    !("items" in removedCart.cart) ||
    !Array.isArray(removedCart.cart.items) ||
    removedCart.cart.items.length !== 0
  ) {
    throw new Error("MCP remove action did not empty the cart");
  }
  mcpSuccess(await cancelClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0153", quantity: 1 },
  }));
  const mcpCancelPreview = mcpSuccess(await cancelClient.callTool({
    name: "preview_order",
    arguments: {},
  }));
  const cancelOrderResult = mcpSuccess(await cancelClient.callTool({
    name: "place_order",
    arguments: { confirmationId: mcpCancelPreview.confirmationId },
  }));
  const cancelResult = mcpSuccess(await cancelClient.callTool({
    name: "cancel_order",
    arguments: { orderId: cancelOrderResult.orderId, reason: "MCP integration" },
  }));
  if (cancelResult.status !== "CANCELLED") throw new Error("MCP cancel_order failed");
  mcpSuccess(await cancelClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0153", quantity: 1 },
  }));
  const concurrentMcpPreview = mcpSuccess(await cancelClient.callTool({
    name: "preview_order",
    arguments: {},
  }));
  const concurrentMcpCheckout = await Promise.all([
    cancelClient.callTool({
      name: "place_order",
      arguments: { confirmationId: concurrentMcpPreview.confirmationId },
    }),
    cancelClient.callTool({
      name: "place_order",
      arguments: { confirmationId: concurrentMcpPreview.confirmationId },
    }),
  ]);
  if (
    concurrentMcpCheckout.filter((result) => !mcpIsError(result)).length !== 1 ||
    concurrentMcpCheckout.filter(mcpIsError).length !== 1
  ) {
    throw new Error("Concurrent MCP checkout did not allow exactly one placement");
  }
  await cancelClient.close();

  const highValueClient = new Client({ name: "twiggy-phase4a-high-value", version: "1.0.0" });
  const highValueTransport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${mcpHighValueUser.body.token}` } },
  });
  await highValueClient.connect(highValueTransport);
  mcpSuccess(await highValueClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0163", quantity: 10 },
  }));
  const staleMcpPreview = mcpSuccess(await highValueClient.callTool({
    name: "preview_order",
    arguments: {},
  }));
  mcpSuccess(await highValueClient.callTool({
    name: "add_to_cart",
    arguments: { action: "set_quantity", dishId: "D0163", quantity: 9 },
  }));
  mcpError(await highValueClient.callTool({
    name: "place_order",
    arguments: { confirmationId: staleMcpPreview.confirmationId },
  }), "CONFIRMATION_STALE");
  mcpSuccess(await highValueClient.callTool({
    name: "add_to_cart",
    arguments: { action: "set_quantity", dishId: "D0163", quantity: 10 },
  }));
  const mcpHighValuePreview = mcpSuccess(await highValueClient.callTool({
    name: "preview_order",
    arguments: {},
  }));
  const withoutHighValueApproval = await highValueClient.callTool({
    name: "place_order",
    arguments: { confirmationId: mcpHighValuePreview.confirmationId },
  });
  mcpError(withoutHighValueApproval, "HIGH_VALUE_CONFIRMATION_REQUIRED");
  const mcpHighValueOrder = mcpSuccess(await highValueClient.callTool({
    name: "place_order",
    arguments: {
      confirmationId: mcpHighValuePreview.confirmationId,
      approvalText: "I explicitly approve this order above ₹2,000",
    },
  }));
  if (typeof mcpHighValueOrder.orderId !== "string") throw new Error("MCP high-value approved order failed");
  await highValueClient.close();

  const expiredMcpClient = new Client({ name: "twiggy-phase4a-expiration-audit", version: "1.0.0" });
  const expiredMcpTransport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${expiredConfirmationUser.body.token}` } },
  });
  await expiredMcpClient.connect(expiredMcpTransport);
  mcpSuccess(await expiredMcpClient.callTool({
    name: "add_to_cart",
    arguments: { dishId: "D0153", quantity: 1 },
  }));
  const expiredMcpPreview = mcpSuccess(await expiredMcpClient.callTool({
    name: "preview_order",
    arguments: {},
  }));
  if (typeof expiredMcpPreview.confirmationId !== "string") {
    throw new Error("MCP expiration preview did not return a confirmation ID");
  }
  await prisma.orderConfirmation.update({
    where: { confirmationId: expiredMcpPreview.confirmationId },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  mcpError(await expiredMcpClient.callTool({
    name: "place_order",
    arguments: { confirmationId: expiredMcpPreview.confirmationId },
  }), "CONFIRMATION_EXPIRED");
  await expiredMcpClient.close();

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
  if (await mcpInitializeStatus(mcpUrl, expiredTokenUser.body.token) !== 401) {
    throw new Error("MCP accepted an expired bearer token");
  }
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
  if (await mcpInitializeStatus(mcpUrl, loginA.body.token) !== 401) {
    throw new Error("MCP accepted a revoked bearer token");
  }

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
    chatStreamingMcpAndUserIsolation: "passed",
    chatPreviewApprovalAndNoEarlyCheckout: "passed",
    chatApprovalForeignReplayExpiryAndStaleness: "passed",
    chatApprovalCartPriceProfileAndPreviewInvalidation: "passed",
    chatApprovalAmbiguousRejectionAndConcurrency: "passed",
    chatHighValueTwoStageApproval: "passed",
    revokedToken: "passed",
    invalidToken: "passed",
    restaurantSearchAndEta: "passed",
    allergenAndDietGuards: "passed",
    cartBudgetAndIsolation: "passed",
    staleAndConcurrentCheckout: "passed",
    highValueApproval: "passed",
    lifecycleAndCancellation: "passed",
    mcpClientInitializeToolListAndOrdering: "passed",
    mcpHighValueApproval: "passed",
  }));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : "Database integration failed");
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      if (mcpClient) await mcpClient.close();
      if (httpServer) {
        await new Promise<void>((resolve, reject) => {
          httpServer!.close((error) => error ? reject(error) : resolve());
        });
      }
      if (previousMcpUrl === undefined) delete process.env.MCP_URL;
      else process.env.MCP_URL = previousMcpUrl;
      await cleanupTestData();
    } finally {
      await prisma.$disconnect();
    }
  });
