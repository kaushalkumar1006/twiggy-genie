import { PrismaClient } from "@prisma/client";

export * from "@prisma/client";

declare global {
  var __twiggyPrisma: PrismaClient | undefined;
}

export const prisma =
  globalThis.__twiggyPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalThis.__twiggyPrisma = prisma;
}
