import type { Restaurant } from "@twiggy/database";

const EARTH_RADIUS_KM = 6371.0088;

export type Coordinates = { latitude: number; longitude: number };

export function distanceKm(from: Coordinates, to: Coordinates): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDelta = toRadians(to.latitude - from.latitude);
  const longitudeDelta = toRadians(to.longitude - from.longitude);
  const firstLatitude = toRadians(from.latitude);
  const secondLatitude = toRadians(to.latitude);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function cityCentroid(restaurants: readonly Pick<Restaurant, "latitude" | "longitude">[]): Coordinates | null {
  if (restaurants.length === 0) return null;
  const total = restaurants.reduce(
    (sum, restaurant) => ({
      latitude: sum.latitude + restaurant.latitude,
      longitude: sum.longitude + restaurant.longitude,
    }),
    { latitude: 0, longitude: 0 },
  );
  return {
    latitude: total.latitude / restaurants.length,
    longitude: total.longitude / restaurants.length,
  };
}

export function travelMinutes(
  from: Coordinates,
  to: Coordinates,
  speedKph = Number(process.env.TRAVEL_SPEED_KPH ?? "25"),
): number {
  if (!Number.isFinite(speedKph) || speedKph <= 0) {
    throw new Error("TRAVEL_SPEED_KPH must be a positive number");
  }
  return Math.ceil((distanceKm(from, to) / speedKph) * 60);
}

export function calculateEtaMinutes(
  restaurant: Pick<Restaurant, "latitude" | "longitude">,
  destination: Coordinates,
  maxPreparationMinutes: number,
  speedKph?: number,
): number {
  return maxPreparationMinutes + travelMinutes(restaurant, destination, speedKph);
}
