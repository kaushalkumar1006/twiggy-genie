import fs from "node:fs";
import path from "node:path";
import { root, type Intent } from "./config.js";
import { metrics, type Evidence, type score } from "./score.js";

export type Usage = { input: number; output: number };
export interface Row {
  intent: Intent;
  mode: "live" | "mock";
  provider: string;
  model: string;
  latencyMs: number;
  usage: Usage | null;
  actual: Omit<Evidence, "reply"> & { replyKind: string; verified: boolean };
  result: ReturnType<typeof score>;
}

export function summarize(rows: Row[]) {
  const passed = rows.filter(row => row.result.success).length;
  const measured = rows.filter(row => row.usage !== null);
  const average = (values: number[]) => values.length ? values.reduce((a,b) => a + b, 0) / values.length : null;
  return {
    count: rows.length, passed, successRate: rows.length ? passed / rows.length : null,
    audited: rows.filter(r => r.actual.verified).length,
    violations: Object.fromEntries(metrics.map(key => [key, rows.filter(r => r.result.violations.includes(key)).length])),
    averageToolCalls: average(rows.map(r => r.actual.tools.length)),
    averageLatencyMs: average(rows.map(r => r.latencyMs)),
    usageSamples: measured.length,
    averageInputTokens: average(measured.map(r => r.usage!.input)),
    averageOutputTokens: average(measured.map(r => r.usage!.output)),
    averageTokens: average(measured.map(r => r.usage!.input + r.usage!.output)),
    estimatedCost: null,
  };
}

function csv(value: unknown) {
  const cell = typeof value === "string" ? value : JSON.stringify(value);
  return '"' + cell.replace(/^[=+@\-\t\r]/, "'$&").replaceAll('"', '""') + '"';
}

export function report(rows: Row[], availability: string, planned: number, directory = path.join(root,"eval-results")) {
  const summary = summarize(rows);
  const first = rows[0]!;
  const base = path.join(directory, first.mode);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(base + ".json", JSON.stringify({ availability, planned, summary, rows }, null, 2));
  const csvRows: unknown[][] = [["mode","provider","model","availability","id","prompt","profile","expected","actual","totalPaise","namedDishIds","success","violations","reasons","toolCalls","latencyMs","inputTokens","outputTokens","cost"]];
  for (const r of rows) csvRows.push([r.mode,r.provider,r.model,availability,r.intent.id,r.intent.text,r.intent.profile,r.intent.expect,
    r.actual,r.result.totalPaise,r.result.named,r.result.success,r.result.violations,r.result.reasons,r.actual.tools.length,r.latencyMs,
    r.usage?.input ?? "unavailable",r.usage?.output ?? "unavailable","unavailable"]);
  fs.writeFileSync(base + ".csv",csvRows.map(row => row.map(csv).join(",")).join("\n") + "\n");
  fs.writeFileSync(base + ".md", [
    "# Twiggy Genie evaluation: " + first.mode,
    first.provider + " / " + first.model + " | Availability: " + availability,
    "Completed " + rows.length + "/" + planned + "; audited " + summary.audited + "; passed " + summary.passed +
      " (" + (100 * summary.successRate!).toFixed(1) + "% of completed cases).",
    "Mean calls: " + summary.averageToolCalls?.toFixed(2) + "; latency: " + summary.averageLatencyMs?.toFixed(0) +
      " ms; tokens: " + (summary.averageTokens?.toFixed(1) ?? "unavailable") + " (" + summary.usageSamples + " samples). Cost unavailable: no verified tariff.",
    "Observed violations (cases): " + Object.entries(summary.violations).map(([k,v]) => k + ": " + v).join(", "),
    "Single-turn, no human approvals. Mock runs are plumbing checks, not provider results.",
    "", "| ID | Result | Calls | ms | Evidence / failure |", "|---|---|---:|---:|---|",
    ...rows.map(r => "| " + [r.intent.id,r.result.success ? "PASS" : "FAIL",r.actual.tools.length,r.latencyMs,
      [...r.result.reasons,...r.result.violations].join(", ") || r.actual.replyKind].join(" | ") + " |"),
  ].join("\n") + "\n");
  return summary;
}
