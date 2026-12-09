import { decide, recordVerdict, emptyLedger, DEFAULT_POLICY, type Ledger, type WriteRequest, type ReleasePolicy } from "../../src/domain/probation.ts";

// Pure analysis: of an automation account's Jira writes, how many did a human undo later? (per write kind)
export type ChangeEvent = { author: string; created: string; field: string; from: string | null; to: string | null };
export type Issue = { key: string; events: ChangeEvent[] };
export type WriteKind = "priority-down" | "close" | "unassign";
export type KindResult = {
  kind: WriteKind; writes: number; reverted: number; rate: number; medianDays: number | null;
  /** reverts that were part of one human undoing ≥ bulkMin writes of this kind on one day (a rule rollback) */
  bulkReverted: number; bulkDays: string[];
};

const PRIORITY_RANK: Record<string, number> = { Blocker: 5, Critical: 4, Major: 3, Minor: 2, Trivial: 1, "Not a Priority": 0 };
const rank = (p: string | null) => (p === null ? -1 : PRIORITY_RANK[p] ?? -1);
const CLOSED = new Set(["Closed", "Resolved"]);

function kindOf(e: ChangeEvent): WriteKind | null {
  if (e.field === "priority" && rank(e.to) < rank(e.from)) return "priority-down";
  if (e.field === "status" && e.from !== null && !CLOSED.has(e.from) && e.to !== null && CLOSED.has(e.to)) return "close";
  if (e.field === "assignee" && e.from !== null && e.to === null) return "unassign";
  return null;
}

function undoes(kind: WriteKind, write: ChangeEvent, later: ChangeEvent): boolean {
  if (later.field !== write.field) return false;
  if (kind === "priority-down") return rank(later.to) > rank(write.to);
  if (kind === "close") return later.from !== null && CLOSED.has(later.from) && (later.to === null || !CLOSED.has(later.to));
  return later.to !== null && later.to === write.from; // unassign → given back to the same person
}

const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function measureReverts(issues: Issue[], bot: string, opts: { bulkMin?: number } = {}): KindResult[] {
  const bulkMin = opts.bulkMin ?? 50;
  const acc = new Map<WriteKind, { writes: number; lags: number[]; undoers: string[] }>();
  for (const k of ["priority-down", "close", "unassign"] as WriteKind[]) acc.set(k, { writes: 0, lags: [], undoers: [] });
  for (const issue of issues) {
    const ev = [...issue.events].sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
    ev.forEach((e, i) => {
      if (e.author !== bot) return;
      const kind = kindOf(e);
      if (!kind) return;
      const a = acc.get(kind)!;
      a.writes++;
      // the next change to the same field decides: human undo → reverted; anything else (bot or human keeping it) → not
      const next = ev.slice(i + 1).find((l) => l.field === e.field);
      if (next && next.author !== bot && undoes(kind, e, next)) {
        a.lags.push(days(e.created, next.created));
        a.undoers.push(`${next.author}|${next.created.slice(0, 10)}`);
      }
    });
  }
  return [...acc].map(([kind, { writes, lags, undoers }]) => {
    const perDay = new Map<string, number>();
    for (const u of undoers) perDay.set(u, (perDay.get(u) ?? 0) + 1);
    const bulk = [...perDay].filter(([, n]) => n >= bulkMin);
    return {
      kind, writes, reverted: lags.length, rate: writes ? lags.length / writes : 0, medianDays: median(lags),
      bulkReverted: bulk.reduce((a, [, n]) => a + n, 0), bulkDays: bulk.map(([k]) => k.split("|")[1]).sort(),
    };
  });
}

// ---- Replay through the product's release rule ----

export type BotWrite = { kind: WriteKind; created: string; reverted: boolean };
export type ReplayResult = {
  drafted: number; applied: number;
  /** reverted writes held as a draft — a human would have stopped them before they landed */
  caught: number;
  /** reverted writes that landed because their lane was autonomous */
  escaped: number;
  revocations: number;
  byKind: Record<WriteKind, { writes: number; applied: number; escaped: number }>;
};

