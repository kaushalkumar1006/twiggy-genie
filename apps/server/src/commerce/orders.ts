import {
  CartStatus,
  ChatOrderApprovalStatus,
  ConfirmationStatus,
  OrderStatus,
  Prisma,
  prisma,
} from "@twiggy/database";
import { ApiError } from "../errors.js";
import { HIGH_VALUE_THRESHOLD_PAISE } from "./pricing.js";
import { getValidatedCart } from "./service.js";

function classifyConfirmation(
  confirmation: { status: ConfirmationStatus; expiresAt: Date },
): never | void {
  if (confirmation.expiresAt <= new Date()) {
    throw new ApiError(410, "CONFIRMATION_EXPIRED", "Order preview has expired");
  }
  if (confirmation.status === ConfirmationStatus.CONSUMED) {
    throw new ApiError(409, "CONFIRMATION_USED", "Order preview has already been used");
  }
  if (confirmation.status !== ConfirmationStatus.PENDING) {
    throw new ApiError(409, "CONFIRMATION_STALE", "Order preview is no longer valid");
  }
}

function mapOrder(order: {
  id: string;
  status: OrderStatus;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  estimatedDeliveryMinutes: number;
  deliveryAddressSnapshot: string | null;
  createdAt: Date;
  updatedAt: Date;
  restaurant: { id: string; name: string; city: string };
  items: Array<{
    dishId: string;
    nameSnapshot: string;
    unitPricePaise: number;
    quantity: number;
  }>;
  statusEvents: Array<{ status: OrderStatus; note: string | null; createdAt: Date }>;
}) {
  return {
    orderId: order.id,
    status: order.status,
    restaurant: order.restaurant,
    items: order.items.map((item) => ({
      dishId: item.dishId,
      name: item.nameSnapshot,
      unitPricePaise: item.unitPricePaise,
      quantity: item.quantity,
      lineTotalPaise: item.unitPricePaise * item.quantity,
    })),
    subtotalPaise: order.subtotalPaise,
    deliveryFeePaise: order.deliveryFeePaise,
    taxPaise: order.taxPaise,
    totalPaise: order.totalPaise,
    etaMinutes: order.estimatedDeliveryMinutes,
    deliveryAddress: order.deliveryAddressSnapshot,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    statusEvents: order.statusEvents.map((event) => ({
      status: event.status,
      note: event.note,
      createdAt: event.createdAt.toISOString(),
    })),
  };
}

const orderInclude = {
  restaurant: { select: { id: true, name: true, city: true } },
  items: { orderBy: { dishId: "asc" as const } },
  statusEvents: { orderBy: { createdAt: "asc" as const } },
} satisfies Prisma.OrderInclude;

