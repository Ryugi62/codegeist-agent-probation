// CLI: node scripts/analysis/bot-reverts.ts data/flink-jira-bot-changes-2026-12-06.jsonl flink-jira-bot > data/flink-jira-bot-reverts-2026-12-06.tsv
import { readFileSync } from "node:fs";
import { measureReverts, botWrites, replay, blockKind, coldStart, type Issue } from "./botReverts.ts";
import { DEFAULT_POLICY } from "../../src/domain/probation.ts";

const [file, bot] = process.argv.slice(2);
const issues: Issue[] = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const rows = measureReverts(issues, bot);
const all = rows.reduce((a, r) => ({ w: a.w + r.writes, r: a.r + r.reverted }), { w: 0, r: 0 });
console.log("kind\twrites\treverted_by_human\trate_pct\tmedian_days_to_revert\tbulk_rollback\tbulk_days\tindividual_rate_pct");
for (const r of rows) console.log(`${r.kind}\t${r.writes}\t${r.reverted}\t${(r.rate * 100).toFixed(1)}\t${r.medianDays?.toFixed(1) ?? "-"}\t${r.bulkReverted}\t${r.bulkDays.join(",") || "-"}\t${(((r.reverted - r.bulkReverted) / r.writes) * 100).toFixed(1)}`);
console.log(`TOTAL\t${all.w}\t${all.r}\t${((all.r / all.w) * 100).toFixed(1)}\t-\t-\t-\t-`);
console.log(`# source: issues.apache.org/jira, JQL changes BY "${bot}" (priority/status/assignee/resolution), ${issues.length} issues, fetched 2026-12-06. Humans and assignees pseudonymised (h1..); an unassign counts as undone only when given back to the same person. bulk_rollback = one human undoing >=50 writes of the kind on one day.`);

const writes = botWrites(issues, bot);
const reverted = writes.filter((w) => w.reverted).length;
const perKind: [string, Record<string, { writes: number; applied: number; escaped: number }>][] = [];
const scenarios: [string, (k: string) => string, ((k: string) => typeof DEFAULT_POLICY)?][] = [
  ["one_lane_for_the_bot", () => "all"],
  ["product_kinds(field_edit|transition)", (k) => (k === "close" ? "transition" : "field_edit")],
  ["per_field(priority|status|assignee)", (k) => k],
  ["product_kinds+field_edit_spot_check_1in5", (k) => (k === "close" ? "transition" : "field_edit"),
    (k) => (k === "close" ? DEFAULT_POLICY : { ...DEFAULT_POLICY, spotCheckEvery: 5 })],
];
console.log("\nscenario\twrites\tdrafted\tapplied\treverted_total\tcaught_as_draft\tescaped\trevocations\tcaught_pct");
console.log(`no_gate\t${writes.length}\t0\t${writes.length}\t${reverted}\t0\t${reverted}\t0\t0.0`);
console.log(`review_every_write\t${writes.length}\t${writes.length}\t0\t${reverted}\t${reverted}\t0\t0\t100.0`);
const base = blockKind(writes, "close");
console.log(`block_close_kind(workflow_condition)\t${writes.length}\t0\t${base.applied}\t${reverted}\t${base.caught}\t${base.escaped}\t0\t${((base.caught / reverted) * 100).toFixed(1)}`);
for (const [name, laneOf, policyOf] of scenarios) {
  const r = replay(writes, laneOf as any, policyOf as any);
  console.log(`${name}\t${writes.length}\t${r.drafted}\t${r.applied}\t${reverted}\t${r.caught}\t${r.escaped}\t${r.revocations}\t${((r.caught / reverted) * 100).toFixed(1)}`);
  perKind.push([name, r.byKind]);
}
console.log("\nscenario\tkind\twrites\tapplied_autonomously\tescaped");
for (const [name, bk] of perKind) for (const [k, v] of Object.entries(bk)) console.log(`${name}\t${k}\t${v.writes}\t${v.applied}\t${v.escaped}`);
console.log("# block_close_kind = a workflow condition forbidding the bot's close transition (405 never written, 0 reviews) — chosen with hindsight: it needs to know in advance which kind goes bad.");
console.log("# replay rule: src/domain/probation.ts (Wilson lower bound >= 0.85, >= 20 verdicts). Assumes a reviewer rejects exactly the drafts later reverted in reality.");

console.log("\ncold_start_days\tscenario\twrites\treviews\twritten_autonomously\treviews_per_day");
for (const days of [7, 30, 90]) {
  const n = writes.filter((w) => Date.parse(w.created) < Date.parse(writes[0].created) + days * 86_400_000).length;
  console.log(`${days}\treview_every_write\t${n}\t${n}\t0\t${(n / days).toFixed(1)}`);
  for (const [name, laneOf] of [["one_lane_for_the_bot", () => "all"], ["product_kinds(field_edit|transition)", (k: string) => (k === "close" ? "transition" : "field_edit")]] as const) {
    const c = coldStart(writes, laneOf as any, days);
    console.log(`${days}\t${name}\t${c.writes}\t${c.reviews}\t${c.autonomous}\t${c.reviewsPerDay.toFixed(1)}`);
  }
}
console.log("# cold start = first N days from the bot's first write, replayed from an empty ledger (a fresh install).");
