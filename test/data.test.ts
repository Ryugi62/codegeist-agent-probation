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