export async function placeOrder(
  userId: string,
  confirmationId: string,
  highValueApprovalId?: string,
) {
  const confirmation = await prisma.orderConfirmation.findUnique({
    where: { confirmationId },
  });
  if (!confirmation || confirmation.userId !== userId) {
    throw new ApiError(422, "CONFIRMATION_REQUIRED", "A valid order preview is required");
  }

  const alreadyPlaced = await prisma.order.findUnique({
    where: { confirmationId: confirmation.id },
    select: { id: true },
  });
  if (alreadyPlaced) {
    throw new ApiError(409, "CONFIRMATION_USED", "Order preview has already been used");
  }
  classifyConfirmation(confirmation);

  try {
    const order = await prisma.$transaction(async (tx) => {
      const currentConfirmation = await tx.orderConfirmation.findUnique({
        where: { id: confirmation.id },
      });
      if (!currentConfirmation) {
        throw new ApiError(422, "CONFIRMATION_REQUIRED", "A valid order preview is required");
      }
      classifyConfirmation(currentConfirmation);

      const validated = await getValidatedCart(userId, tx);
      if (
        validated.cart.id !== currentConfirmation.cartId ||
        validated.cart.version !== currentConfirmation.cartVersion ||
        validated.cartFingerprint !== currentConfirmation.cartHash ||
        validated.policyFingerprint !== currentConfirmation.policyFingerprint ||
        validated.bill.totalPaise !== currentConfirmation.totalPaise ||
        validated.budgetLimitPaise !== currentConfirmation.budgetLimitPaise
      ) {
        throw new ApiError(409, "CONFIRMATION_STALE", "Cart, prices, profile, or budget changed after preview");
      }

      let approval: { id: string; totalPaise: number; expiresAt: Date; consumedAt: Date | null } | null = null;
      if (validated.bill.totalPaise > HIGH_VALUE_THRESHOLD_PAISE) {
        if (!highValueApprovalId) {
          throw new ApiError(422, "HIGH_VALUE_CONFIRMATION_REQUIRED", "Additional approval is required for orders above ₹2,000");
        }
        approval = await tx.highValueApproval.findFirst({
          where: {
            approvalId: highValueApprovalId,
            userId,
            orderConfirmationId: currentConfirmation.id,
          },
          select: { id: true, totalPaise: true, expiresAt: true, consumedAt: true },
        });
        if (
          !approval ||
          approval.totalPaise !== validated.bill.totalPaise ||
          approval.expiresAt <= new Date() ||
          approval.consumedAt !== null
        ) {
          throw new ApiError(422, "HIGH_VALUE_CONFIRMATION_REQUIRED", "A valid additional order approval is required");
        }
      }

      const consumed = await tx.orderConfirmation.updateMany({
        where: {
          id: currentConfirmation.id,
          userId,
          status: ConfirmationStatus.PENDING,
          cartVersion: validated.cart.version,
          cartHash: validated.cartFingerprint,
          policyFingerprint: validated.policyFingerprint,
        },
        data: {
          status: ConfirmationStatus.CONSUMED,
          consumedAt: new Date(),
        },
      });
      if (consumed.count !== 1) {
        throw new ApiError(409, "CONFIRMATION_USED", "Order preview was already consumed");
      }
      if (approval) {
        const consumedApproval = await tx.highValueApproval.updateMany({
          where: {
            id: approval.id,
            consumedAt: null,
            expiresAt: { gt: new Date() },
          },
          data: { consumedAt: new Date() },
        });
        if (consumedApproval.count !== 1) {
          throw new ApiError(409, "HIGH_VALUE_CONFIRMATION_REQUIRED", "Additional approval was already used");
        }
      }

      const cartClaim = await tx.cart.updateMany({
        where: {
          id: validated.cart.id,
          userId,
          status: CartStatus.ACTIVE,
          version: validated.cart.version,
        },
        data: {
          status: CartStatus.CHECKED_OUT,
          version: { increment: 1 },
        },
      });
      if (cartClaim.count !== 1) {
        throw new ApiError(409, "CONFIRMATION_STALE", "Cart changed during checkout");
      }

      const created = await tx.order.create({
        data: {
          userId,
          restaurantId: validated.cart.restaurant!.id,
          confirmationId: currentConfirmation.id,
          status: OrderStatus.PLACED,
          subtotalPaise: validated.bill.subtotalPaise,
          deliveryFeePaise: validated.bill.deliveryFeePaise,
          taxPaise: validated.bill.taxPaise,
          totalPaise: validated.bill.totalPaise,
          estimatedDeliveryMinutes: validated.etaMinutes,
          deliveryAddressSnapshot: validated.profile.address,
          idempotencyKey: currentConfirmation.id,
          items: {
            create: validated.bill.items.map((item) => ({
              dishId: item.dishId,
              nameSnapshot: item.name,
              unitPricePaise: item.unitPricePaise,
              quantity: item.quantity,
            })),
          },
          statusEvents: {
            create: { status: OrderStatus.PLACED, note: "Order placed" },
          },
        },
        include: orderInclude,
      });
      await tx.cartItem.deleteMany({ where: { cartId: validated.cart.id } });
      await tx.orderConfirmation.updateMany({
        where: {
          cartId: validated.cart.id,
          status: ConfirmationStatus.PENDING,
        },
        data: { status: ConfirmationStatus.INVALIDATED },
      });
      await tx.chatOrderApproval.updateMany({
        where: {
          cartId: validated.cart.id,
          status: {
            in: [
              ChatOrderApprovalStatus.AWAITING_ORDER,
              ChatOrderApprovalStatus.AWAITING_HIGH_VALUE,
            ],
          },
        },
        data: { status: ChatOrderApprovalStatus.INVALIDATED },
      });
      return created;
    }, { maxWait: 10000, timeout: 20000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return mapOrder(order);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) {
      const retryResult = await prisma.order.findUnique({
        where: { confirmationId: confirmation.id },
        select: { id: true },
      });
      if (retryResult) {
        throw new ApiError(409, "CONFIRMATION_USED", "Order preview has already been used");
      }
      throw new ApiError(409, "CONFIRMATION_USED", "Order preview has already been used");
    }
    throw error;
  }
}

const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  [OrderStatus.PLACED]: OrderStatus.ACCEPTED,
  [OrderStatus.ACCEPTED]: OrderStatus.PREPARING,
  [OrderStatus.PREPARING]: OrderStatus.OUT_FOR_DELIVERY,
  [OrderStatus.OUT_FOR_DELIVERY]: OrderStatus.DELIVERED,
};

