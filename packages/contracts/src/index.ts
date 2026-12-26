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
  city: z.string().trim().min(1).max(100).optional().default(""),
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

export function rupeesToPaiseBoundary(value: number | undefined): number | undefined {
  return value === undefined ? undefined : rupeesToPaise(value);
}
