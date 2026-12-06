# Agent Probation — AI agents earn write autonomy in Jira, one lane at a time

Codegeist 2026 entry (Atlassian Forge). Every write an AI agent makes in Jira starts as a **draft** a human approves.
Approvals are counted per **lane** = *calling account × write kind × project*. When a lane's approval record is strong
enough (Wilson lower bound ≥ 0.85, at least 20 verdicts — 22 straight approvals), that lane — and only that lane —
writes directly. A rejection, or a write that conflicts with a standing decision (e.g. "don't reopen Won't Fix issues"),
sends the lane back to probation and resets its record.

**Not permissions decided up front — autonomy earned from the record.**

## Status (honest)
| Item | State |
|---|---|
| Domain + application + Forge adapters | done — `npm test` 84/84, `npm run e2e` 51 checks, `@forge/manifest` validation passes, `tsc` 0 errors |
| Forge modules | Rovo action + `rovo:mcp` tool · Jira workflow validator · issue comment trigger · Forge KVS storage · Custom UI approval page |
| Live install on an Atlassian site | **not yet** — `app.id` in `manifest.yml` is a placeholder until `forge register` |
| Demo video | not yet |

## Where it can and cannot stop a write
- **Stops before the write**: writes made through this app's Rovo action / MCP tool, and workflow transitions by agent accounts (workflow validator).
- **Cannot stop**: an agent writing with its own REST token. The app detects it after the fact (comment trigger) and puts that lane back on probation.
- Standing decisions (e.g. `WF-1`: transitions while status is "Won't Fix") are registered by a Jira admin through the `registerDecision` / `removeDecision` resolvers. A write that matches one is held as a draft **even in an autonomous lane**, and that lane goes back to probation. With no decision registered, nothing conflicts.
- The lane identity is the **calling account from the Forge invocation context**, never an input field — an agent cannot claim another lane's autonomy. Give each agent its own service account to track agents separately.

## Why these defaults (data in `data/`)
- `data/agent-write-gate-blocks-2026-11-26.tsv` — 86 days of running coding agents behind 36 standing rules: **2,373** agent writes that were *allowed by permissions* were still blocked by a team rule; the top 5 rule kinds account for **61%**. That is why risky kinds can start with a stricter bound (0.95 → 73 approvals).
- `data/apache-wontfix-counts-2026-11-25.tsv` — public Apache / jira.atlassian.com issue history: **49,805** issues were Won't Fix at some point, **4,748** were reopened after it. Writes that collide with a standing decision are common, so conflicts revoke autonomy.
- `data/flink-jira-bot-reverts-2026-12-06.tsv` — **a real Jira team's automation account.** The Apache Flink project ran
  `flink-jira-bot` on issues.apache.org (2021-04 → 2023-10). Of its **6,279** writes, humans later undid **713 (11.4%)**,
  and the rate depends on the *kind* of write: lowering priority 4.7% · unassigning people 7.9% (counted only when the
  issue went back to the same person) · auto-closing issues: **394 of 405 were reopened by one person on one day
  (2021-07-29)** — the whole kind was rolled back.
- Replay of those writes through this app's release rule (`src/domain/probation.ts`, unchanged; same TSV, second and third table):

  | Lanes | Writes that waited for a human | Written autonomously | Undone writes stopped as drafts | Slipped through |
  |---|---|---|---|---|
  | none (the bot as it ran) | 0 | 6,279 | 0 of 713 | 713 |
  | one lane for the whole bot | 5,590 (89%) | 689 | 688 (96.5%) | 25 |
  | **per write kind (this app)** | **4,090 (65%)** | **2,189** | **649 (91.0%)** | **64** |

  Per-kind lanes let the bot earn **3.2× more autonomous writes** than one shared lane, for 5.5 points less catch.
  In every lane setup the auto-close kind was never released (0 of 405 written autonomously), each slipped write sent
  its lane back to probation (64 revocations). Reproduce: `node scripts/analysis/bot-reverts.ts data/flink-jira-bot-changes-2026-12-06.jsonl flink-jira-bot`
  (raw changelog from the public REST API; people replaced by h1…h1102).
- `test/data.test.ts` checks that these files add up to the numbers above.
- Limits: the 2,373 log comes from one person's coding-agent setup, not a Jira team. `flink-jira-bot` is a rule-based bot,
  not an LLM agent. The replay assumes a reviewer would have rejected exactly the drafts that were undone later in
  reality — the 394-issue rollback was a policy decision taken months after the writes, so a real reviewer might not
  have rejected those closes one by one. Without the 394 bulk-rollback writes, per-kind lanes still stop 255 of 319
  undone writes (79.9%) as drafts. The replay does not exercise standing-decision conflicts (it measures human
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
