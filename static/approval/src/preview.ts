// 로컬 미리보기 — 실제 ProbationService + 메모리 포트. 계정 없이 화면·판정 흐름을 실측한다(배포되지 않음).
import { ProbationService, type Ports, type Draft, type AuditEntry } from '../../../src/application/probationService.ts';
import type { Ledger, StandingDecision } from '../../../src/domain/probation.ts';
import { makeHandlers } from '../../../src/adapters/forgeHandlers.ts';
import { mount } from './ui.ts';

const decisions: StandingDecision[] = [{
  id: 'WF-1', area: 'PAY', kinds: ['transition', 'comment'], when: { status: "Won't Fix" },
  rule: "Issues closed as Won't Fix stay closed unless a human reopens them",
}];
const status: Record<string, string> = { 'PAY-7': "Won't Fix" };
let ledger: Ledger = {
  'triage-bot/comment/PAY': { approved: 18, rejected: 0, revocations: 0 },
  'release-bot/field_edit/OPS': { approved: 40, rejected: 1, revocations: 0 },
};
const drafts = new Map<string, Draft>();
const audit: AuditEntry[] = [];
export const jiraWrites: string[] = [];
let n = 0;
const ports: Ports = {
  ledger: { load: async () => ledger, saveLanes: async (l) => { ledger = { ...ledger, ...l }; } },
  decisions: { forArea: async (a) => decisions.filter(d => d.area === a) },
  drafts: { put: async (d) => { drafts.set(d.id, d); }, get: async (id) => drafts.get(id), remove: async (id) => { drafts.delete(id); }, list: async () => [...drafts.values()] },
  jira: { snapshot: async (k) => ({ status: status[k] ?? 'Open' }), apply: async (r) => { jiraWrites.push(`${r.kind} ${r.issueKey}`); } },
  audit: { append: async (e) => { audit.push(e); } },
  agents: { isAgent: async (id) => id.endsWith('-bot') },
  clock: { now: () => new Date().toISOString(), newId: () => `draft-${++n}` },
};
const svc = new ProbationService(ports);
// 미리보기 승인자 = PAY·OPS 편집 권한이 있는 로컬 사용자(실사이트는 asUser mypermissions로 판정 — SPEC 관문 4-선행 D6).
const previewUser = { accountId: 'preview-approver' };
const agentIds: string[] = [];
const h = makeHandlers(svc, { canJudge: async () => true, isAdmin: async () => true }, { list: async () => agentIds, add: async (id) => { if (!agentIds.includes(id)) agentIds.push(id); } });

async function seed() {
  const comment = (issueKey: string, body: string) => svc.requestWrite({ agentId: 'triage-bot', kind: 'comment', area: 'PAY', issueKey, payload: { body } });
  await comment('PAY-12', 'Duplicate of PAY-9 — same stack trace in checkout-service. Linking and closing.');
  await comment('PAY-15', 'Customer reports this only on Safari 18. Asked for HAR file.');
  await comment('PAY-18', 'Root cause: retry window is 2s, gateway timeout is 3s. Suggest raising retry to 5s.');
  await svc.requestWrite({ agentId: 'triage-bot', kind: 'transition', area: 'PAY', issueKey: 'PAY-7', payload: { transitionId: '31', transitionName: 'Reopened' } });
  await svc.requestWrite({ agentId: 'release-bot', kind: 'field_edit', area: 'OPS', issueKey: 'OPS-3', payload: { fields: { fixVersions: '4.2.0' } } });
}

await seed();
(globalThis as any).__probation = { audit, jiraWrites, ledger: () => ledger };
mount(document.getElementById('root')!, {
  screen: () => h.resolvers.queue(),
  judge: (draftId, verdict) => h.resolvers.judgeDraft({ draftId, verdict }, previewUser),
  judgeMany: (draftIds, verdict) => h.resolvers.judgeMany({ draftIds, verdict }, previewUser),
  openIssue: (issueKey) => { (globalThis as any).__probation.opened = issueKey; return `Preview — in Jira this opens ${issueKey} in a new tab`; },
});
