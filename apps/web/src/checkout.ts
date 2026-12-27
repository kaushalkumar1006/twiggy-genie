import type { ChatApprovalResult } from "@twiggy/contracts";
import type { Cart } from "./types";

export type Pending = Extract<ChatApprovalResult, { type: "approval_required" }>;

export function previewProblem(pending: Pending, cart: Cart | null, now: number) {
  const { preview, confirmationId, stage } = pending;
  if (Date.parse(preview.expiresAt) <= now) return "This preview expired.";
  if (!cart || !cart.items.length || confirmationId !== preview.confirmationId ||
      (stage === "high_value" && !preview.requiresHighValueConfirmation) ||
      preview.restaurant.id !== cart.restaurant?.id || preview.totalPaise !== cart.bill.totalPaise ||
      preview.items.length !== cart.items.length ||
      !preview.items.every(item => cart.items.some(current =>
        current.dishId === item.dishId && current.quantity === item.quantity &&
        current.unitPricePaise === item.unitPricePaise && current.lineTotalPaise === item.lineTotalPaise
      ))) return "Your cart no longer matches this preview.";
  return null;
}

export function canCancel(status: string) {
  return status === "PLACED" || status === "ACCEPTED";
}

export function isFinal(status: string) {
  return status === "CANCELLED" || status === "DELIVERED";
}
