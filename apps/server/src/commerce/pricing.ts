import { ApiError } from "../errors.js";

export const HIGH_VALUE_THRESHOLD_PAISE = 200_000;

export type PricedItem = {
  dishId: string;
  name: string;
  unitPricePaise: number;
  quantity: number;
};

export type Bill = {
  items: Array<PricedItem & { lineTotalPaise: number }>;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
};

export function calculateBill(items: readonly PricedItem[]): Bill {
  const itemLines = items.map((item) => {
    if (!Number.isSafeInteger(item.unitPricePaise) || item.unitPricePaise < 0) {
      throw new Error("Dish price must be a nonnegative integer number of paise");
    }
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) {
      throw new ApiError(422, "INVALID_QUANTITY", "Quantity must be an integer between 1 and 99");
    }
    return { ...item, lineTotalPaise: item.unitPricePaise * item.quantity };
  });
  const subtotalPaise = itemLines.reduce((sum, item) => sum + item.lineTotalPaise, 0);
  if (!Number.isSafeInteger(subtotalPaise)) throw new Error("Bill exceeds safe integer range");

  // The dataset defines no delivery charge or tax; no undocumented fees are added.
  const deliveryFeePaise = 0;
  const taxPaise = 0;
  return {
    items: itemLines,
    subtotalPaise,
    deliveryFeePaise,
    taxPaise,
    totalPaise: subtotalPaise + deliveryFeePaise + taxPaise,
  };
}

export function assertWithinBudget(totalPaise: number, budgetPaise: number | null): void {
  if (budgetPaise !== null && totalPaise > budgetPaise) {
    throw new ApiError(422, "BUDGET_EXCEEDED", "Cart total exceeds the authorized budget", {
      totalPaise,
      budgetLimitPaise: budgetPaise,
    });
  }
}