export function botWrites(issues: Issue[], bot: string): BotWrite[] {
  const out: BotWrite[] = [];
  for (const issue of issues) {
    const ev = [...issue.events].sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
    ev.forEach((e, i) => {
      if (e.author !== bot) return;
      const kind = kindOf(e);
      if (!kind) return;
      const next = ev.slice(i + 1).find((l) => l.field === e.field);
      out.push({ kind, created: e.created, reverted: !!next && next.author !== bot && undoes(kind, e, next) });
    });
  }
  return out.sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
}

/**
 * Simplification (stated in the README): a human reviewing a draft rejects exactly the writes that were
 * later reverted in reality; a reverted autonomous write is detected at write time and revokes the lane.
 */
export function replay(
  writes: BotWrite[], laneOf: (k: WriteKind) => string, policyOf: (k: WriteKind) => ReleasePolicy = () => DEFAULT_POLICY,
): ReplayResult {
  let ledger: Ledger = emptyLedger();
  const z = () => ({ writes: 0, applied: 0, escaped: 0 });
  const r: ReplayResult = {
    drafted: 0, applied: 0, caught: 0, escaped: 0, revocations: 0,
    byKind: { "priority-down": z(), close: z(), unassign: z() },
  };
  for (const w of writes) {
    // the lane is decided only by laneOf (domain kind held fixed) so scenarios can merge or split lanes freely
    const req: WriteRequest = { agentId: "bot", kind: "field_edit", area: laneOf(w.kind), issueKey: "-", target: {} };
    const k = r.byKind[w.kind];
    k.writes++;
    const policies = { default: policyOf(w.kind) };
    const d = decide(ledger, req, [], policies);
    if (d.action === "draft") {
      r.drafted++;
      if (w.reverted) r.caught++;
      ledger = recordVerdict(d.ledger, req, w.reverted ? "rejected" : "approved", policies);
    } else if (d.reason === "spot-check") {
      // applied unreviewed while still on probation: a later undo lands as a rejection on the probation record
      r.applied++;
      k.applied++;
      ledger = d.ledger;
      if (w.reverted) {
        r.escaped++;
        k.escaped++;
        ledger = recordVerdict(ledger, req, "rejected", policies);
      }
    } else {
      r.applied++;
      k.applied++;
      if (w.reverted) {
        r.escaped++;
        k.escaped++;
        r.revocations++;
        ledger = recordVerdict(d.ledger, req, "rejected", policies);
      }
    }
  }
  return r;
}

/** Baseline (red team ②): a workflow condition that forbids one write kind for the bot outright — no reviews, never written. */
export function blockKind(writes: BotWrite[], blocked: WriteKind) {
  const b = writes.filter((w) => w.kind === blocked);
  const rest = writes.filter((w) => w.kind !== blocked);
  return {
    drafted: 0, blocked: b.length, applied: rest.length,
    caught: b.filter((w) => w.reverted).length, escaped: rest.filter((w) => w.reverted).length,
  };
}

/** Cold start (D22): the first `days` after the first write, replayed from an empty ledger — the review load a new install sees. */
export function coldStart(
  writes: BotWrite[], laneOf: (k: WriteKind) => string, days: number,
  policyOf: (k: WriteKind) => ReleasePolicy = () => DEFAULT_POLICY,
) {
  if (writes.length === 0) return { writes: 0, reviews: 0, autonomous: 0, reviewsPerDay: 0 };
  const end = Date.parse(writes[0].created) + days * 86_400_000;
  const window = writes.filter((w) => Date.parse(w.created) < end);
  const r = replay(window, laneOf, policyOf);
  return { writes: window.length, reviews: r.drafted, autonomous: r.applied, reviewsPerDay: r.drafted / days };
}
