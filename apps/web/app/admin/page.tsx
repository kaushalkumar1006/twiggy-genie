import baseline from "../../../../docs/evaluations/phase-7b/live.json";
import improved from "../../../../docs/evaluations/phase-7c/improved.json";
import holdout from "../../../../docs/evaluations/phase-7c/holdout.json";
import probes from "../../../../docs/evaluations/phase-7c/injection.json";
import Overview from "./overview";

export default function AdminPage() {
  const history = [baseline, improved, holdout].map(({ summary }, i) => ({
    name: ["Baseline", "Improved", "Holdout"][i]!,
    passed: summary.passed, count: summary.count, calls: summary.averageToolCalls,
    ms: summary.averageLatencyMs, violations: Object.values(summary.violations).reduce((a,b) => a + b, 0),
  }));
  return <Overview history={history} probes={probes.rows.filter(p => p.pass).length} total={probes.rows.length} />;
}