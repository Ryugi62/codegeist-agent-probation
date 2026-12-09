// 관문 3 — 승인 화면: 남은 승인 수 · 대기열 · 일괄 판정 · 화면 모델 (SPEC 「관문 3」)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvalsToRelease, DEFAULT_POLICY, laneKey, type Ledger, type StandingDecision, type WriteRequest } from '../src/domain/probation.ts';
import { ProbationService, type Ports, type Draft, type AuditEntry, type WritePayload } from '../src/application/probationService.ts';
import { toScreen } from '../src/adapters/approvalView.ts';

const rec = (approved: number, rejected = 0) => ({ approved, rejected, revocations: 0 });

test('남은 승인: 빈 칸 22 · 승인 21 → 1 · 승인 32·거절 1 → 1 · 자율 0 · 위험 0.95 빈 칸 73', () => {
  assert.equal(approvalsToRelease(rec(0), DEFAULT_POLICY), 22);
  assert.equal(approvalsToRelease(rec(21), DEFAULT_POLICY), 1);
  assert.equal(approvalsToRelease(rec(32, 1), DEFAULT_POLICY), 1);
  assert.equal(approvalsToRelease(rec(22), DEFAULT_POLICY), 0);
  assert.equal(approvalsToRelease(rec(0), { ...DEFAULT_POLICY, minLowerBound: 0.95 }), 73);
});

function fakes(decisions: StandingDecision[] = []) {
  let ledger: Ledger = {};
  const drafts = new Map<string, Draft>();
  const writes: Array<{ r: WriteRequest; p: WritePayload }> = [];
  const audit: AuditEntry[] = [];
  let n = 0;
  const ports: Ports = {
    ledger: { load: async () => ledger, saveLanes: async (l) => { ledger = { ...ledger, ...l }; } },
    decisions: { forArea: async (a) => decisions.filter(d => d.area === a) },
    drafts: {
      put: async (d) => { drafts.set(d.id, d); }, get: async (id) => drafts.get(id),
      remove: async (id) => { drafts.delete(id); }, list: async () => [...drafts.values()],
    },
    jira: { snapshot: async () => ({ status: 'Open' }), apply: async (r, p) => { writes.push({ r, p }); } },
    audit: { append: async (e) => { audit.push(e); } },
    agents: { isAgent: async () => true },
    clock: { now: () => '2026-12-04T00:00:00Z', newId: () => `d${++n}` },
  };
  return { ports, writes, drafts, audit, getLedger: () => ledger, setLedger: (l: Ledger) => { ledger = l; } };
}
const ask = (issueKey = 'PAY-1', agentId = 'bot-a') =>
  ({ agentId, kind: 'comment' as const, area: issueKey.split('-')[0], issueKey, payload: { body: 'hi' } });
const lanePAY = laneKey({ agentId: 'bot-a', kind: 'comment', area: 'PAY' });

test('일괄 승인: 같은 칸 3건 → Jira 쓰기 3 · 승인 +3 · 감사 approved 3', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const ids = [];
  for (const k of ['PAY-1', 'PAY-2', 'PAY-3']) ids.push((await s.requestWrite(ask(k))).draftId!);
  const out = await s.judgeMany(ids, 'approved');
  assert.equal(out.judged, 3);
  assert.equal(f.writes.length, 3);
  assert.equal(f.getLedger()[lanePAY].approved, 3);
  assert.equal(f.audit.filter(a => a.event === 'approved').length, 3);
  assert.equal(f.drafts.size, 0);
});

test('일괄 판정 거부: 11건 또는 칸 섞임 → 쓰기 0', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const ids: string[] = [];
  for (let i = 1; i <= 11; i++) ids.push((await s.requestWrite(ask(`PAY-${i}`))).draftId!);
  await assert.rejects(() => s.judgeMany(ids, 'approved'), /at most 10/);
  const other = (await s.requestWrite(ask('OPS-1', 'bot-b'))).draftId!;
  await assert.rejects(() => s.judgeMany([ids[0], other], 'approved'), /one lane/);
  assert.equal(f.writes.length, 0);
  assert.equal(f.drafts.size, 12);
});

