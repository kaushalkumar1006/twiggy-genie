import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";

const state = vi.hoisted(() => ({ evaluation: false }));
vi.mock("@twiggy/database", async importOriginal => ({
  ...await importOriginal<typeof import("@twiggy/database")>(),
  prisma: {
    authSession: {
      findUnique: async () => ({ userId: "verified", id: "session", expiresAt: new Date(Date.now() + 60000) }),
      update: async () => undefined,
    },
    user: {
      findFirst: async ({ where }: { where: { id: string; isEvaluation: boolean } }) =>
        where.id === "verified" && where.isEvaluation === state.evaluation ? { id: where.id } : null,
      count: async () => 3,
    },
    restaurant: { findMany: async () => [{ isOpen: false, openHours: "00:00-23:59" }] },
    dish: { count: async () => 25 },
    order: {
      groupBy: async () => [{ status: "PLACED", _count: { _all: 1 } }],
      findMany: async () => [{ status: "PLACED", createdAt: new Date(0), totalPaise: 12345, userId: "private" }],
    },
  },
}));

const app = createApp();
const path = "/api/admin/overview";
const authenticated = () => request(app).get(path).set("Authorization", "Bearer test");
afterEach(() => { vi.unstubAllEnvs(); state.evaluation = false; });

describe("read-only operations", () => {
  it("denies anonymous and self-declared administrators", async () => {
    vi.stubEnv("TOKEN_PEPPER", "test");
    vi.stubEnv("ADMIN_USER_IDS", "other");
    await request(app).get(path).expect(401);
    await authenticated().query({ userId: "other", admin: true }).expect(403);
  });
  it("rejects evaluation identities even if misconfigured in the allowlist", async () => {
    vi.stubEnv("TOKEN_PEPPER", "test");
    vi.stubEnv("ADMIN_USER_IDS", "verified");
    state.evaluation = true;
    await authenticated().expect(403);
  });
  it("returns only aggregate counts and redacted recent orders", async () => {
    vi.stubEnv("TOKEN_PEPPER", "test");
    vi.stubEnv("ADMIN_USER_IDS", "verified");
    const result = await authenticated().expect(200);
    expect(result.headers["cache-control"]).toContain("no-store");
    expect(result.body).toEqual({ users: 3, restaurants: 1, available: 0, orders: 1, dishes: 25,
      statuses: [{ status: "PLACED", count: 1 }],
      recent: [{ day: "1970-01-01", status: "PLACED", totalPaise: 12345 }] });
  });
});