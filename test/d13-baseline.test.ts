// D13 (red team ②): compare the product against the simplest alternative, and cut review cost on low-risk kinds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  decide, recordVerdict, emptyLedger, RECOMMENDED_POLICIES, DEFAULT_POLICY,
  type Ledger, type WriteRequest, type Policies,
} from "../src/domain/probation.ts";
import { blockKind, replay, type BotWrite } from "../scripts/analysis/botReverts.ts";

const req = (over: Partial<WriteRequest> = {}): WriteRequest => ({
  agentId: "bot-a", kind: "comment", area: "PAY", issueKey: "PAY-1", target: {}, ...over,
});
const spot: Policies = { default: DEFAULT_POLICY, byKind: { comment: { ...DEFAULT_POLICY, spotCheckEvery: 5 } } };

test("spot check 1 in 5: a probation lane drafts the 1st, 6th, 11th write and applies the rest", () => {
  let l: Ledger = emptyLedger();
  const actions: string[] = [];
  for (let i = 0; i < 11; i++) {
    const d = decide(l, req(), [], spot);
    actions.push(d.action === "draft" ? "D" : d.reason);
    l = d.action === "draft" ? recordVerdict(d.ledger, req(), "approved", spot) : d.ledger;
  }
  assert.deepEqual(actions, ["D", "spot-check", "spot-check", "spot-check", "spot-check", "D",
    "spot-check", "spot-check", "spot-check", "spot-check", "D"]);
});

test("spot check: the lane is released only after 22 reviewed approvals (write #106 at 1 in 5)", () => {
  let l: Ledger = emptyLedger();
  let n = 0;
  while (decide(l, req(), [], spot).reason !== "autonomous") {
    const d = decide(l, req(), [], spot);
    l = d.action === "draft" ? recordVerdict(d.ledger, req(), "approved", spot) : d.ledger;
    if (++n > 1000) assert.fail("never released");
  }
  assert.equal(n, 106); // 22nd reviewed write is write #106 (1 + 21*5)
});

test("spot check never applies a write that conflicts with a standing decision", () => {
  const dec = { id: "WF-1", area: "PAY", kinds: ["comment" as const], when: { status: "Won't Fix" }, rule: "x" };
  let l: Ledger = emptyLedger();
  l = decide(l, req(), [], spot).ledger; // 1st write drafted
  const d = decide(l, req({ target: { status: "Won't Fix" } }), [dec], spot);
  assert.equal(d.action, "draft");
  assert.equal(d.reason, "conflict:WF-1");
});

test("without spotCheckEvery every probation write is a draft (default unchanged)", () => {
  let l: Ledger = emptyLedger();
  for (let i = 0; i < 5; i++) {
    const d = decide(l, req(), []);
    assert.equal(d.action, "draft");
    l = d.ledger;
  }
});

test("recommended policies: comments are spot-checked 1 in 5, transitions and field edits are fully reviewed", () => {
  assert.equal(RECOMMENDED_POLICIES.byKind?.comment?.spotCheckEvery, 5);
  assert.equal(RECOMMENDED_POLICIES.byKind?.transition?.spotCheckEvery ?? 1, 1);
  assert.equal(RECOMMENDED_POLICIES.byKind?.field_edit?.spotCheckEvery ?? 1, 1);
});

test("the installed app is wired with the recommended policies", () => {
  const src = readFileSync(new URL("../src/infrastructure/forgeApp.ts", import.meta.url), "utf8");
  assert.match(src, /RECOMMENDED_POLICIES/);
});

test("baseline: blocking one kind outright stops its reverted writes with zero reviews", () => {
  const w = (kind: BotWrite["kind"], reverted: boolean): BotWrite => ({ kind, reverted, created: "2022-01-01T00:00:00Z" });
  const r = blockKind([w("close", true), w("close", false), w("priority-down", true), w("unassign", false)], "close");
  assert.deepEqual([r.drafted, r.blocked, r.applied, r.caught, r.escaped], [0, 2, 2, 1, 1]);
});

test("replay accepts per-kind policies (spot-checked lanes review fewer writes)", () => {
  const ws: BotWrite[] = Array.from({ length: 50 }, (_, i) => ({ kind: "priority-down", reverted: false, created: `2022-01-01T00:00:${String(i).padStart(2, "0")}Z` }));
  const full = replay(ws, (k) => k);
  const sampled = replay(ws, (k) => k, () => ({ ...DEFAULT_POLICY, spotCheckEvery: 4 }));
  assert.equal(full.drafted, 22);
  assert.equal(sampled.drafted, 13);
  assert.equal(sampled.applied, 37);
});

test("published table: per-kind lanes stop 245 more undone writes than the one-kind block, at ~15 reviews each", () => {
  const lines = readFileSync(new URL("../data/flink-jira-bot-reverts-2026-12-06.tsv", import.meta.url), "utf8").trim().split("\n");
  const cell = (first: string, col: number) => lines.find((l) => l.startsWith(first + "\t"))!.split("\t")[col];
  const base = "block_close_kind(workflow_condition)";
  assert.deepEqual([cell(base, 2), cell(base, 5), cell(base, 6), cell(base, 8)], ["0", "404", "309", "56.7"]);
  const pk = "product_kinds(field_edit|transition)";
  const extraCaught = Number(cell(pk, 5)) - Number(cell(base, 5));
  const extraReviews = Number(cell(pk, 2)) - 405; // the closes were drafted in both worlds (blocked vs reviewed)
  assert.equal(extraCaught, 245);
  assert.equal(Math.round(extraReviews / extraCaught), 15);
});

test("published table: spot-checking field edits too cuts reviews 61% but stops only 67 more than the block — worse per review", () => {
  const lines = readFileSync(new URL("../data/flink-jira-bot-reverts-2026-12-06.tsv", import.meta.url), "utf8").trim().split("\n");
  const cell = (first: string, col: number) => lines.find((l) => l.startsWith(first + "\t"))!.split("\t")[col];
  const s = "product_kinds+field_edit_spot_check_1in5";
  assert.deepEqual([cell(s, 2), cell(s, 5), cell(s, 6)], ["1580", "471", "242"]);
  const extraPerCatch = (1580 - 405) / (471 - 404);
  assert.ok(extraPerCatch > 15, `spot check ${extraPerCatch.toFixed(1)} reviews per extra catch`);
});

test("Won't Fix reopen line (D17): 27% of reopened Won't Fix issues ended fixed, 55% went back to Won't Fix", () => {
  const lines = readFileSync(new URL("../data/apache-wontfix-counts-2026-11-25.tsv", import.meta.url), "utf8").split("\n");
  const n = (q: string) => Number(lines.find((l) => l.endsWith(q))!.split("\t")[0].trim());
  const reopened = n(`resolution was "Won't Fix" AND status was Reopened`);
  const fixed = n(`resolution was "Won't Fix" AND status was Reopened AND resolution in (Fixed, Done, Implemented, Resolved)`);
  const back = n(`resolution was "Won't Fix" AND status was Reopened AND resolution = "Won't Fix"`);
  assert.deepEqual([reopened, fixed, back], [4748, 1293, 2625]);
  assert.deepEqual([Math.round((fixed / reopened) * 100), Math.round((back / reopened) * 100)], [27, 55]);
});