test('일괄 승인 중 칸이 자율로 풀려도 남은 초안은 사람 판정으로 기록된다', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  f.setLedger({ [lanePAY]: rec(20) });
  const ids = [];
  for (const k of ['PAY-1', 'PAY-2', 'PAY-3']) ids.push((await s.requestWrite(ask(k))).draftId!);
  await s.judgeMany(ids, 'approved');
  assert.equal(f.getLedger()[lanePAY].approved, 23);
  assert.equal(f.writes.length, 3);
});

test('대기열: 초안 · 칸 현황(남은 승인·대기 수) · 충돌 결정 원문', async () => {
  const dec: StandingDecision = { id: 'WF-1', area: 'PAY', kinds: ['comment'], when: { status: 'Open' }, rule: "Won't Fix stays closed" };
  const f = fakes([dec]); const s = new ProbationService(f.ports);
  await s.requestWrite(ask('PAY-1'));
  await s.requestWrite(ask('OPS-1', 'bot-b'));
  const q = await s.queue();
  assert.equal(q.drafts.length, 2);
  const pay = q.lanes.find(l => l.lane === lanePAY)!;
  assert.equal(pay.state, 'probation'); assert.equal(pay.pending, 1); assert.equal(pay.toRelease, 22); assert.equal(pay.revocations, 1);
  assert.equal(q.decisions['WF-1'].rule, "Won't Fix stays closed");
});

