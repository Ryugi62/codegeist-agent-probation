// D13 independent re-judgement (J-D13, 2026-12-06): spot checks must not outlive a rejection, must not be predictable,
// and a person must be able to undo a spot-checked write in the installed app.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decide, recordVerdict, revoke, emptyLedger, DEFAULT_POLICY, RECOMMENDED_POLICIES, type Ledger, type WriteRequest, type Policies } from "../src/domain/probation.ts";
import { ProbationService, type Ports, type Draft } from "../src/application/probationService.ts";
import { makeHandlers } from "../src/adapters/forgeHandlers.ts";

const req = (over: Partial<WriteRequest> = {}): WriteRequest => ({ agentId: "bot-a", kind: "comment", area: "PAY", issueKey: "PAY-1", target: {}, ...over });
const spot: Policies = { default: DEFAULT_POLICY, byKind: { comment: { ...DEFAULT_POLICY, spotCheckEvery: 5 } } };

test("after one rejection a spot-checked lane reviews every write again", () => {
  let l: Ledger = decide(emptyLedger(), req(), [], spot).ledger;
  l = recordVerdict(l, req(), "rejected", spot);
  for (let i = 0; i < 6; i++) {
    const d = decide(l, req(), [], spot, 0.99);
    assert.equal(d.action, "draft");
    l = d.ledger;
  }
});

test("after a revocation a spot-checked lane reviews every write again", () => {
  let l: Ledger = revoke(emptyLedger(), req());
  for (let i = 0; i < 6; i++) {
    const d = decide(l, req(), [], spot, 0.99);
    assert.equal(d.action, "draft");
    l = d.ledger;
  }
});

test("with a random roll the sample is not a fixed cadence: draft iff roll < 1/N (first write always drafted)", () => {
  let l: Ledger = emptyLedger();
  assert.equal(decide(l, req(), [], spot, 0.99).action, "draft"); // first write
  l = decide(l, req(), [], spot, 0.99).ledger;
  assert.equal(decide(l, req(), [], spot, 0.1).action, "draft");
  assert.equal(decide(l, req(), [], spot, 0.5).reason, "spot-check");
});

function ports(random?: () => number) {
  let ledger: Ledger = {};
  const drafts = new Map<string, Draft>();
  let n = 0;
  const p: Ports = {
    ledger: { load: async () => ledger, saveLanes: async (x) => { ledger = { ...ledger, ...x }; } },
    decisions: { forArea: async () => [] },
    drafts: { put: async (d) => { drafts.set(d.id, d); }, get: async (id) => drafts.get(id), remove: async (id) => { drafts.delete(id); }, list: async () => [...drafts.values()] },
    jira: { snapshot: async () => ({}), apply: async () => {} },
    audit: { append: async () => {} },
    agents: { isAgent: async () => true },
    clock: { now: () => "t", newId: () => `d${++n}`, ...(random ? { random } : {}) },
  };
  return { p, getLedger: () => ledger };
}
const ask = { agentId: "bot-a", kind: "comment" as const, area: "PAY", issueKey: "PAY-1", payload: { body: "hi" } };

test("the service draws the sample from the clock's random source", async () => {
  const lo = ports(() => 0.0); const s1 = new ProbationService(lo.p, RECOMMENDED_POLICIES);
  const hi = ports(() => 0.99); const s2 = new ProbationService(hi.p, RECOMMENDED_POLICIES);
  const a: string[] = [], b: string[] = [];
  for (let i = 0; i < 4; i++) { a.push((await s1.requestWrite(ask)).status); b.push((await s2.requestWrite(ask)).status); }
  assert.deepEqual(a, ["drafted", "drafted", "drafted", "drafted"]);
  assert.deepEqual(b, ["drafted", "applied", "applied", "applied"]);
});

test("rejectApplied resolver: a permitted person (not the lane's own account) undoes an applied write → lane reviews everything", async () => {
  const w = ports(() => 0.99);
  const svc = new ProbationService(w.p, RECOMMENDED_POLICIES);
  const h = makeHandlers(svc, { canJudge: async (who, area) => who === "u-1" && area === "PAY", isAdmin: async () => false }, { list: async () => [], add: async () => {} });
  await svc.requestWrite(ask); await svc.requestWrite(ask); // draft, then spot-check apply
  await assert.rejects(() => h.resolvers.rejectApplied({ lane: "bot-a/comment/PAY" }, { accountId: "u-2" }), /not allowed/);
  await assert.rejects(() => h.resolvers.rejectApplied({ lane: "bot-a/comment/PAY" }, { accountId: "bot-a" }), /not allowed|own/);
  await assert.rejects(() => h.resolvers.rejectApplied({ lane: "bot-a/delete/PAY" }, { accountId: "u-1" }), /lane/);
  await h.resolvers.rejectApplied({ lane: "bot-a/comment/PAY", issueKey: "PAY-1" }, { accountId: "u-1" });
  assert.equal(w.getLedger()["bot-a/comment/PAY"].rejected, 1);
  assert.equal((await svc.requestWrite(ask)).status, "drafted");
});

test("the installed app wires recommended policies, a random source and the rejectApplied resolver", () => {
  const src = readFileSync(new URL("../src/infrastructure/forgeApp.ts", import.meta.url), "utf8");
  assert.match(src, /new ProbationService\([\s\S]*?\},\s*RECOMMENDED_POLICIES\)/);
  assert.match(src, /random:\s*\(\)\s*=>/);
  assert.match(src, /resolver\.define\('rejectApplied'/);
});

test("rejectApplied needs an issue in the lane's project and a lane that exists (J-D13 re-judgement)", async () => {
  const w = ports(() => 0.99);
  const svc = new ProbationService(w.p, RECOMMENDED_POLICIES);
  const h = makeHandlers(svc, { canJudge: async () => true, isAdmin: async () => false }, { list: async () => [], add: async () => {} });
  await svc.requestWrite(ask);
  await assert.rejects(() => h.resolvers.rejectApplied({ lane: "bot-a/comment/PAY" }, { accountId: "u-1" }), /issueKey/);
  await assert.rejects(() => h.resolvers.rejectApplied({ lane: "bot-a/comment/PAY", issueKey: "WEB-1" }, { accountId: "u-1" }), /issueKey/);
  await assert.rejects(() => h.resolvers.rejectApplied({ lane: "bot-z/comment/PAY", issueKey: "PAY-1" }, { accountId: "u-1" }), /unknown lane/);
});
