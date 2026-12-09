// Published evidence tables must add up to the numbers the README claims.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const rows = (p: string) =>
  readFileSync(new URL(`../data/${p}`, import.meta.url), "utf8").trim().split("\n");

test("agent write-gate log: rows sum to TOTAL 2,373 and top-5 kinds hold 61%", () => {
  const lines = rows("agent-write-gate-blocks-2026-11-26.tsv").slice(1);
  const body = lines.filter((l) => !l.startsWith("TOTAL")).map((l) => Number(l.split("\t")[1]));
  const total = Number(lines.find((l) => l.startsWith("TOTAL"))!.split("\t")[1]);
  assert.equal(body.length, 36);
  assert.equal(body.reduce((a, b) => a + b, 0), total);
  assert.equal(total, 2373);
  const top5 = [...body].sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0);
  assert.equal(Math.round((top5 / total) * 100), 61);
});

test("public Jira Won't Fix history: 49,805 issues ever Won't Fix, overturn rate rises with duplicate pressure", () => {
  const lines = rows("apache-wontfix-counts-2026-11-25.tsv");
  const n = (q: string) => Number(lines.find((l) => l.endsWith(q))!.split("\t")[0].trim());
  assert.equal(n(`resolution was "Won't Fix"`), 49805);
  assert.equal(n(`resolution was "Won't Fix" AND status was Reopened`), 4748);
  const rate = (b: string) => Number(lines.find((l) => l.startsWith(b + "\t"))!.split("\t")[3]);
  assert.ok(rate("1") < rate("2") && rate("2") < rate("3+"));
});

test("Flink Jira bot: humans undid 713 of 6,279 automated writes; per-kind lanes hold 649 of them as drafts", () => {
  const lines = rows("flink-jira-bot-reverts-2026-12-06.tsv");
  const cell = (first: string, col: number) => lines.find((l) => l.startsWith(first + "\t"))!.split("\t")[col];
  assert.deepEqual([cell("TOTAL", 1), cell("TOTAL", 2)], ["6279", "713"]);
  assert.deepEqual([cell("priority-down", 3), cell("unassign", 3), cell("close", 5)], ["4.7", "7.9", "394"]);
  const pk = "product_kinds(field_edit|transition)";
  assert.deepEqual([cell(pk, 2), cell(pk, 3), cell(pk, 5), cell(pk, 6)], ["4090", "2189", "649", "64"]);
  assert.deepEqual([cell("one_lane_for_the_bot", 3), cell("one_lane_for_the_bot", 5)], ["689", "688"]);
  assert.equal(lines.find((l) => l.startsWith(`${pk}\tclose\t`))!.split("\t")[3], "0");
  const raw = readFileSync(new URL("../data/flink-jira-bot-changes-2026-12-06.jsonl", import.meta.url), "utf8");
  assert.equal(raw.trim().split("\n").length, 3680);
  for (const line of raw.trim().split("\n")) for (const e of JSON.parse(line).events) {
    const people = e.field === "assignee" ? [e.author, e.from, e.to] : [e.author];
    for (const p of people) assert.ok(p === null || /^(flink-jira-bot|h\d+)$/.test(p), `not pseudonymised: ${p}`);
  }
  // sensitivity: without the one-day bulk rollback, per-kind lanes still stop ~80% of undone writes
  assert.equal(Math.round(((649 - 394) / (713 - 394)) * 1000) / 10, 79.9);
});

test("Flink Jira bot cold start (D22): first 30/90 days of a fresh install — reviews per scenario match the README", () => {
  const lines = rows("flink-jira-bot-reverts-2026-12-06.tsv");
  const cs = (days: number, scenario: string) => lines.find((l) => l.startsWith(`${days}\t${scenario}\t`))!.split("\t").slice(2);
  const pk = "product_kinds(field_edit|transition)";
  assert.deepEqual(cs(30, "review_every_write"), ["2178", "2178", "0", "72.6"]);
  assert.deepEqual(cs(30, pk), ["2178", "1270", "908", "42.3"]);
  assert.deepEqual(cs(90, "review_every_write"), ["3710", "3710", "0", "41.2"]);
  assert.deepEqual(cs(90, pk), ["3710", "2534", "1176", "28.2"]);
  assert.deepEqual(cs(30, "one_lane_for_the_bot").slice(1, 3), ["2178", "0"]);
  // review-every-write comparison row (main table): 6,279 reviews vs per-kind 4,090 → 2,189 fewer (−35%)
  const main = (s: string, col: number) => Number(lines.find((l) => l.startsWith(s + "\t"))!.split("\t")[col]);
  assert.deepEqual([main("review_every_write", 2), main("review_every_write", 5)], [6279, 713]);
  const saved = main("review_every_write", 2) - main(pk, 2);
  assert.deepEqual([saved, Math.round((saved / main("review_every_write", 2)) * 100)], [2189, 35]);
});