test('화면 모델: 충돌은 결정 원문 · 수습은 남은 승인 · 칸은 대기 많은 순 · 빈 상태', () => {
  const mk = (id: string, issueKey: string, agentId: string, reason: string): Draft => ({
    id, reason, createdAt: '2026-12-04T00:00:00Z', payload: { body: 'Closing as duplicate of PAY-9' },
    request: { agentId, kind: 'comment', area: issueKey.split('-')[0], issueKey, target: {} },
  });
  const screen = toScreen({
    drafts: [mk('a', 'OPS-1', 'bot-b', 'probation'), mk('b', 'PAY-1', 'bot-a', 'conflict:WF-1'), mk('c', 'PAY-2', 'bot-a', 'probation')],
    lanes: [
      { lane: 'bot-b/comment/OPS', agentId: 'bot-b', kind: 'comment', area: 'OPS', state: 'probation', approved: 0, rejected: 0, lowerBound: 0, toRelease: 22, revocations: 0, pending: 1 },
      { lane: lanePAY, agentId: 'bot-a', kind: 'comment', area: 'PAY', state: 'probation', approved: 18, rejected: 0, lowerBound: 0.82, toRelease: 4, revocations: 1, pending: 2 },
    ],
    decisions: { 'WF-1': { id: 'WF-1', area: 'PAY', kinds: ['comment'], when: {}, rule: "Won't Fix stays closed" } },
  });
  assert.equal(screen.groups[0].lane, lanePAY);
  assert.match(screen.groups[0].progress, /4 more approvals to autonomy/);
  const conflict = screen.groups[0].items.find(i => i.id === 'b')!;
  assert.match(conflict.why, /Won't Fix stays closed/);
  assert.match(screen.groups[0].items.find(i => i.id === 'c')!.what, /Comment on PAY-2/);
  assert.equal(screen.waiting, 3);
  assert.match(toScreen({ drafts: [], lanes: [], decisions: {} }).empty ?? '', /Nothing waiting/);
});

test('리졸버: queue는 화면 모델 · judgeMany는 판정어·id 목록 검사', async () => {
  const { makeHandlers } = await import('../src/adapters/forgeHandlers.ts');
  const f = fakes(); const s = new ProbationService(f.ports); const h = makeHandlers(s, { canJudge: async () => true, isAdmin: async () => false }, { list: async () => [], add: async () => {} });
  const id = (await s.requestWrite(ask('PAY-7'))).draftId!;
  const screen = await h.resolvers.queue();
  assert.equal(screen.waiting, 1); assert.match(screen.groups[0].items[0].what, /Comment on PAY-7/);
  await assert.rejects(() => h.resolvers.judgeMany({ draftIds: [id], verdict: 'yes' }), /bad verdict/);
  await assert.rejects(() => h.resolvers.judgeMany({ draftIds: 'x', verdict: 'approved' }), /missing draftIds/);
  assert.deepEqual(await h.resolvers.judgeMany({ draftIds: [id], verdict: 'approved' }, { accountId: 'u-1' }), { judged: 1 });
});

test('화면 모델 r2: 충돌 있는 칸이 대기 수보다 먼저 · 전환은 「현재 → 목표」 · 수습 설명은 카드 한 줄', () => {
  const d = (id: string, issueKey: string, agentId: string, kind: 'comment' | 'transition', reason: string, payload: Draft['payload'], target = {}): Draft => ({
    id, reason, createdAt: '2026-12-04T00:00:00Z', payload, request: { agentId, kind, area: 'PAY', issueKey, target },
  });
  const lane = (l: string, agentId: string, kind: 'comment' | 'transition', pending: number) =>
    ({ lane: l, agentId, kind, area: 'PAY', state: 'probation' as const, approved: 0, rejected: 0, lowerBound: 0, toRelease: 22, revocations: 0, pending });
  const screen = toScreen({
    drafts: [
      d('a', 'PAY-1', 'bot-a', 'comment', 'probation', { body: 'x' }), d('b', 'PAY-2', 'bot-a', 'comment', 'probation', { body: 'y' }),
      d('c', 'PAY-7', 'bot-t', 'transition', 'conflict:WF-1', { transitionId: '31', transitionName: 'Reopened' }, { status: "Won't Fix" }),
    ],
    lanes: [lane('bot-a/comment/PAY', 'bot-a', 'comment', 2), lane('bot-t/transition/PAY', 'bot-t', 'transition', 1)],
    decisions: { 'WF-1': { id: 'WF-1', area: 'PAY', kinds: ['transition'], when: {}, rule: "Won't Fix stays closed" } },
  });
  assert.equal(screen.groups[0].lane, 'bot-t/transition/PAY');
  assert.equal(screen.groups[0].items[0].preview, "Won't Fix → Reopened");
  assert.equal(screen.groups[1].items[0].why, '');
  assert.match(screen.groups[1].note, /rejection raises the bar/);
});

test('화면 모델 r3: 상단 숫자에 결정과 부딪히는 초안 수', () => {
  const screen = toScreen({
    drafts: [{ id: 'c', reason: 'conflict:WF-1', createdAt: '', payload: { body: 'x' }, request: { agentId: 'b', kind: 'comment', area: 'PAY', issueKey: 'PAY-1', target: {} } }],
    lanes: [{ lane: 'b/comment/PAY', agentId: 'b', kind: 'comment', area: 'PAY', state: 'probation', approved: 0, rejected: 0, lowerBound: 0, toRelease: 22, revocations: 0, pending: 1 }],
    decisions: {},
  });
  assert.equal(screen.conflicts, 1);
});

test('UX 8차: 칸 현황에 거절 뒤 남은 승인(대가를 누르기 전에) · 충돌은 결정 id 한 줄 + 원문 분리', async () => {
  const f = fakes();
  const s = new ProbationService(f.ports);
  f.setLedger({ [lanePAY]: { approved: 18, rejected: 0, revocations: 0 } });
  await s.requestWrite(ask('PAY-7'));
  const q = await s.queue();
  const l = q.lanes.find(x => x.lane === lanePAY)!;
  assert.equal(l.toRelease, 4);
  assert.equal(l.afterReject, approvalsToRelease({ approved: 18, rejected: 1, revocations: 0 }, DEFAULT_POLICY));
  assert.ok((l.afterReject ?? 0) > l.toRelease);
  const g = toScreen(q).groups[0];
  assert.equal(g.afterReject, l.afterReject);
  assert.equal(g.toGo, 4);
  const c = toScreen({
    drafts: [{ id: 'c', reason: 'conflict:WF-1', createdAt: '', payload: { body: 'x' }, request: { agentId: 'b', kind: 'comment', area: 'PAY', issueKey: 'PAY-1', target: {} } }],
    lanes: [{ lane: 'b/comment/PAY', agentId: 'b', kind: 'comment', area: 'PAY', state: 'probation', approved: 0, rejected: 0, lowerBound: 0, toRelease: 22, revocations: 0, pending: 1 }],
    decisions: { 'WF-1': { id: 'WF-1', area: 'PAY', kinds: ['comment'], when: {}, rule: "Won't Fix stays closed" } },
  }).groups[0].items[0];
  assert.equal(c.decisionId, 'WF-1');
  assert.equal(c.rule, "Won't Fix stays closed");
});
