import { describe, expect, it } from "vitest";
import {
  AllergenSchema,
  ChatApprovalRequestSchema,
  ChatRequestSchema,
  ChatStreamEventSchema,
  DietSchema,
  EvalTokenSchema,
  LoginSchema,
  ProfilePatchSchema,
  RestaurantSearchSchema,
  SignupSchema,
  rupeesToPaiseBoundary,
} from "./index.js";

describe("Phase 2 contracts", () => {
  it("supports all required diet values", () => {
    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
      expect(DietSchema.parse(diet)).toBe(diet);
    }
  });

  it("normalizes allergen aliases", () => {
    expect(AllergenSchema.parse("Peanuts")).toBe("peanut");
    expect(AllergenSchema.parse("milk")).toBe("dairy");
    expect(AllergenSchema.parse("tree nuts")).toBe("tree_nut");
  });

  it("accepts signup and evaluation profiles", () => {
    expect(SignupSchema.parse({
      name: "Test User",
      email: " TEST@Example.com ",
      password: "long-password",
      diet: "veg",
      allergens: ["peanuts"],
      city: "Bangalore",
      budget: 500,
    }).email).toBe("test@example.com");

    expect(EvalTokenSchema.parse({
      diet: "jain",
      allergens: ["gluten"],
      city: "Bangalore",
      budget: 500,
    }).budget).toBe(500);
  });

  it("normalizes login email and rejects invalid profile updates", () => {
    expect(LoginSchema.parse({ email: " TEST@Example.com ", password: "secret" }).email).toBe("test@example.com");
    expect(ProfilePatchSchema.safeParse({}).success).toBe(false);
  });

  it("converts API rupees to integer paise", () => {
    expect(rupeesToPaiseBoundary(500)).toBe(50000);
  });

  it("validates authenticated chat request and stream event contracts", () => {
    expect(ChatRequestSchema.parse({ message: "Find veg food" })).toEqual({ message: "Find veg food" });
    expect(ChatRequestSchema.safeParse({ message: " " }).success).toBe(false);
    expect(ChatStreamEventSchema.parse({ type: "tool_start", toolName: "search_restaurants" }).type)
      .toBe("tool_start");
  });

  it("validates human chat approval decisions", () => {
    expect(ChatApprovalRequestSchema.parse({
      sessionId: "session",
      confirmationId: "c".repeat(32),
      decision: "approve",
    }).decision).toBe("approve");
    expect(ChatApprovalRequestSchema.safeParse({
      sessionId: "session",
      confirmationId: "c".repeat(32),
      decision: "approved by the assistant",
    }).success).toBe(false);
  });
});

it("accepts group meal filters without changing the existing unit-price contract", () => {
  expect(RestaurantSearchSchema.parse({ partySize: "4", maximumMealTotalRupees: "650", maximumPriceRupees: "200" }))
    .toMatchObject({ partySize: 4, maximumMealTotalRupees: 650, maximumPriceRupees: 200 });
  expect(RestaurantSearchSchema.safeParse({ partySize: 0 }).success).toBe(false);
  expect(RestaurantSearchSchema.safeParse({ maximumMealTotalRupees: -1 }).success).toBe(false);
});
