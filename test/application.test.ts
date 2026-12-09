import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProbationService, type Ports, type WritePayload, type Draft, type AuditEntry } from '../src/application/probationService.ts';
import { laneKey, type Ledger, type StandingDecision, type WriteRequest } from '../src/domain/probation.ts';

function fakes(opts: { decisions?: StandingDecision[]; status?: string; agents?: string[] } = {}) {
  let ledger: Ledger = {};
  const drafts = new Map<string, Draft>();
  const writes: Array<{ r: WriteRequest; p: WritePayload }> = [];
  const audit: AuditEntry[] = [];
  let n = 0;
  const ports: Ports = {
    ledger: { load: async () => ledger, saveLanes: async (l) => { ledger = { ...ledger, ...l }; } },
    decisions: { forArea: async (a) => (opts.decisions ?? []).filter(d => d.area === a) },
    drafts: {
      put: async (d) => { drafts.set(d.id, d); }, get: async (id) => drafts.get(id),
      remove: async (id) => { drafts.delete(id); }, list: async () => [...drafts.values()],
    },
    jira: {
      snapshot: async () => ({ status: opts.status ?? 'Open' }),
      apply: async (r, p) => { writes.push({ r, p }); },
    },
    audit: { append: async (e) => { audit.push(e); } },
    agents: { isAgent: async (id) => (opts.agents ?? ['bot-a', 'bot-b']).includes(id) },
    clock: { now: () => '2026-12-03T00:00:00Z', newId: () => `d${++n}` },
  };
  return { ports, writes, drafts, audit, getLedger: () => ledger, setLedger: (l: Ledger) => { ledger = l; } };
}
const ask = { agentId: 'bot-a', kind: 'comment' as const, area: 'PAY', issueKey: 'PAY-1', payload: { body: 'hi' } };
const approvedLane = (key: string, n = 22): Ledger => ({ [key]: { approved: n, rejected: 0, revocations: 0 } });

test('수습 칸 쓰기: Jira 쓰기 0 · 초안 1 · 기록 1', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const out = await s.requestWrite(ask);
  assert.equal(out.status, 'drafted'); assert.equal(out.reason, 'probation');
  assert.equal(f.writes.length, 0); assert.equal(f.drafts.size, 1); assert.equal(f.audit.length, 1);
});
test('초안 승인: Jira 쓰기 정확히 1 · 초안 삭제 · 칸 승인 +1', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const { draftId } = await s.requestWrite(ask);
  const out = await s.judgeDraft(draftId!, 'approved');
  assert.equal(out.status, 'applied'); assert.equal(f.writes.length, 1); assert.equal(f.drafts.size, 0);
  assert.equal(f.getLedger()['bot-a/comment/PAY'].approved, 1);
});
test('초안 거절: Jira 쓰기 0 · 칸 거절 +1', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const { draftId } = await s.requestWrite(ask);
  await s.judgeDraft(draftId!, 'rejected');
  assert.equal(f.writes.length, 0); assert.equal(f.getLedger()['bot-a/comment/PAY'].rejected, 1);
});
test('없는 초안 판정은 오류', async () => {
  const s = new ProbationService(fakes().ports);
  await assert.rejects(() => s.judgeDraft('nope', 'approved'), /draft not found/);
});
test('22건 승인 뒤 같은 칸 쓰기는 즉시 반영', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  for (let i = 0; i < 22; i++) { const { draftId } = await s.requestWrite(ask); await s.judgeDraft(draftId!, 'approved'); }
  const out = await s.requestWrite(ask);
  assert.equal(out.status, 'applied'); assert.equal(f.writes.length, 23);
});
test('자율 칸 충돌 쓰기: Jira 쓰기 0 · 초안 · 칸 기록 0', async () => {
  const dec: StandingDecision = { id: 'D-7', area: 'PAY', kinds: ['transition'], when: { status: "Won't Fix" }, rule: 'no reopen' };
  const f = fakes({ decisions: [dec], status: "Won't Fix" });
  f.setLedger(approvedLane('bot-a/transition/PAY'));
  const s = new ProbationService(f.ports);
  const out = await s.requestWrite({ ...ask, kind: 'transition', payload: { transitionId: '11' } });
  assert.equal(out.status, 'drafted'); assert.equal(out.reason, 'conflict:D-7');
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.getLedger()['bot-a/transition/PAY'], { approved: 0, rejected: 0, revocations: 1 });
});
test('다른 영역의 결정은 조회하지 않는다(영역별)', async () => {
  const dec: StandingDecision = { id: 'D-9', area: 'WEB', kinds: ['comment'], when: { status: 'Open' }, rule: 'x' };
  const f = fakes({ decisions: [dec] }); f.setLedger(approvedLane('bot-a/comment/PAY'));
  const out = await new ProbationService(f.ports).requestWrite(ask);
  assert.equal(out.status, 'applied');
});
test('사후 거절: 자율 칸 되돌림', async () => {
  const f = fakes(); f.setLedger(approvedLane('bot-a/comment/PAY'));
  const s = new ProbationService(f.ports);
  await s.rejectApplied({ agentId: 'bot-a', kind: 'comment', area: 'PAY', issueKey: 'PAY-1' });
  assert.equal(f.getLedger()['bot-a/comment/PAY'].revocations, 1);
  assert.equal((await s.requestWrite(ask)).status, 'drafted');
});
test('바깥 쓰기 감지: 에이전트면 칸 되돌림, 사람이면 무시', async () => {
  const f = fakes(); f.setLedger(approvedLane('bot-a/comment/PAY'));
  const s = new ProbationService(f.ports);
  assert.equal(await s.reportOutsideWrite({ agentId: 'human-1', kind: 'comment', area: 'PAY', issueKey: 'PAY-1' }), 'ignored');
  assert.equal(f.getLedger()['bot-a/comment/PAY'].revocations, 0);
  assert.equal(await s.reportOutsideWrite({ agentId: 'bot-a', kind: 'comment', area: 'PAY', issueKey: 'PAY-1' }), 'revoked');
  assert.equal(f.getLedger()['bot-a/comment/PAY'].revocations, 1);
});
test('전환 검증: 사람 계정은 항상 통과', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const v = await s.validateTransition({ accountId: 'human-1', area: 'PAY', issueKey: 'PAY-1', transitionId: '31' });
  assert.equal(v.result, true); assert.equal(f.drafts.size, 0);
});
test('전환 검증: 수습 에이전트 전환은 막고 초안', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const v = await s.validateTransition({ accountId: 'bot-a', area: 'PAY', issueKey: 'PAY-1', transitionId: '31' });
  assert.equal(v.result, false); assert.match(v.errorMessage!, /draft d1/); assert.equal(f.drafts.size, 1);
});
test('전환 검증: 자율 에이전트 전환은 통과(Jira가 반영하므로 앱 쓰기 0)', async () => {
  const f = fakes(); f.setLedger(approvedLane(laneKey({ agentId: 'bot-a', kind: 'transition', area: 'PAY' })));
  const v = await new ProbationService(f.ports).validateTransition({ accountId: 'bot-a', area: 'PAY', issueKey: 'PAY-1', transitionId: '31' });
  assert.equal(v.result, true); assert.equal(f.writes.length, 0);
});
test('판정 기록에 칸·결과·사유가 남는다', async () => {
  const f = fakes(); await new ProbationService(f.ports).requestWrite(ask);
  assert.deepEqual(f.audit[0], { at: '2026-12-03T00:00:00Z', lane: 'bot-a/comment/PAY', issueKey: 'PAY-1', event: 'drafted', reason: 'probation' });
});