const ELAPSED_THRESHOLDS_SECONDS: Partial<Record<OrderStatus, number>> = {
  [OrderStatus.PLACED]: Number(process.env.ORDER_ACCEPT_AFTER_SECONDS ?? "30"),
  [OrderStatus.ACCEPTED]: Number(process.env.ORDER_PREPARE_AFTER_SECONDS ?? "90"),
  [OrderStatus.PREPARING]: Number(process.env.ORDER_DISPATCH_AFTER_SECONDS ?? "180"),
  [OrderStatus.OUT_FOR_DELIVERY]: Number(process.env.ORDER_DELIVER_AFTER_SECONDS ?? "600"),
};

export async function advanceOrderLifecycle(
  orderId: string,
  now = new Date(),
) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, createdAt: true },
    });
    if (!order || order.status === OrderStatus.CANCELLED || order.status === OrderStatus.DELIVERED) {
      return order?.status ?? null;
    }
    const thresholdSeconds = ELAPSED_THRESHOLDS_SECONDS[order.status];
    const nextStatus = NEXT_STATUS[order.status];
    if (thresholdSeconds === undefined || !nextStatus || now.getTime() < order.createdAt.getTime() + thresholdSeconds * 1000) {
      return order.status;
    }
    await prisma.$transaction(async (tx) => {
      const changed = await tx.order.updateMany({
        where: { id: order.id, status: order.status },
        data: { status: nextStatus },
      });
      if (changed.count === 1) {
        await tx.orderStatusEvent.create({
          data: {
            orderId: order.id,
            status: nextStatus,
            note: `Automatically advanced to ${nextStatus}`,
            createdAt: now,
          },
        });
      }
    }, { maxWait: 10000, timeout: 15000 });
  }
  return (await prisma.order.findUnique({ where: { id: orderId }, select: { status: true } }))?.status ?? null;
}

export async function trackOrder(userId: string, orderId: string) {
  const existing = await prisma.order.findFirst({
    where: { id: orderId, userId },
    select: { id: true },
  });
  if (!existing) throw new ApiError(404, "ORDER_NOT_FOUND", "Order was not found");
  await advanceOrderLifecycle(existing.id);
  const order = await prisma.order.findFirst({
    where: { id: existing.id, userId },
    include: orderInclude,
  });
  if (!order) throw new ApiError(404, "ORDER_NOT_FOUND", "Order was not found");
  return mapOrder(order);
}

export async function listOrders(userId: string) {
  const ids = await prisma.order.findMany({
    where: { userId },
    select: { id: true },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  for (const order of ids) await advanceOrderLifecycle(order.id);
  const orders = await prisma.order.findMany({
    where: { userId },
    include: orderInclude,
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return orders.map(mapOrder);
}

export async function cancelOrder(userId: string, orderId: string, reason?: string) {
  const existing = await prisma.order.findFirst({
    where: { id: orderId, userId },
    select: { id: true, status: true },
  });
  if (!existing) throw new ApiError(404, "ORDER_NOT_FOUND", "Order was not found");
  if (existing.status === OrderStatus.CANCELLED) return trackOrder(userId, orderId);

  const cancelled = await prisma.$transaction(async (tx) => {
    const current = await tx.order.findFirst({
      where: { id: orderId, userId },
      select: { id: true, status: true },
    });
    if (!current) throw new ApiError(404, "ORDER_NOT_FOUND", "Order was not found");
    if (current.status === OrderStatus.CANCELLED) {
      return true;
    }
    if (current.status !== OrderStatus.PLACED && current.status !== OrderStatus.ACCEPTED) {
      return false;
    }
    const updated = await tx.order.updateMany({
      where: { id: current.id, userId, status: current.status },
      data: { status: OrderStatus.CANCELLED },
    });
    if (updated.count === 1) {
      await tx.orderStatusEvent.create({
        data: {
          orderId,
          status: OrderStatus.CANCELLED,
          note: reason ? `Cancelled: ${reason}` : "Cancelled by user",
        },
      });
      return true;
    }
    return false;
  }, { maxWait: 10000, timeout: 15000 });

  if (!cancelled) {
    throw new ApiError(409, "INVALID_ORDER_TRANSITION", "Orders can only be cancelled before preparation begins");
  }
  return trackOrder(userId, orderId);
}
