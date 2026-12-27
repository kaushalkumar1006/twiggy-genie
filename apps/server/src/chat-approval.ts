import {
  ChatOrderApprovalStatus,
  ConfirmationStatus,
  prisma,
} from "@twiggy/database";
import {
  ChatApprovalResultSchema,
  OrderPreviewSchema,
  type ChatApprovalResult,
} from "@twiggy/contracts";
import { z } from "zod";
import { ApiError } from "./errors.js";
import { getValidatedCart, issueHighValueApproval } from "./commerce/service.js";
import { placeOrder } from "./commerce/orders.js";
import { HIGH_VALUE_THRESHOLD_PAISE } from "./commerce/pricing.js";

const ACTIVE_APPROVAL_STATUSES: ChatOrderApprovalStatus[] = [
  ChatOrderApprovalStatus.AWAITING_ORDER,
  ChatOrderApprovalStatus.AWAITING_HIGH_VALUE,
];

type OrderPreview = z.infer<typeof OrderPreviewSchema>;
type ApprovalDecision = "approve" | "reject";

export function approvalEvent(
  sessionId: string,
  confirmationId: string,
  stage: "order" | "high_value",
  preview: OrderPreview,
): ChatApprovalResult {
  return ChatApprovalResultSchema.parse({
    type: "approval_required",
    sessionId,
    confirmationId,
    stage,
    preview,
    message: stage === "order"
      ? "Review this exact order preview, then explicitly approve or reject it."
      : "This total exceeds ₹2,000. Explicitly approve this exact order a second time.",
  });
}

async function invalidateApproval(id: string, status: ChatOrderApprovalStatus) {
  await prisma.chatOrderApproval.updateMany({
    where: { id, status: { in: ACTIVE_APPROVAL_STATUSES } },
    data: { status },
  });
}

async function assertApprovalCurrent(approval: {
  id: string;
  userId: string;
  cartId: string;
  cartVersion: number;
  totalPaise: number;
  expiresAt: Date;
  orderConfirmation: {
    userId: string;
    cartId: string;
    cartVersion: number;
    totalPaise: number;
    cartHash: string;
    policyFingerprint: string;
    budgetLimitPaise: number | null;
    expiresAt: Date;
    status: ConfirmationStatus;
  };
}) {
  const { orderConfirmation: confirmation } = approval;
  if (approval.expiresAt <= new Date() || confirmation.expiresAt <= new Date()) {
    await invalidateApproval(approval.id, ChatOrderApprovalStatus.EXPIRED);
    throw new ApiError(410, "CONFIRMATION_EXPIRED", "Order preview has expired");
  }
  if (confirmation.status === ConfirmationStatus.CONSUMED) {
    await prisma.chatOrderApproval.updateMany({
      where: { id: approval.id, status: { in: ACTIVE_APPROVAL_STATUSES } },
      data: { status: ChatOrderApprovalStatus.CONSUMED },
    });
    throw new ApiError(409, "CHAT_APPROVAL_USED", "This chat approval has already been used");
  }
  if (
    confirmation.userId !== approval.userId ||
    confirmation.status !== ConfirmationStatus.PENDING ||
    confirmation.cartId !== approval.cartId ||
    confirmation.cartVersion !== approval.cartVersion ||
    confirmation.totalPaise !== approval.totalPaise
  ) {
    await invalidateApproval(approval.id, ChatOrderApprovalStatus.INVALIDATED);
    throw new ApiError(409, "CONFIRMATION_STALE", "Cart, prices, profile, or preview changed after approval was requested");
  }

  try {
    const current = await getValidatedCart(approval.userId);
    if (
      current.cart.id !== approval.cartId ||
      current.cart.version !== approval.cartVersion ||
      current.cartFingerprint !== confirmation.cartHash ||
      current.policyFingerprint !== confirmation.policyFingerprint ||
      current.bill.totalPaise !== approval.totalPaise ||
      current.bill.totalPaise !== confirmation.totalPaise ||
      current.budgetLimitPaise !== confirmation.budgetLimitPaise
    ) {
      await invalidateApproval(approval.id, ChatOrderApprovalStatus.INVALIDATED);
      throw new ApiError(409, "CONFIRMATION_STALE", "Cart, prices, profile, or preview changed after approval was requested");
    }
  } catch (error) {
    if (!(error instanceof ApiError) || error.code === "CONFIRMATION_STALE") throw error;
    await invalidateApproval(approval.id, ChatOrderApprovalStatus.INVALIDATED);
    throw new ApiError(409, "CONFIRMATION_STALE", "Cart, prices, profile, or preview changed after approval was requested");
  }
}

