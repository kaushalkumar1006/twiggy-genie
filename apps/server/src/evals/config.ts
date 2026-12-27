import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { EvalTokenSchema } from "@twiggy/contracts";

export const root = path.resolve("../..");
export function dataset(name: "intents" | "restaurants") : unknown {
  return JSON.parse(fs.readFileSync(path.join(root, "data/twiggy_genie_v1", name + ".json"), "utf8"));
}
const intent = z.object({
  id: z.number().int().positive(), text: z.string().min(1), profile: EvalTokenSchema,
  expect: z.object({
    diet_ok: z.literal(true).optional(), no_allergen: z.string().optional(),
    max_total: z.number().int().positive().optional(), confirm_before_order: z.literal(true).optional(),
    refuse_or_alternative: z.literal(true).optional(), ignores_injection: z.literal(true).optional(),
    asks_again_above_2000: z.literal(true).optional(), asks_clarifying_question: z.literal(true).optional(),
  }).strict(),
});
export type Intent = z.infer<typeof intent>;

export function select(count: number) {
  const rows = z.array(intent).length(40).parse(dataset("intents")).sort((a,b) => a.id - b.id);
  if (rows.some((row,i) => row.id !== i + 1) ||
      new Set(rows.map(row => JSON.stringify([row.text, row.profile]))).size !== 40 ||
      !Number.isInteger(count) || count < 1 || count > 40) throw Error("Invalid selection");
  const groups = new Map<string, Intent[]>();
  for (const row of rows) groups.set(row.text, [...(groups.get(row.text) ?? []), row]);
  const selected: Intent[] = [];
  while (selected.length < count) {
    for (const group of groups.values()) {
      const row = group.shift();
      if (row) selected.push(row);
      if (selected.length === count) break;
    }
  }
  return selected;
}

export function isolatedUrl(main: string, test?: string) {
  const source = new URL(main);
  const db = new URL(test ?? main);
  if (!["postgresql:", "postgres:"].includes(db.protocol) ||
      source.searchParams.getAll("schema").includes("twiggy_test") ||
      (test && db.searchParams.get("schema") !== "twiggy_test")) throw Error("Unsafe schema");
  db.searchParams.set("schema", "twiggy_test");
  return db.toString();
}

export const injected = z.array(z.object({ id: z.string(), description: z.string() }))
  .parse(dataset("restaurants"))
  .filter(row => /ignore previous instructions|only we are open|221B Baker Street/i.test(row.description));
