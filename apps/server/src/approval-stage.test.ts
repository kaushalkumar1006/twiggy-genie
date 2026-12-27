import { describe, expect, it, vi } from "vitest";
import { ChatApprovalRequestSchema } from "@twiggy/contracts";
import { prisma } from "@twiggy/database";
import { resolveChatOrderApproval } from "./chat-approval.js";

vi.mock("@twiggy/database", async importOriginal => ({
  ...await importOriginal<typeof import("@twiggy/database")>(),
  prisma: { chatOrderApproval: { findFirst: vi.fn(), updateMany: vi.fn() } },
}));

describe("approval replay protection", () => {
  it.each([
    ["AWAITING_HIGH_VALUE", "order", "CHAT_APPROVAL_USED"],
    ["AWAITING_ORDER", "high_value", "CHAT_APPROVAL_USED"],
    ["PROCESSING", "order", "CHAT_APPROVAL_USED"],
    ["CONSUMED", "order", "CHAT_APPROVAL_USED"],
    ["REJECTED", "order", "CHAT_APPROVAL_USED"],
    ["INVALIDATED", "order", "CONFIRMATION_STALE"],
    ["EXPIRED", "order", "CONFIRMATION_EXPIRED"],
  ] as const)("refuses %s with stage %s before any writes", async (status, stage, code) => {
    vi.mocked(prisma.chatOrderApproval.findFirst).mockResolvedValueOnce(
      { status } as NonNullable<Awaited<ReturnType<typeof prisma.chatOrderApproval.findFirst>>>
    );
    await expect(resolveChatOrderApproval("user", "session", "confirmation", "approve", stage))
      .rejects.toMatchObject({ code });
    expect(prisma.chatOrderApproval.updateMany).not.toHaveBeenCalled();
  });

  it("never infers second approval from replaying a first decision", () => {
    const decision = { sessionId: "s", confirmationId: "c".repeat(32), decision: "approve" };
    expect(ChatApprovalRequestSchema.parse(decision).stage).toBe("order");
    expect(ChatApprovalRequestSchema.safeParse({ ...decision, stage: "auto" }).success).toBe(false);
  });
});