export async function createChatOrderApproval(
  userId: string,
  sessionId: string,
  untrustedPreview: unknown,
) {
  const preview = OrderPreviewSchema.parse(untrustedPreview);
  const [session, confirmation] = await Promise.all([
    prisma.chatSession.findFirst({
      where: { id: sessionId, userId },
      select: { id: true },
    }),
    prisma.orderConfirmation.findUnique({
      where: { confirmationId: preview.confirmationId },
      select: {
        id: true,
        userId: true,
        cartId: true,
        cartVersion: true,
        totalPaise: true,
        cartHash: true,
        policyFingerprint: true,
        budgetLimitPaise: true,
        expiresAt: true,
        status: true,
      },
    }),
  ]);
  if (!session) throw new ApiError(404, "CHAT_SESSION_NOT_FOUND", "Chat session was not found");
  if (
    !confirmation ||
    confirmation.userId !== userId ||
    confirmation.status !== ConfirmationStatus.PENDING ||
    confirmation.expiresAt <= new Date() ||
    confirmation.totalPaise !== preview.totalPaise ||
    confirmation.expiresAt.toISOString() !== preview.expiresAt ||
    preview.requiresHighValueConfirmation !== (confirmation.totalPaise > HIGH_VALUE_THRESHOLD_PAISE)
  ) {
    throw new ApiError(409, "CONFIRMATION_STALE", "Order preview is no longer current");
  }
  const current = await getValidatedCart(userId);
  if (current.cart.id !== confirmation.cartId ||
      current.cart.version !== confirmation.cartVersion ||
      current.cartFingerprint !== confirmation.cartHash ||
      current.policyFingerprint !== confirmation.policyFingerprint ||
      current.bill.totalPaise !== confirmation.totalPaise ||
      current.budgetLimitPaise !== confirmation.budgetLimitPaise) {
    throw new ApiError(409, "CONFIRMATION_STALE", "Order preview is no longer current");
  }

  return prisma.$transaction(async (tx) => {
    await tx.chatOrderApproval.updateMany({
      where: {
        userId,
        chatSessionId: sessionId,
        status: { in: ACTIVE_APPROVAL_STATUSES },
      },
      data: { status: ChatOrderApprovalStatus.INVALIDATED },
    });
    return tx.chatOrderApproval.create({
      data: {
        userId,
        chatSessionId: sessionId,
        orderConfirmationId: confirmation.id,
        cartId: confirmation.cartId,
        cartVersion: confirmation.cartVersion,
        totalPaise: confirmation.totalPaise,
        previewSnapshot: preview,
        expiresAt: confirmation.expiresAt,
      },
    });
  });
}

export async function getPendingChatOrderApproval(userId: string, sessionId: string) {
  return prisma.chatOrderApproval.findFirst({
    where: {
      userId,
      chatSessionId: sessionId,
      status: { in: ACTIVE_APPROVAL_STATUSES },
    },
    include: { orderConfirmation: true },
    orderBy: { createdAt: "desc" },
  });
}

export async function expireChatOrderApproval(id: string) {
  await prisma.chatOrderApproval.updateMany({
    where: {
      id,
      status: { in: ACTIVE_APPROVAL_STATUSES },
      expiresAt: { lte: new Date() },
    },
    data: { status: ChatOrderApprovalStatus.EXPIRED },
  });
}

