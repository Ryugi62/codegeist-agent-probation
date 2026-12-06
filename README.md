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
| Domain + application + Forge adapters | done — `npm test` 68/68, `npm run e2e` 22/22, `@forge/manifest` validation passes, `tsc` 0 errors |
| Forge modules | Rovo action + `rovo:mcp` tool · Jira workflow validator · issue comment trigger · Forge KVS storage · Custom UI approval page |
| Live install on an Atlassian site | **not yet** — `app.id` in `manifest.yml` is a placeholder until `forge register` |
| Demo video | not yet |

## Where it can and cannot stop a write
- **Stops before the write**: writes made through this app's Rovo action / MCP tool, and workflow transitions by agent accounts (workflow validator).
- **Cannot stop**: an agent writing with its own REST token. The app detects it after the fact (comment trigger) and puts that lane back on probation.
- The lane identity is the **calling account from the Forge invocation context**, never an input field — an agent cannot claim another lane's autonomy. Give each agent its own service account to track agents separately.

## Why these defaults (data in `data/`)
- `data/agent-write-gate-blocks-2026-11-26.tsv` — 86 days of running coding agents behind 36 standing rules: **2,373** agent writes that were *allowed by permissions* were still blocked by a team rule; the top 5 rule kinds account for **61%**. That is why risky kinds can start with a stricter bound (0.95 → 73 approvals).
- `data/apache-wontfix-counts-2026-11-25.tsv` — public Apache / jira.atlassian.com issue history: **49,805** issues were Won't Fix at some point, **4,748** were reopened after it. Writes that collide with a standing decision are common, so conflicts revoke autonomy.
- `test/data.test.ts` checks that these files add up to the numbers above.
- Limit: the 2,373 log comes from one person's coding-agent setup, not a Jira team.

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
