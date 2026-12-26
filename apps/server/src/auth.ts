import crypto from "node:crypto";
import type { Request, RequestHandler } from "express";
import { ApiError } from "./errors.js";
import { prisma } from "@twiggy/database";

export type AuthenticatedRequest = Request & {
  auth?: {
    userId: string;
    sessionId: string;
  };
};

export function tokenHash(token: string) {
  const pepper = process.env.TOKEN_PEPPER;
  if (!pepper) throw new Error("TOKEN_PEPPER is required");
  return crypto.createHmac("sha256", pepper).update(token).digest("hex");
}

export function createOpaqueToken() {
  return crypto.randomBytes(32).toString("base64url");
}

export async function issueSession(userId: string) {
  const token = createOpaqueToken();
  const ttlHours = Number(process.env.SESSION_TTL_HOURS ?? "168");
  if (!Number.isFinite(ttlHours) || ttlHours <= 0) {
    throw new Error("SESSION_TTL_HOURS must be positive");
  }
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  const session = await prisma.authSession.create({
    data: {
      userId,
      tokenHash: tokenHash(token),
      expiresAt,
    },
  });
  return { token, session, expiresAt };
}

export async function revokeSession(token: string) {
  const result = await prisma.authSession.updateMany({
    where: {
      tokenHash: tokenHash(token),
      revokedAt: null,
    },
    data: { revokedAt: new Date() },
  });
  return result.count === 1;
}

export const requireAuth: RequestHandler = async (req, _res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      throw new ApiError(401, "UNAUTHORIZED", "Bearer authentication is required");
    }
    const token = header.slice("Bearer ".length).trim();
    if (!token) {
      throw new ApiError(401, "UNAUTHORIZED", "Bearer authentication is required");
    }

    const session = await prisma.authSession.findUnique({
      where: { tokenHash: tokenHash(token) },
      select: {
        id: true,
        userId: true,
        expiresAt: true,
        revokedAt: true,
      },
    });
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt.getTime() <= Date.now()
    ) {
      throw new ApiError(401, "UNAUTHORIZED", "Token is invalid, expired, or revoked");
    }

    await prisma.authSession.update({
      where: { id: session.id },
      data: { lastUsedAt: new Date() },
    });
    (req as AuthenticatedRequest).auth = {
      userId: session.userId,
      sessionId: session.id,
    };
    next();
  } catch (error) {
    next(error);
  }
};
