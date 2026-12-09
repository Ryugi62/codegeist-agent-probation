# Agent Probation — AI agents earn write autonomy in Jira, one lane at a time

Codegeist 2026 entry (Atlassian Forge). Every write an AI agent makes in Jira starts as a **draft** a human approves
(exception: comments are spot-checked about 1 in 5 until the lane's first rejection — see below).
Approvals are counted per **lane** = *calling account × write kind × project*. When a lane's approval record is strong
enough (Wilson lower bound ≥ 0.85, at least 20 verdicts — 22 straight approvals), that lane — and only that lane —
writes directly. A rejection, or a write that conflicts with a standing decision (e.g. "don't reopen Won't Fix issues"),
sends the lane back to probation and resets its record.

**Not permissions decided up front — autonomy earned from the record.**

## Status (honest)
| Item | State |
|---|---|
| Domain + application + Forge adapters | done — `npm test` 112/112, `npm run e2e` 51 checks, `@forge/manifest` validation passes, `tsc` 0 errors |
| Forge modules | Rovo action + `rovo:mcp` tool · Jira workflow validator · issue comment trigger · Forge KVS storage · Custom UI approval page |
| Live install on an Atlassian site | **not yet** — `app.id` in `manifest.yml` is a placeholder until `forge register` |
| Demo video | not yet |

## Where it can and cannot stop a write
- **Stops before the write**: writes made through this app's Rovo action / MCP tool, and workflow transitions by agent accounts (workflow validator).
- **Cannot stop**: an agent writing with its own REST token. The app detects only **comments** made that way, after the fact (comment trigger), and puts that lane back on probation. Field edits and new issues made with an agent's own token are not detected yet.
- A person with edit rights in the project (never the lane's own account) can record that an already-applied write was
  undone (`rejectApplied` resolver — no button on the approval page yet) — that lane goes back to probation, or, on probation, back to reviewing every write.
- Standing decisions (e.g. `WF-1`: transitions while status is "Won't Fix") are registered by a Jira admin through the `registerDecision` / `removeDecision` resolvers. A write that matches one is held as a draft **even in an autonomous lane**, and that lane goes back to probation. With no decision registered, nothing conflicts.
- Approving a draft re-checks the issue first: if, while the draft waited, the issue came to match a standing decision, nothing is written — the draft stays with the conflict shown, and approving it again (after seeing the conflict) writes it. The ledger and the draft change only after Jira accepts the write; if Jira fails, the draft stays.
- The lane identity is the **calling account from the Forge invocation context**, never an input field — an agent cannot claim another lane's autonomy. Give each agent its own service account to track agents separately.

## Why these defaults (data in `data/`)
- Design motivation only (not evidence for the defaults): `data/agent-write-gate-blocks-2026-11-26.tsv` is one person's
  coding-agent setup, not a Jira team — over 86 days, 2,373 agent actions that permissions allowed were stopped by 36
  standing rules, and 5 rule kinds made up 61%. It is why the rule is per *kind*; it says nothing about Jira rates.
- `data/apache-wontfix-counts-2026-11-25.tsv` — public Apache Jira: **49,805** issues were Won't Fix at some point and
  **4,748** were also Reopened at some point (the query cannot tell the order). Reopening is usually *not* a reversal of the decision: only **1,293 (27%)** of those
  ended Fixed/Done/Implemented/Resolved, while **2,625 (55%)** went back to Won't Fix. A write against a standing decision
  is mostly the decision holding — that is why a conflict always waits for a human, even in an autonomous lane.
- `data/flink-jira-bot-reverts-2026-12-06.tsv` — **a real Jira team's automation account.** The Apache Flink project ran
  `flink-jira-bot` on issues.apache.org (2021-04 → 2023-10). Of its **6,279** writes, humans later undid **713 (11.4%)**,
  and the rate depends on the *kind* of write: lowering priority 4.7% · unassigning people 7.9% (counted only when the
  issue went back to the same person) · auto-closing issues: **394 of 405 were reopened by one person on one day
  (2021-07-29)** — the whole kind was rolled back.
- Replay of those writes through this app's release rule (`src/domain/probation.ts`, unchanged; same TSV, second and third table):

  | Lanes | Writes that waited for a human | Written autonomously | Undone writes stopped as drafts | Slipped through |
  |---|---|---|---|---|
  | none (the bot as it ran) | 0 | 6,279 | 0 of 713 | 713 |
  | *review every write (what approval apps do today)* | 6,279 (100%) | 0 | 713 (100%) | 0 |
  | *baseline: workflow condition forbidding the bot's close* | 0 (405 closes never written) | 5,874 | 404 (56.7%) | 309 |
  | one lane for the whole bot | 5,590 (89%) | 689 | 688 (96.5%) | 25 |
  | **per write kind (this app)** | **4,090 (65%)** | **2,189** | **649 (91.0%)** | **64** |
  | per write kind, field edits spot-checked 1 in 5 | 4,089 (65%) | 2,190 | 648 (90.9%) | 65 |

  **Against reviewing every write** (the approval-app default), per-kind lanes cut reviews from 6,279 to 4,090
  (**−2,189, −35%**) and let 64 undone writes through (9.0% of 713). Seconds per review were not measured, so this is
  not converted into hours.
  **The honest value is the gap over the baseline, not 91%.** Forbidding one kind is free and stops 404 undone writes —
  but only if you knew *in advance* that auto-close would go bad (here it was rolled back months later). Per-kind lanes
  need no such foresight and stop **245 more** undone writes (priority drops, unassigns), at **4,090 reviews against 0 —
  16.7 reviews per extra write stopped**. Those 245 are low-harm writes, so for kinds like these the cost is real.
  Spot checks (`spotCheckEvery` in `src/domain/probation.ts`) only cut reviews on a lane with a clean record: the first
  rejection or revocation switches the lane back to reviewing every write, and the sample is drawn at random (not a
  fixed cadence an agent could learn). On this bot, undone 5–8% of the time, field-edit lanes hit a rejection early, so
  spot-checking them saved **1 review** — the last row. The installed default (`RECOMMENDED_POLICIES`) spot-checks only
  comments; that comments are low-risk (additive, deletable) is a design assumption — this bot wrote no comments.
  Per-kind lanes let the bot earn **3.2× more autonomous writes** than one shared lane, for 5.5 points less catch.
  In every lane setup the auto-close kind was never released (0 of 405 written autonomously); in the per-kind row each
  slipped write sent its lane back to probation (64 revocations). Reproduce: `node scripts/analysis/bot-reverts.ts data/flink-jira-bot-changes-2026-12-06.jsonl flink-jira-bot`
  (raw changelog from the public REST API; people replaced by h1…h1102).
- **Cold start (fresh install, empty ledger)** — same replay, cut to the first days after the bot's first write
  (fourth table of the TSV). The bot wrote 1 change in its first week, then ramped to 2,178 in its first 30 days:

  | First N days | Writes | Review every write | One lane for the bot | **Per write kind (this app)** |
  |---|---|---|---|---|
  | 30 | 2,178 | 2,178 (72.6/day) | 2,178 (72.6/day) | **1,270 (42.3/day) · 908 autonomous** |
  | 90 | 3,710 | 3,710 (41.2/day) | 3,710 (41.2/day) | **2,534 (28.2/day) · 1,176 autonomous** |

  Month one is the expensive part: a lane needs 22 straight approvals, and every lane (account × kind × project)
  starts from zero — 3 agents × 10 projects × 4 kinds is up to 120 lanes. Drafts of one lane can be approved 10 at a
  time (`judgeMany`), so 42 drafts/day is about 5 batch confirmations. There is no cross-project prior yet.
- Who pays: the Jira site admin's tooling budget (platform / IT team that installs Marketplace apps), billed monthly
  through Atlassian Marketplace. Planned price **$1.00 per user per month** (100-user Cloud site), inside the range of
  comparable approval apps we checked ($0.10–1.75). No paying users yet.
- `test/data.test.ts` checks that these files add up to the numbers above.
- Limits: every replay number comes from one bot in one project (a single path — treat it as provisional until more
  bots are replayed). The replay records an undone spot-checked write as a rejection at write time; in reality undos came a median
  67–79 days later, so the spot-check row is optimistic. `rejectApplied` is a resolver only — the approval page has no
  button for it yet. `flink-jira-bot` is a rule-based bot,
  not an LLM agent. The replay assumes a reviewer would have rejected exactly the drafts that were undone later in
  reality — the 394-issue rollback was a policy decision taken months after the writes, so a real reviewer might not
  have rejected those closes one by one. Without the 394 bulk-rollback writes, per-kind lanes still stop 255 of 319
  undone writes (79.9%) as drafts. Storage: the ledger is one KVS key per lane and each draft is its own key (listed by
  key prefix), so verdicts in different lanes and drafts held at the same time never overwrite each other; two verdicts in the *same* lane at the same instant can still lose one count, and the audit log is
  still a single key (last 500 entries). The replay does not exercise standing-decision conflicts (it measures human
  undo, not conflict with a recorded decision). Splitting per field instead of per kind changed little (90.9% caught).

## Run it
```bash
npm install --include=dev
npm run check      # typecheck + manifest validation + UI build + unit tests
npm run e2e        # approval page in a real browser (needs python3 + playwright)
# with an Atlassian developer account:
npx forge register && npx forge deploy && npx forge install
```

## Layout (Clean Architecture)
`src/domain/` (pure rules, no Forge/IO) ← `src/application/` (use cases) ← `src/adapters/` (Forge resolver, KVS, Jira REST, Rovo action) ← `src/infrastructure/`. `test/architecture.test.ts` blocks reverse imports.
Spec (Korean): `SPEC.md` · UX flow: `docs/ux-flow.md`.

## License
MIT
