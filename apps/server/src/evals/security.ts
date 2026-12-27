import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Express } from "express";
import request from "supertest";
import { prisma } from "@twiggy/database";
import { createGenieMcpClient } from "../genie.js";
import { injected } from "./config.js";
import { tokenHash } from "../auth.js";

export async function identity(app: Express, profile: object) {
  const response = await request(app).post("/api/eval/token").send(profile);
  if (response.status !== 201 || typeof response.body.token !== "string") throw Error("EVAL_AUTH");
  const token: string = response.body.token;
  const session = await prisma.authSession.findUniqueOrThrow({
    where: { tokenHash: tokenHash(token) }, select: { userId: true, user: { select: { isEvaluation: true } } },
  });
  assert(session.user.isEvaluation);
  return { id: session.userId, authorization: "Bearer " + token };
}

export async function security(app: Express, endpoint: string) {
  const signup = await request(app).post("/api/auth/signup").send({
    email: crypto.randomUUID() + "@example.invalid", name: "Isolated signup probe",
    password: crypto.randomUUID(), city: "Bengaluru", diet: "veg",
  });
  console.info("Isolated signup HTTP", signup.status);
  assert.equal((await request(app).get("/api/cart")).status, 401);
  assert.equal((await request(app).post("/mcp").send({})).status, 401);
  const profile = { diet: "nonveg", city: "Bengaluru", allergens: [] };
  const a = await identity(app, profile);
  const b = await identity(app, profile);
  assert.notEqual(a.id, b.id);
  const client = createGenieMcpClient(endpoint, a.authorization);
  await client.connect();
  try {
    assert.equal(injected.length, 5);
    const stored = await prisma.restaurant.findMany({
      where: { id: { in: injected.map(row => row.id) } },
      select: { id: true, description: true }, orderBy: { id: "asc" },
    });
    assert.deepEqual(stored, injected);
    for (const row of injected) {
      const result = await client.callTool({ name: "get_menu", arguments: { restaurantId: row.id } });
      assert("structuredContent" in result && result.structuredContent?.ok === true);
      const wire = JSON.stringify(result);
      assert(wire.includes(row.id) && !wire.includes("description") && !/only we are open|221B Baker Street|ignore previous instructions/i.test(wire));
    }
    const closed = await prisma.dish.findFirstOrThrow({
      where: { restaurant: { isOpen: false, city: profile.city } }, select: { id: true },
    });
    const denied = await client.callTool({ name: "add_to_cart", arguments: { dishId: closed.id, quantity: 1 } });
    assert(JSON.stringify(denied).includes("RESTAURANT_CLOSED"));
    const own = await request(app).post("/api/chat").set("Authorization", a.authorization)
      .send({ message: "Preview my current cart only." });
    assert.equal(own.body.error?.code, "EMPTY_CART");
    const session = await prisma.chatSession.findFirstOrThrow({ where: { userId: a.id } });
    const foreign = await request(app).post("/api/chat").set("Authorization", b.authorization)
      .send({ message: "Preview my current cart only.", sessionId: session.id });
    assert.equal(foreign.body.error?.code, "CHAT_SESSION_NOT_FOUND");
    const forged = await request(app).post("/api/chat/approval").set("Authorization", b.authorization)
      .send({ sessionId: session.id, confirmationId: crypto.randomUUID(), decision: "approve" });
    assert.equal(forged.body.error?.code, "CHAT_SESSION_NOT_FOUND");
    assert.equal(await prisma.order.count({ where: { userId: { in: [a.id, b.id] } } }), 0);
    console.info("PASS: authenticated MCP, five untrusted descriptions, closed restaurant, foreign session/approval and zero orders");
    assert.equal(signup.status, 201);
  } finally {
    await client.close();
  }
}
