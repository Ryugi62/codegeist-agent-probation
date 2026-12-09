// 증거표 D22(mock-r1 J2-8): 원장이 KVS 키 1개(`ledger`)면 서로 다른 칸의 판정이 겹칠 때 마지막 쓰기가 앞 칸 기록을 지운다.
// 고침: 칸마다 키 1개(ledger:<kind>:<area>:<agentId>)·서비스는 바뀐 칸만 쓴다. 같은 칸 동시 판정은 남은 한계(README).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeKvPorts, laneStorageKey, type KeyValue } from '../src/adapters/kvStores.ts';
import { makeJiraPort, type RequestJira } from '../src/adapters/jiraRest.ts';
import { ProbationService } from '../src/application/probationService.ts';

// get·set 사이에 다른 호출이 끼어들 수 있게 한 틱씩 쉰다(실제 KVS 왕복처럼).
function slowKv(): KeyValue & { m: Map<string, unknown> } {
  const m = new Map<string, unknown>();
  const tick = () => new Promise(r => setTimeout(r, 1));
  return {
    m,
    get: async (k) => { await tick(); return structuredClone(m.get(k)); },
    set: async (k, v) => { await tick(); m.set(k, structuredClone(v)); },
    delete: async (k) => { await tick(); m.delete(k); },
    listPrefix: async (p) => { await tick(); return [...m].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value: structuredClone(value) })); },
  };
}
const rq: RequestJira = async () => ({ ok: true, status: 200, json: async () => ({ fields: { status: { name: 'Open' } } }) });
const svcOn = (kv: KeyValue) => new ProbationService({ ...makeKvPorts(kv), jira: makeJiraPort(rq), clock: { now: () => 't', newId: () => 'x' } });

test('D22: 칸 키 = ledger:<kind>:<area>:<agentId> — Forge 키 허용 문자만(슬래시 없음)', () => {
  assert.equal(laneStorageKey('557058:ab-12/comment/PAY'), 'ledger:comment:PAY:557058:ab-12');
  assert.match(laneStorageKey('557058:ab-12/comment/PAY'), /^[a-zA-Z0-9:._-]+$/);
});

test('D22: 원장은 칸마다 따로 저장되고 한 칸 저장이 다른 칸을 건드리지 않는다', async () => {
  const kv = slowKv(); const p = makeKvPorts(kv);
  await p.ledger.saveLanes({ 'bot-a/comment/PAY': { approved: 3, rejected: 0, revocations: 0 } });
  await p.ledger.saveLanes({ 'bot-b/transition/OPS': { approved: 1, rejected: 1, revocations: 0 } });
  assert.equal(kv.m.has('ledger'), false);
  assert.deepEqual(await p.ledger.load(), {
    'bot-a/comment/PAY': { approved: 3, rejected: 0, revocations: 0 },
    'bot-b/transition/OPS': { approved: 1, rejected: 1, revocations: 0 },
  });
});

test('D22: 서로 다른 칸 판정 2건이 동시에 와도 둘 다 남는다(마지막 쓰기 승 없음)', async () => {
  const kv = slowKv(); const svc = svcOn(kv);
  await Promise.all([
    svc.rejectApplied({ agentId: 'bot-a', kind: 'comment', area: 'PAY', issueKey: 'PAY-1' }),
    svc.rejectApplied({ agentId: 'bot-b', kind: 'field_edit', area: 'OPS', issueKey: 'OPS-2' }),
  ]);
  const l = await makeKvPorts(kv).ledger.load();
  assert.equal(l['bot-a/comment/PAY']?.rejected, 1);
  assert.equal(l['bot-b/field_edit/OPS']?.rejected, 1);
});

test('D22: 판정 1건은 그 칸 키 하나만 쓴다(다른 칸 키는 다시 쓰지 않는다)', async () => {
  const kv = slowKv(); const svc = svcOn(kv);
  await makeKvPorts(kv).ledger.saveLanes({ 'bot-b/transition/OPS': { approved: 5, rejected: 0, revocations: 0 } });
  const writes: string[] = []; const set = kv.set; kv.set = async (k, v) => { writes.push(k); return set(k, v); };
  await svc.rejectApplied({ agentId: 'bot-a', kind: 'comment', area: 'PAY', issueKey: 'PAY-1' });
  assert.deepEqual(writes.filter(k => k.startsWith('ledger')), ['ledger:comment:PAY:bot-a']);
});

// D22 재판정(J-D22) 새 결함 1: 초안 목록이 `drafts:index` 키 하나면 동시 보류가 서로 지워 초안이 화면에서 사라진다.
test('J-D22-1: 초안 2건이 동시에 보류돼도 목록에 둘 다 남는다', async () => {
  const kv = slowKv(); const p = makeKvPorts(kv);
  const d = (id: string) => ({ id, request: { agentId: 'bot-a', kind: 'comment' as const, area: 'PAY', issueKey: 'PAY-1', target: {} }, payload: { body: id }, reason: 'probation', createdAt: 't' });
  await Promise.all([p.drafts.put(d('d1')), p.drafts.put(d('d2'))]);
  assert.deepEqual((await p.drafts.list()).map(x => x.id).sort(), ['d1', 'd2']);
  await Promise.all([p.drafts.remove('d1'), p.drafts.put(d('d3'))]);
  assert.deepEqual((await p.drafts.list()).map(x => x.id).sort(), ['d2', 'd3']);
});
