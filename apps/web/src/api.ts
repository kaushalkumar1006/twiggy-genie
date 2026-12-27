import type { Cart, Profile, User } from "./types";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T>(
  path: string,
  token: string | null,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, cache: "no-store" });
  } catch {
    throw new ApiRequestError(0, "NETWORK_UNAVAILABLE", "The service could not be reached. Check your connection and try again.");
  }
  if (!response.ok) {
    let code = "REQUEST_FAILED";
    let message = "The request could not be completed.";
    try {
      const body: unknown = await response.json();
      if (isRecord(body) && isRecord(body.error)) {
        if (typeof body.error.code === "string") code = body.error.code;
        if (typeof body.error.message === "string") message = body.error.message;
      }
    } catch {
      // Keep the safe status-based message when the API response is not JSON.
    }
    throw new ApiRequestError(response.status, code, message);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function loadIdentity(token: string): Promise<{ user: User; profile: Profile; cart: Cart | null }> {
  const [identity, profileResponse, cartResponse] = await Promise.all([
    apiRequest<{ user: User }>("/api/auth/me", token),
    apiRequest<{ profile: Profile }>("/api/profile", token),
    apiRequest<{ cart: Cart | null }>("/api/cart", token),
  ]);
  return { user: identity.user, profile: profileResponse.profile, cart: cartResponse.cart };
}

export async function loadCart(token: string): Promise<Cart | null> {
  const response = await apiRequest<{ cart: Cart | null }>("/api/cart", token);
  return response.cart;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatPaise(amount: number): string {
  if (!Number.isSafeInteger(amount) || amount < 0) return "—";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(amount / 100);
}
