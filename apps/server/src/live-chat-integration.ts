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

    const { Prisma, prisma } = await import("@twiggy/database");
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
          const [{ createApp }, { createServer }, supertestModule] = await Promise.all([
            import("./app.js"),
            import("node:http"),
            import("supertest"),
          ]);
          const request = supertestModule.default;
          const app = createApp();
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
            city: "Bengaluru",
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
                  message: "Find vegetarian Rasmalai in Bengaluru and add one to my cart.",
                });
              const searchEvents = parseEvents(searchAndAdd.text);
              const cart = await request(app).get("/api/cart").set(authorization);
              const item = cart.body.cart?.items?.find((entry: { dishId?: string }) => entry.dishId === "D0151");
              if (
                searchAndAdd.status !== 200 ||
                searchEvents.some((event) => event.type === "error") ||
                !item ||
                item.quantity !== 1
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
                  cartStatus: cart.status,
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
                const editedCart = await request(app).get("/api/cart").set(authorization);
                const editedItem = editedCart.body.cart?.items?.find((entry: { dishId?: string }) =>
                  entry.dishId === "D0151"
                );
                if (
                  editAndPreview.status !== 200 ||
                  previewEvents.some((event) => event.type === "error") ||
                  editedItem?.quantity !== 2 ||
                  !isRecord(approvalRequired) ||
                  typeof approvalRequired.confirmationId !== "string" ||
                  typeof approvalRequired.sessionId !== "string"
                ) {
                  emitResult({
                    status: previewEvents.some((event) => event.type === "error") ? "blocked" : "failed",
                    stage: "multi_turn_edit_and_preview",
                    quantity: editedItem?.quantity ?? null,
                    approvalRequired: Boolean(approvalRequired),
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
                  emitResult({
                    status: checkout.status === 200 && checkout.body.type === "order_placed"
                      ? "passed"
                      : "failed",
                    clarificationQuestionCount: questionCount,
                    searchToolCalled: searchEvents.some((event) =>
                      event.type === "tool_start" && event.toolName === "search_restaurants"
                    ),
                    cartEditQuantity: editedItem.quantity,
                    previewIssued: true,
                    humanApprovalCheckout: checkout.body.type === "order_placed",
                    checkoutErrorCode: checkout.body.error?.code,
                    mocked: false,
                    provider: configuredProvider,
                  });
                  if (checkout.status !== 200 || checkout.body.type !== "order_placed") {
                    process.exitCode = 1;
                  }
                }
              }
            }
          }
        }
      }
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      emitResult({ status: "blocked", reason: "Live integration stopped after an error", errorName });
      process.exitCode = 1;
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
