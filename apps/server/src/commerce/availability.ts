import { AsyncLocalStorage } from "node:async_hooks";
import type { Restaurant } from "@twiggy/database";

export const availabilityClock = new AsyncLocalStorage<Date>();

function localTimeMinutes(date: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  return hour * 60 + minute;
}

export function isRestaurantOrderable(
  restaurant: Pick<Restaurant, "isOpen" | "openHours">,
  now = availabilityClock.getStore() ?? new Date(),
): boolean {
  if (!restaurant.isOpen) return false;
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(restaurant.openHours);
  if (!match) return false;
  const [, startHour, startMinute, endHour, endMinute] = match;
  const start = Number(startHour) * 60 + Number(startMinute);
  const end = Number(endHour) * 60 + Number(endMinute);
  const current = localTimeMinutes(now);
  return start <= end ? current >= start && current < end : current >= start || current < end;
}
