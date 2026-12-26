export type ApiErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "ALLERGEN_VIOLATION"
  | "DIET_VIOLATION"
  | "BUDGET_EXCEEDED"
  | "RESTAURANT_CLOSED"
  | "RESTAURANT_CONFLICT"
  | "CROSS_CITY_ORDER"
  | "INVALID_QUANTITY"
  | "EMPTY_CART"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_STALE"
  | "CONFIRMATION_USED"
  | "HIGH_VALUE_CONFIRMATION_REQUIRED"
  | "ORDER_NOT_FOUND"
  | "INVALID_ORDER_TRANSITION"
  | "AI_PROVIDER_UNAVAILABLE"
  | "MCP_UNAVAILABLE"
  | "CHAT_SESSION_NOT_FOUND"
  | "CHAT_APPROVAL_REQUIRED"
  | "CHAT_APPROVAL_USED"
  | "INTERNAL_ERROR";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}
