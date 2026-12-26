import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "@twiggy/database";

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

  it("rejects invalid evaluation profiles", async () => {
    const response = await request(app)
      .post("/api/eval/token")
      .send({ diet: "pescatarian", allergens: [], city: "Bangalore" });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });

  it.skipIf(!process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL)(
    "creates isolated evaluation users with usable bearer tokens",
    async () => {
      const first = await request(app).post("/api/eval/token").send({
        diet: "veg",
        allergens: ["peanuts"],
        city: "Bangalore",
        budget: 500,
      });
      const second = await request(app).post("/api/eval/token").send({
        diet: "jain",
        allergens: ["gluten"],
        city: "Mumbai",
        budget: 750,
      });

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(first.body.token).not.toBe(second.body.token);

      const firstProfile = await request(app)
        .get("/api/profile")
        .set("Authorization", `Bearer ${first.body.token}`);
      expect(firstProfile.status).toBe(200);
      expect(firstProfile.body.profile.diet).toBe("veg");
      expect(firstProfile.body.profile.city).toBe("Bengaluru");
      expect(firstProfile.body.profile.defaultBudgetPaise).toBe(50000);

      await prisma.user.deleteMany({
        where: {
          isEvaluation: true,
          email: { contains: "@example.invalid" },
        },
      });
    },
  );
});
