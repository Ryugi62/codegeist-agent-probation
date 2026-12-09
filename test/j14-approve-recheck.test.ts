// mock-r1 J1-4·J4-4: 승인 순서(반영 성공 뒤에만 장부·초안) + 승인 시점 서 있는 결정 재검사
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProbationService, type Ports, type Draft, type WritePayload } from '../src/application/probationService.ts';
import type { Ledger, StandingDecision, WriteRequest } from '../src/domain/probation.ts';

function fakes() {
  let ledger: Ledger = {};
  let decisions: StandingDecision[] = [];
  let status = 'Open';
  let failApply = false;
  const drafts = new Map<string, Draft>();
  const writes: Array<{ r: WriteRequest; p: WritePayload }> = [];
  let n = 0;
  const ports: Ports = {
    ledger: { load: async () => ledger, saveLanes: async (l) => { ledger = { ...ledger, ...l }; } },
    decisions: { forArea: async (a) => decisions.filter(d => d.area === a) },
    drafts: {
      put: async (d) => { drafts.set(d.id, d); }, get: async (id) => drafts.get(id),
      remove: async (id) => { drafts.delete(id); }, list: async () => [...drafts.values()],
    },
    jira: {
      snapshot: async () => ({ status }),
      apply: async (r, p) => { if (failApply) throw new Error('jira 503'); writes.push({ r, p }); },
    },
    audit: { append: async () => {} },
    agents: { isAgent: async () => true },
    clock: { now: () => '2026-12-10T00:00:00Z', newId: () => `d${++n}` },
  };
  return {
    ports, writes, drafts, getLedger: () => ledger,
    set: (o: { decisions?: StandingDecision[]; status?: string; failApply?: boolean }) => {
      if (o.decisions) decisions = o.decisions; if (o.status) status = o.status;
      if (o.failApply !== undefined) failApply = o.failApply;
    },
  };
}
const ask = { agentId: 'bot-a', kind: 'comment' as const, area: 'PAY', issueKey: 'PAY-1', payload: { body: 'hi' } };
const wontFix: StandingDecision = { id: 'D-7', area: 'PAY', kinds: ['comment'], when: { status: "Won't Fix" }, rule: 'no comments on closed' };

test('J1-4 반영 실패: 장부 불변 · 초안 남음 · 오류 전파', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const { draftId } = await s.requestWrite(ask);
  f.set({ failApply: true });
  await assert.rejects(() => s.judgeDraft(draftId!, 'approved'), /jira 503/);
  assert.deepEqual(f.getLedger(), {}); assert.equal(f.drafts.size, 1);
  f.set({ failApply: false });
  const out = await s.judgeDraft(draftId!, 'approved');
  assert.equal(out.status, 'applied'); assert.equal(f.writes.length, 1);
  assert.equal(f.getLedger()['bot-a/comment/PAY'].approved, 1);
});

test('J4-4 대기 중 새 결정 충돌: 반영 0 · 초안 사유 갱신 · 재승인(Override)이면 반영', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const { draftId } = await s.requestWrite(ask);
  f.set({ status: "Won't Fix", decisions: [wontFix] });
  const out = await s.judgeDraft(draftId!, 'approved');
  assert.equal(out.status, 'drafted'); assert.equal(out.reason, 'conflict:D-7');
  assert.equal(f.writes.length, 0); assert.equal(f.drafts.get(draftId!)!.reason, 'conflict:D-7');
  assert.deepEqual(f.getLedger(), {});
  const again = await s.judgeDraft(draftId!, 'approved');
  assert.equal(again.status, 'applied'); assert.equal(f.writes.length, 1); assert.equal(f.drafts.size, 0);
});

test('J4-4 거절은 재검사 없이 그대로 기록', async () => {
  const f = fakes(); const s = new ProbationService(f.ports);
  const { draftId } = await s.requestWrite(ask);
  f.set({ status: "Won't Fix", decisions: [wontFix] });
  const out = await s.judgeDraft(draftId!, 'rejected');
  assert.equal(out.status, 'drafted'); assert.equal(f.getLedger()['bot-a/comment/PAY'].rejected, 1); assert.equal(f.drafts.size, 0);
});
