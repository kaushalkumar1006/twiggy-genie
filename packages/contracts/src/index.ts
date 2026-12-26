import { z } from "zod";

export const DietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
export type Diet = z.infer<typeof DietSchema>;

const rupeesToPaise = (value: number) => Math.round(value * 100);

export const AllergenSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .transform((value) => {
    const normalized = value.toLowerCase().replace(/[\s-]+/g, "_");
    const aliases: Record<string, string> = {
      peanuts: "peanut",
      peanut: "peanut",
      milk: "dairy",
      dairy: "dairy",
      soy: "soy",
      soya: "soy",
      wheat: "gluten",
      gluten: "gluten",
      eggs: "egg",
      egg: "egg",
      shellfish: "shellfish",
      seafood: "shellfish",
      treenut: "tree_nut",
      tree_nuts: "tree_nut",
      tree_nut: "tree_nut",
    };
    return aliases[normalized] ?? normalized;
  });

export const SignupSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().transform((value) => value.toLowerCase()),
  password: z.string().min(10).max(128),
  diet: DietSchema.optional().default("veg"),
  allergens: z.array(AllergenSchema).max(20).optional().default([]),
  city: z.string().trim().min(1).max(100).optional(),
  address: z.string().trim().max(300).optional(),
  latitude: z.number().finite().min(-90).max(90).optional(),
  longitude: z.number().finite().min(-180).max(180).optional(),
  budget: z.number().finite().nonnegative().max(100000).optional(),
});

export const LoginSchema = z.object({
  email: z.string().trim().email().transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
});

export const EvalTokenSchema = z.object({
  diet: DietSchema,
  allergens: z.array(AllergenSchema).max(20).default([]),
  city: z.string().trim().min(1).max(100),
  budget: z.number().finite().nonnegative().max(100000).optional(),
});

export const ProfilePatchSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  address: z.string().trim().max(300).nullable().optional(),
  city: z.string().trim().min(1).max(100).optional(),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  diet: DietSchema.optional(),
  allergens: z.array(AllergenSchema).max(20).optional(),
  budget: z.number().finite().nonnegative().max(100000).nullable().optional(),
}).refine((value) => Object.keys(value).length > 0, "At least one profile field is required");

const optionalPositiveNumber = z.number().finite().nonnegative();

export const RestaurantSearchSchema = z.object({
  city: z.string().trim().min(1).max(100).optional(),
  cuisine: z.string().trim().min(1).max(80).optional(),
  diet: DietSchema.optional(),
  allergens: z.array(AllergenSchema).max(20).optional(),
  minimumRating: z.coerce.number().finite().min(0).max(5).optional(),
  minimumPriceRupees: z.coerce.number().finite().nonnegative().max(100000).optional(),
  maximumPriceRupees: z.coerce.number().finite().nonnegative().max(100000).optional(),
  spiceLevel: z.coerce.number().int().min(0).max(5).optional(),
  maximumEtaMinutes: z.coerce.number().int().positive().max(360).optional(),
  openOnly: z.enum(["true", "false"]).optional().default("true").transform((value) => value === "true"),
  keyword: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().positive().max(1000).optional().default(1),
  pageSize: z.coerce.number().int().positive().max(50).optional().default(20),
});

export const AddCartItemSchema = z.object({
  dishId: z.string().regex(/^D\d{4}$/),
  quantity: z.number().int().min(-100000).max(100000).default(1),
  quantityMode: z.enum(["increment", "set"]).default("increment"),
  requestBudgetRupees: optionalPositiveNumber.optional(),
  diet: DietSchema.optional(),
  allergens: z.array(AllergenSchema).max(20).optional(),
});

export const UpdateCartItemSchema = z.object({
  quantity: z.number().int().min(-100000).max(100000),
  requestBudgetRupees: optionalPositiveNumber.optional(),
  diet: DietSchema.optional(),
  allergens: z.array(AllergenSchema).max(20).optional(),
});

export const BudgetOverrideSchema = z.object({
  maximumBudgetRupees: z.number().finite().positive().max(100000),
  approvalText: z.literal("I authorize this budget limit"),
});

export const PreviewOrderSchema = z.object({}).strict();

export const HighValueApprovalSchema = z.object({
  confirmationId: z.string().min(20).max(200),
  approvalText: z.literal("I explicitly approve this order above ₹2,000"),
});

export const PlaceOrderSchema = z.object({
  confirmationId: z.string().min(20).max(200).optional(),
  highValueApprovalId: z.string().min(20).max(200).optional(),
});

export const CancelOrderSchema = z.object({
  reason: z.string().trim().max(200).optional(),
}).default({});

export const ChatRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(128).optional(),
  message: z.string().trim().min(1).max(4000),
}).strict();

export const ChatStreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session"), sessionId: z.string() }),
  z.object({ type: z.literal("text_delta"), text: z.string() }),
  z.object({ type: z.literal("tool_start"), toolName: z.string() }),
  z.object({ type: z.literal("tool_result"), toolName: z.string(), result: z.unknown() }),
  z.object({ type: z.literal("preview"), result: z.unknown() }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }),
  z.object({
    type: z.literal("done"),
    sessionId: z.string(),
    finishReason: z.string(),
    toolCallLimitReached: z.boolean(),
  }),
]);

export function rupeesToPaiseBoundary(value: number | undefined): number | undefined {
  return value === undefined ? undefined : rupeesToPaise(value);
}
