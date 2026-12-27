import { run } from "../../apps/server/src/evals/runner.js";

void run().catch(() => {
  console.error("Evaluation stopped. Check isolated schema, seed, provider and output permissions.");
  process.exitCode = 1;
});
