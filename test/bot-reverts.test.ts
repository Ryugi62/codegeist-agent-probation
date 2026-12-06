// Measures how often humans undo an automation account's Jira writes, per write kind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { measureReverts, type Issue } from "../scripts/analysis/botReverts.ts";

const BOT = "bot";
const h = (author: string, created: string, field: string, from: string | null, to: string | null) => ({
  author, created, field, from, to,
});

test("priority lowered by bot and raised back by a human counts as reverted", () => {
  const issues: Issue[] = [
    { key: "A-1", events: [h(BOT, "2022-01-01", "priority", "Major", "Minor"), h("alice", "2022-01-11", "priority", "Minor", "Major")] },
    { key: "A-2", events: [h(BOT, "2022-01-01", "priority", "Major", "Minor")] },
    // human lowers further: not a revert
    { key: "A-3", events: [h(BOT, "2022-01-01", "priority", "Major", "Minor"), h("bob", "2022-02-01", "priority", "Minor", "Trivial")] },
  ];
  const r = measureReverts(issues, BOT).find((k) => k.kind === "priority-down")!;
  assert.equal(r.writes, 3);
  assert.equal(r.reverted, 1);
  assert.equal(r.medianDays, 10);
});

test("bot close reopened by human counts; bot's own later change does not", () => {
  const issues: Issue[] = [
    { key: "B-1", events: [h(BOT, "2022-01-01", "status", "Open", "Closed"), h("carol", "2022-01-03", "status", "Closed", "Reopened")] },
    { key: "B-2", events: [h(BOT, "2022-01-01", "status", "Open", "Closed"), h(BOT, "2022-01-05", "status", "Closed", "Reopened")] },
  ];
  const r = measureReverts(issues, BOT).find((k) => k.kind === "close")!;
  assert.equal(r.writes, 2);
  assert.equal(r.reverted, 1);
});

test("unassign is reverted only when a human gives it back to the same person", () => {
  const issues: Issue[] = [
    { key: "C-1", events: [h(BOT, "2022-01-01", "assignee", "dan", null), h("dan", "2022-01-02", "assignee", null, "dan")] },
    { key: "C-2", events: [h(BOT, "2022-01-01", "assignee", "eve", null)] },
    // someone else picks it up: that is what the bot intended, not an undo
    { key: "C-3", events: [h(BOT, "2022-01-01", "assignee", "fay", null), h("gus", "2022-01-02", "assignee", null, "gus")] },
  ];
  const r = measureReverts(issues, BOT).find((k) => k.kind === "unassign")!;
  assert.deepEqual([r.writes, r.reverted], [3, 1]);
});

test("a human change before the bot write is ignored", () => {
  const issues: Issue[] = [
    { key: "D-1", events: [h("x", "2021-12-01", "priority", "Minor", "Major"), h(BOT, "2022-01-01", "priority", "Major", "Minor")] },
  ];
  assert.equal(measureReverts(issues, BOT).find((k) => k.kind === "priority-down")!.reverted, 0);
});

test("same human undoing ≥ bulkMin writes of one kind on one day is counted as a bulk rollback", () => {
  const issues: Issue[] = [1, 2, 3].map((n) => ({
    key: `E-${n}`,
    events: [h(BOT, "2022-01-01", "status", "Open", "Closed"), h("owner", `2022-03-0${n === 3 ? 2 : 1}T10:00:00Z`, "status", "Closed", "Reopened")],
  }));
  const r = measureReverts(issues, BOT, { bulkMin: 2 }).find((k) => k.kind === "close")!;
  assert.deepEqual([r.reverted, r.bulkReverted, r.bulkDays], [3, 2, ["2022-03-01"]]);
});