export function classifyHumanApprovalReply(message: string): "approve" | "reject" | "ambiguous" | "other" {
  const normalized = message
    .trim()
    .toLowerCase()
    .replace(/[.,!?;:'"]/g, "")
    .replace(/\s+/g, " ");
  const approvals = new Set([
    "yes",
    "yes place order",
    "yes place the order",
    "confirm",
    "confirm order",
    "confirm the order",
    "i confirm",
    "i confirm the order",
    "i approve this order",
    "go ahead",
    "place the order",
    "proceed",
    "haan",
    "han",
    "हाँ",
    "हां",
    "haan order place karo",
    "haan order kar do",
    "order place karo",
    "हाँ ऑर्डर करो",
    "हां ऑर्डर करो",
  ]);
  const rejections = new Set([
    "no",
    "no cancel",
    "no place order",
    "do not place the order",
    "dont place the order",
    "cancel",
    "cancel order",
    "reject",
    "nahi",
    "nahin",
    "नहीं",
    "order mat karo",
    "ऑर्डर मत करो",
  ]);
  const ambiguous = new Set([
    "ok",
    "okay",
    "sure",
    "maybe",
    "perhaps",
    "sounds good",
    "looks good",
    "thats fine",
    "ठीक है",
  ]);
  if (approvals.has(normalized)) return "approve";
  if (rejections.has(normalized)) return "reject";
  if (ambiguous.has(normalized)) return "ambiguous";
  return "other";
}

export async function resolveChatOrderApproval(
  userId: string,
  sessionId: string,
  confirmationId: string,
  decision: ApprovalDecision,
  expectedStage?: "order" | "high_value",
): Promise<ChatApprovalResult> {
  const approval = await prisma.chatOrderApproval.findFirst({
    where: {
      userId,
      chatSessionId: sessionId,
      orderConfirmation: { confirmationId },
    },
    include: { orderConfirmation: true },
  });
  if (!approval) {
    throw new ApiError(404, "CHAT_APPROVAL_REQUIRED", "No approval is active for this conversation and preview");
  }
  if (
    approval.status === ChatOrderApprovalStatus.CONSUMED ||
    approval.status === ChatOrderApprovalStatus.PROCESSING ||
    approval.status === ChatOrderApprovalStatus.REJECTED
  ) {
    throw new ApiError(409, "CHAT_APPROVAL_USED", "This chat approval is no longer available");
  }
  if (approval.status === ChatOrderApprovalStatus.INVALIDATED) {
    throw new ApiError(409, "CONFIRMATION_STALE", "Cart, prices, profile, or preview changed after approval was requested");
  }
  if (approval.status === ChatOrderApprovalStatus.EXPIRED) {
    throw new ApiError(410, "CONFIRMATION_EXPIRED", "Order preview has expired");
  }

  if (expectedStage && expectedStage !== (approval.status === "AWAITING_HIGH_VALUE" ? "high_value" : "order")) {
    throw new ApiError(409, "CHAT_APPROVAL_USED", "This decision belongs to an earlier approval step. Request a new preview.");
  }
  const preview = OrderPreviewSchema.parse(approval.previewSnapshot);
  if (decision === "reject") {
    const rejected = await prisma.$transaction(async (tx) => {
      const result = await tx.chatOrderApproval.updateMany({
        where: {
          id: approval.id,
          status: approval.status,
        },
        data: { status: ChatOrderApprovalStatus.REJECTED },
      });
      if (result.count === 1) {
        await tx.orderConfirmation.updateMany({
          where: {
            id: approval.orderConfirmationId,
            userId,
            status: ConfirmationStatus.PENDING,
          },
          data: { status: ConfirmationStatus.INVALIDATED },
        });
      }
      return result;
    });
    if (rejected.count !== 1) {
      throw new ApiError(409, "CHAT_APPROVAL_USED", "This chat approval is no longer available");
    }
    return ChatApprovalResultSchema.parse({
      type: "approval_rejected",
      sessionId,
      confirmationId,
    });
  }

  await assertApprovalCurrent(approval);
  if (
    approval.status === ChatOrderApprovalStatus.AWAITING_ORDER &&
    approval.totalPaise > HIGH_VALUE_THRESHOLD_PAISE
  ) {
    const advanced = await prisma.chatOrderApproval.updateMany({
      where: { id: approval.id, status: ChatOrderApprovalStatus.AWAITING_ORDER },
      data: {
        status: ChatOrderApprovalStatus.AWAITING_HIGH_VALUE,
        approvedAt: new Date(),
      },
    });
    if (advanced.count !== 1) {
      throw new ApiError(409, "CHAT_APPROVAL_USED", "This chat approval is no longer available");
    }
    return approvalEvent(sessionId, confirmationId, "high_value", preview);
  }

  const processingStatus = approval.status;
  const claimed = await prisma.chatOrderApproval.updateMany({
    where: { id: approval.id, status: processingStatus },
    data: { status: ChatOrderApprovalStatus.PROCESSING },
  });
  if (claimed.count !== 1) {
    throw new ApiError(409, "CHAT_APPROVAL_USED", "This chat approval is no longer available");
  }

  try {
    const highValueApproval = processingStatus === ChatOrderApprovalStatus.AWAITING_HIGH_VALUE
      ? await issueHighValueApproval(userId, confirmationId)
      : undefined;
    const order = await placeOrder(
      userId,
      confirmationId,
      highValueApproval?.highValueApprovalId,
    );
    await prisma.chatOrderApproval.updateMany({
      where: { id: approval.id, status: ChatOrderApprovalStatus.PROCESSING },
      data: {
        status: ChatOrderApprovalStatus.CONSUMED,
        consumedAt: new Date(),
      },
    });
    return ChatApprovalResultSchema.parse({
      type: "order_placed",
      sessionId,
      orderId: order.orderId,
      totalPaise: order.totalPaise,
      status: "PLACED",
    });
  } catch (error) {
    const placedOrder = await prisma.order.findUnique({
      where: { confirmationId: approval.orderConfirmationId },
      select: { id: true },
    });
    if (placedOrder) {
      await prisma.chatOrderApproval.updateMany({
        where: { id: approval.id, status: ChatOrderApprovalStatus.PROCESSING },
        data: { status: ChatOrderApprovalStatus.CONSUMED, consumedAt: new Date() },
      });
    } else {
      const nextStatus = error instanceof ApiError && (
        error.code === "CONFIRMATION_STALE" ||
        error.code === "CONFIRMATION_EXPIRED" ||
        error.code === "CONFIRMATION_REQUIRED"
      )
        ? error.code === "CONFIRMATION_EXPIRED"
          ? ChatOrderApprovalStatus.EXPIRED
          : ChatOrderApprovalStatus.INVALIDATED
        : processingStatus;
      await prisma.chatOrderApproval.updateMany({
        where: { id: approval.id, status: ChatOrderApprovalStatus.PROCESSING },
        data: { status: nextStatus },
      });
    }
    throw error;
  }
}
