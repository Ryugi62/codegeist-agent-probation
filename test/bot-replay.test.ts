// Replays an automation account's real writes through the product's release rule (src/domain).
import { test } from "node:test";
import assert from "node:assert/strict";
import { replay, type BotWrite } from "../scripts/analysis/botReverts.ts";

const w = (kind: BotWrite["kind"], reverted: boolean, i: number): BotWrite => ({ kind, reverted, created: `2022-01-01T00:00:${String(i).padStart(2, "0")}Z` });

test("a clean lane is released after 22 straight approvals, later writes apply", () => {
  const writes = Array.from({ length: 30 }, (_, i) => w("priority-down", false, i));
  const r = replay(writes, (k) => k);
  assert.deepEqual([r.drafted, r.applied, r.caught, r.escaped], [22, 8, 0, 0]);
});

test("a revert on an autonomous lane escapes once, then the lane is back on probation", () => {
  const writes = [...Array.from({ length: 22 }, (_, i) => w("close", false, i)), w("close", true, 30), w("close", true, 31)];
  const r = replay(writes, (k) => k);
  assert.equal(r.escaped, 1);
  assert.equal(r.caught, 1);
  assert.equal(r.revocations, 1);
});

test("sharing one lane lets a clean kind's record release a bad kind", () => {
  const clean = Array.from({ length: 22 }, (_, i) => w("priority-down", false, i));
  const bad = Array.from({ length: 5 }, (_, i) => w("unassign", true, 40 + i));
  const shared = replay([...clean, ...bad], () => "all");
  const split = replay([...clean, ...bad], (k) => k);
  assert.ok(shared.escaped > split.escaped);
  assert.equal(split.escaped, 0);
});

test("one lane really is one lane: a bad kind keeps a clean kind in probation", () => {
  const bad = Array.from({ length: 5 }, (_, i) => w("close", true, i));
  const clean = Array.from({ length: 22 }, (_, i) => w("priority-down", false, 10 + i));
  const one = replay([...bad, ...clean, w("priority-down", false, 59)], () => "all");
  const split = replay([...bad, ...clean, w("priority-down", false, 59)], (k) => k);
  assert.equal(one.applied, 0);
  assert.equal(split.applied, 1);
});

test("replay reports applied and escaped per kind", () => {
  const writes = [...Array.from({ length: 22 }, (_, i) => w("priority-down", false, i)), w("priority-down", true, 30), w("unassign", true, 31)];
  const r = replay(writes, (k) => k);
  assert.deepEqual(r.byKind["priority-down"], { writes: 23, applied: 1, escaped: 1 });
  assert.deepEqual(r.byKind.unassign, { writes: 1, applied: 0, escaped: 0 });
});

// D22(mock-r1 J2-7): cold-start cost — how many reviews in the first N days after install, before any lane is released.
import { coldStart } from "../scripts/analysis/botReverts.ts";
test("coldStart replays only the first N days from the first write and counts reviews per day", () => {
  const day = (d: number, i: number): BotWrite => ({ kind: "priority-down", reverted: false, created: new Date(Date.UTC(2022, 0, 1 + d, 0, 0, i)).toISOString() });
  const writes = [...Array.from({ length: 25 }, (_, i) => day(0, i)), ...Array.from({ length: 10 }, (_, i) => day(40, i))];
  const c = coldStart(writes, (k) => k, 30);
  assert.deepEqual([c.writes, c.reviews, c.autonomous], [25, 22, 3]);
  assert.equal(c.reviewsPerDay, 22 / 30);
});
