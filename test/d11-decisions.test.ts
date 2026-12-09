// 증거표 D11(레드팀 ③ⓒ, 2026-12-06) — 서 있는 결정(standing decision)을 등록하는 경로가 0이면
// 새 설치에서 충돌 판정(findConflict)이 영원히 빈 목록을 읽어 「충돌 → 수습 복귀」가 작동하지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeJiraPort, type RequestJira } from '../src/adapters/jiraRest.ts';
import { makeKvPorts, makeAgentRegistry, makeDecisionRegistry, type KeyValue } from '../src/adapters/kvStores.ts';
import { makeHandlers } from '../src/adapters/forgeHandlers.ts';
import { ProbationService } from '../src/application/probationService.ts';

function memKv(): KeyValue & { m: Map<string, unknown> } {
  const m = new Map<string, unknown>();
  return { m, get: async (k) => m.get(k), set: async (k, v) => { m.set(k, structuredClone(v)); }, delete: async (k) => { m.delete(k); }, listPrefix: async (p: string) => [...m].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value: structuredClone(value) })), };
}
function wired(status: string) {
  const kv = memKv(); kv.m.set('agents', ['bot-a']);
  // 칸 bot-a×transition×PAY를 이미 자율로 만든 원장(승인 200·거절 0)
  kv.m.set('ledger:transition:PAY:bot-a', { approved: 200, rejected: 0, revocations: 0 });
  const calls: string[] = [];
  const rq: RequestJira = async (path, init) => { calls.push(`${init?.method ?? 'GET'} ${path}`); return { ok: true, status: 200, json: async () => ({ fields: { status: { name: status } } }) }; };
  let n = 0;
  const svc = new ProbationService({ ...makeKvPorts(kv), jira: makeJiraPort(rq), clock: { now: () => 't', newId: () => `d${++n}` } });
  const access = { canJudge: async () => true, isAdmin: async (id: string) => id === 'u-admin' };
  return { h: makeHandlers(svc, access, makeAgentRegistry(kv), makeDecisionRegistry(kv)), calls, kv };
}
const BOT_A = { accountId: 'bot-a' };
const WF1 = { id: 'WF-1', area: 'PAY', kinds: ['transition'], when: { status: "Won't Fix" }, rule: "Won't Fix stays closed until the owner reopens it" };

test('D11: 관리자가 결정을 등록하면 자율 칸의 충돌 쓰기도 초안으로 붙잡히고 칸이 수습으로 돌아간다', async () => {
  const { h, calls, kv } = wired("Won't Fix");
  await h.resolvers.registerDecision(WF1, { accountId: 'u-admin' });
  const out = await h.requestWriteAction({ kind: 'transition', issueKey: 'PAY-7', transitionId: '11' }, BOT_A);
  assert.equal((out as { status: string }).status, 'drafted');
  assert.match(String((out as { reason?: string }).reason), /conflict:WF-1/);
  assert.equal(calls.filter(c => c.startsWith('POST')).length, 0);
  assert.deepEqual((kv.m.get('ledger:transition:PAY:bot-a') as unknown), { approved: 0, rejected: 0, revocations: 1 });
});
test('D11: 결정이 없으면(대조) 같은 쓰기는 자율로 반영된다', async () => {
  const { h, calls } = wired("Won't Fix");
  const out = await h.requestWriteAction({ kind: 'transition', issueKey: 'PAY-7', transitionId: '11' }, BOT_A);
  assert.equal((out as { status: string }).status, 'applied');
  assert.equal(calls.filter(c => c.startsWith('POST')).length, 1);
});
test('D11: 등록·해제는 관리자만 · 같은 id는 덮어쓰기 · 해제하면 충돌 없음', async () => {
  const { h } = wired("Won't Fix");
  await assert.rejects(() => h.resolvers.registerDecision(WF1, { accountId: 'u-x' }), /not allowed/);
  await assert.rejects(() => h.resolvers.registerDecision(WF1, {}), /not allowed/);
  await h.resolvers.registerDecision(WF1, { accountId: 'u-admin' });
  await h.resolvers.registerDecision({ ...WF1, rule: 'v2' }, { accountId: 'u-admin' });
  const list = await h.resolvers.listDecisions({ area: 'PAY' });
  assert.equal(list.length, 1); assert.equal(list[0].rule, 'v2');
  await assert.rejects(() => h.resolvers.removeDecision({ area: 'PAY', id: 'WF-1' }, { accountId: 'u-x' }), /not allowed/);
  await h.resolvers.removeDecision({ area: 'PAY', id: 'WF-1' }, { accountId: 'u-admin' });
  assert.deepEqual(await h.resolvers.listDecisions({ area: 'PAY' }), []);
});
test('D11: 잘못된 결정 입력은 거부(종류 밖·빈 조건·빈 규칙·문자열 아닌 조건 값)', async () => {
  const { h } = wired('Open');
  const admin = { accountId: 'u-admin' };
  await assert.rejects(() => h.resolvers.registerDecision({ ...WF1, kinds: ['delete'] }, admin), /kind/);
  await assert.rejects(() => h.resolvers.registerDecision({ ...WF1, kinds: [] }, admin), /kind/);
  await assert.rejects(() => h.resolvers.registerDecision({ ...WF1, when: {} }, admin), /when/);
  await assert.rejects(() => h.resolvers.registerDecision({ ...WF1, when: { status: 3 } }, admin), /when/);
  await assert.rejects(() => h.resolvers.registerDecision({ ...WF1, rule: '' }, admin), /rule/);
});
