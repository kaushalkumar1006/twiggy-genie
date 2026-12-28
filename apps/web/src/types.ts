import type { z } from "zod";
import {
  ChatStreamEventSchema,
  DietSchema,
} from "@twiggy/contracts";

export type Diet = z.infer<typeof DietSchema>;
export type ChatEvent = z.infer<typeof ChatStreamEventSchema>;

export interface Profile {
  name: string;
  diet: Diet;
  city: string;
  address: string | null;
  coordinates: { latitude: number; longitude: number } | null;
  defaultBudgetPaise: number | null;
  allergens: string[];
}

export interface User {
  id: string;
  name: string;
  email: string;
  isEvaluation: boolean;
  isAdmin?: boolean;
  profile: Profile | null;
}

export interface CartItem {
  dishId: string;
  restaurantId: string;
  name: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  allergensKnown: boolean;
  allergens: string[];
}

export interface Cart {
  id: string;
  version: number;
  status: "ACTIVE" | "CHECKED_OUT" | "ABANDONED";
  restaurant: { id: string; name: string; city: string; isOrderable: boolean } | null;
  items: CartItem[];
  bill: {
    subtotalPaise: number;
    deliveryFeePaise: number;
    taxPaise: number;
    totalPaise: number;
  };
  etaMinutes: number | null;
  budgetLimitPaise: number | null;
  requestRestrictions: { diets: Diet[]; allergens: string[] };
}

export interface MatchingDish {
  id: string;
  name: string;
  pricePaise: number;
  rating: number;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  spiceLevel: number;
  allergensKnown: boolean;
  allergens: string[];
  etaMinutes: number | null;
}

export interface RestaurantResult {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    isOpen: boolean;
    isOrderable: boolean;
  };
  matchingDishes: MatchingDish[];
}

export interface OrderPreview {
  confirmationId: string;
  expiresAt: string;
  requiresHighValueConfirmation: boolean;
  restaurant: { id: string; name: string };
  items: Array<{
    dishId: string;
    name: string;
    unitPricePaise: number;
    quantity: number;
    lineTotalPaise: number;
  }>;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  etaMinutes: number;
  currency: "INR";
  arrivalEstimateIsNotGuaranteed: true;
}
