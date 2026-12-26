import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";

process.env.NODE_ENV = "test";
process.env.TOKEN_PEPPER = process.env.TOKEN_PEPPER ?? "test-pepper-for-phase-two";

const app = createApp();

describe("Phase 2 API foundation", () => {
  it("returns health status", async () => {
    const response = await request(app).get("/health");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok", service: "twiggy-genie" });
  });

  it("rejects unauthenticated profile access", async () => {
    const response = await request(app).get("/api/profile");
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("requires bearer authentication for chat", async () => {
    const response = await request(app)
      .post("/api/chat")
      .send({ message: "Find vegetarian food" });
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects invalid evaluation profiles", async () => {
    const response = await request(app)
      .post("/api/eval/token")
      .send({ diet: "pescatarian", allergens: [], city: "Bangalore" });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });
});
