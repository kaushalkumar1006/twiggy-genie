import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const envPath = path.resolve(process.cwd(), "../../.env");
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
process.env.DATABASE_URL = separateTestDatabaseUrl
  ? separateTestDatabaseUrl
  : mainDatabaseUrl!.includes("?")
    ? `${mainDatabaseUrl!}&schema=twiggy_test`
    : `${mainDatabaseUrl!}?schema=twiggy_test`;
process.env.NODE_ENV = "test";
process.env.TOKEN_PEPPER = crypto.randomBytes(32).toString("base64url");
process.env.SESSION_TTL_HOURS = "1";

const [{ createApp }, { prisma }] = await Promise.all([
  import("./app.js"),
  import("@twiggy/database"),
]);
const supertestModule = await import("supertest");
const request = supertestModule.default;

const prefix = `phase2-db-${crypto.randomUUID()}`;
const emailA = `${prefix}-a@example.invalid`;
const emailB = `${prefix}-b@example.invalid`;

async function main() {
  await prisma.user.deleteMany({
    where: { email: { startsWith: "phase2-db-" } },
  });

  const app = createApp();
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

  const dbUsers = await prisma.user.findMany({
    where: { OR: [{ email: emailA }, { email: emailB }] },
  });
  if (dbUsers.length !== 2) throw new Error("Database user isolation check failed");
  if (dbUsers.some((user) => !user.passwordHash)) {
    throw new Error("Password hash missing for a signup user");
  }

  await prisma.user.deleteMany({
    where: {
      OR: [
        { email: { startsWith: prefix } },
        { email: { startsWith: "eval-" } },
      ],
    },
  });

  console.log(JSON.stringify({
    valid: true,
    signup: "passed",
    duplicateSignup: "passed",
    login: "passed",
    invalidLogin: "passed",
    profileIsolation: "passed",
    evaluationTokens: "passed",
    revokedToken: "passed",
    invalidToken: "passed",
  }));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : "Database integration failed");
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
