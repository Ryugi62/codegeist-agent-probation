// 증거표 D7 — 칸 신원은 액션 입력이 아니라 호출 문맥(context)에서. SPEC 「관문 4-선행 b」.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ProbationService } from '../src/application/probationService.ts';
import { makeKvPorts, makeAgentRegistry } from '../src/adapters/kvStores.ts';
import { makeJiraPort } from '../src/adapters/jiraRest.ts';
import { makeHandlers, callerOf } from '../src/adapters/forgeHandlers.ts';

function memKv() {
  const m = new Map<string, unknown>();
  return { m, get: async (k: string) => m.get(k), set: async (k: string, v: unknown) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); }, listPrefix: async (p: string) => [...m].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value })) };
}
function wired() {
  const kv = memKv(); kv.m.set('agents', ['bot-a', 'bot-b']);
  kv.m.set('ledger:comment:PAY:bot-a', { approved: 22, rejected: 0, revocations: 0 });
  const calls: string[] = [];
  const rq = async (_path: string, init?: { method?: string }) => {
    calls.push(init?.method ?? 'GET');
    return { ok: true, status: 200, json: async () => ({ fields: { status: { name: 'Open' } } }), text: async () => '' } as any;
  };
  let n = 0;
  const svc = new ProbationService({ ...makeKvPorts(kv), jira: makeJiraPort(rq), clock: { now: () => 't', newId: () => `d${++n}` } });
  const h = makeHandlers(svc, { canJudge: async () => true, isAdmin: async () => true }, makeAgentRegistry(kv));
  return { h, calls, kv };
}
const writes = (calls: string[]) => calls.filter(m => m !== 'GET').length;

test('D7 사칭: bot-b가 입력 agentId=bot-a(자율 칸)로 요청 → 거부 · Jira 쓰기 0 · 초안 0', async () => {
  const { h, calls } = wired();
  await assert.rejects(
    () => h.requestWriteAction({ agentId: 'bot-a', kind: 'comment', issueKey: 'PAY-9', body: 'x' }, { accountId: 'bot-b' }),
    /does not match caller/);
  assert.equal(writes(calls), 0);
  assert.equal((await h.resolvers.listDrafts()).length, 0);
});
test('D7 칸 = 호출자: bot-b 문맥·입력 agentId 없음 → bot-b 수습 칸 초안 1', async () => {
  const { h, calls } = wired();
  const out = await h.requestWriteAction({ kind: 'comment', issueKey: 'PAY-9', body: 'x' }, { accountId: 'bot-b' });
  assert.equal(out.status, 'drafted');
  const [d] = await h.resolvers.listDrafts();
  assert.equal(d.request.agentId, 'bot-b');
  assert.equal(writes(calls), 0);
});
test('D7 칸 = 호출자: bot-a 문맥(자율 칸) → 바로 적용', async () => {
  const { h, calls } = wired();
  const out = await h.requestWriteAction({ kind: 'comment', issueKey: 'PAY-9', body: 'x' }, { accountId: 'bot-a' });
  assert.equal(out.status, 'applied');
  assert.equal(writes(calls), 1);
});
test('D7 신원 없음: 문맥 accountId 없으면 거부', async () => {
  const { h } = wired();
  await assert.rejects(() => h.requestWriteAction({ agentId: 'bot-a', kind: 'comment', issueKey: 'PAY-9' }), /no caller identity/);
  await assert.rejects(() => h.requestWriteAction({ kind: 'comment', issueKey: 'PAY-9' }, {}), /no caller identity/);
});
test('D7 callerOf: context.accountId 우선, 없으면 principal.accountId, 입력 payload는 보지 않는다', () => {
  assert.deepEqual(callerOf({ accountId: 'u1', principal: { accountId: 'u2' } }), { accountId: 'u1' });
  assert.deepEqual(callerOf({ principal: { accountId: 'u2' } }), { accountId: 'u2' });
  assert.deepEqual(callerOf(undefined), { accountId: undefined });
  assert.deepEqual(callerOf({ accountId: '' }), { accountId: undefined });
});
test('D7 manifest: 액션 입력에 agentId 없음 · rovo:mcp가 request-write를 도구로 노출', () => {
  const m = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const action = m.slice(m.indexOf('action:'), m.indexOf('rovo:agent:'));
  assert.doesNotMatch(action, /^\s+agentId:/m);
  const mcp = m.slice(m.indexOf('rovo:mcp:'));
  assert.ok(m.includes('rovo:mcp:'), 'rovo:mcp module missing');
  assert.match(mcp.slice(0, mcp.indexOf('rovo:agent:') > 0 ? mcp.indexOf('rovo:agent:') : 400), /- request-write/);
});

// D7 재판정(2026-12-06) 우회로 2 — 칸 주인이 자기 초안을 승인해 자율을 푸는 길.
test('D7 자기 승인 금지: 칸 주인 계정의 승인·일괄 승인은 거부 · Jira 쓰기 0 · 다른 승인자는 통과', async () => {
  const { h, calls } = wired();
  await h.requestWriteAction({ kind: 'comment', issueKey: 'PAY-9', body: 'x' }, { accountId: 'bot-b' });
  await assert.rejects(() => h.resolvers.judgeDraft({ draftId: 'd1', verdict: 'approved' }, { accountId: 'bot-b' }), /own draft/);
  await assert.rejects(() => h.resolvers.judgeMany({ draftIds: ['d1'], verdict: 'approved' }, { accountId: 'bot-b' }), /own draft/);
  assert.equal(writes(calls), 0);
  await h.resolvers.judgeDraft({ draftId: 'd1', verdict: 'approved' }, { accountId: 'u-lead' });
  assert.equal(writes(calls), 1);
});
// 약점 ①② — Forge 진입점: 신원은 두 번째 인자(context)에서만, payload 안 context·principal·agentId는 무시.
test('D7 Forge 진입점: payload에 넣은 context·principal로는 신원이 바뀌지 않는다', async () => {
  const { h } = wired();
  const forged = { kind: 'comment', issueKey: 'PAY-9', body: 'x', context: { accountId: 'bot-a' }, principal: { accountId: 'bot-a' } };
  await assert.rejects(() => h.requestWriteFromForge(forged, undefined), /no caller identity/);
  const out = await h.requestWriteFromForge(forged, { accountId: 'bot-b' });
  assert.equal(out.status, 'drafted');
  const [d] = await h.resolvers.listDrafts();
  assert.equal(d.request.agentId, 'bot-b');
});

// D22 재판정(J-D22) 새 결함 2: 생성 요청의 projectKey가 Jira 프로젝트 키 꼴이 아니면(콜론 등) 칸 키가 다른 칸처럼 되살아난다.
test('J-D22-2: 생성 요청의 projectKey는 Jira 프로젝트 키 꼴만 받는다', async () => {
  const { h } = wired();
  for (const bad of ['PAY:x', 'pay', 'PAY/1', ' PAY']) await assert.rejects(() => h.requestWriteAction({ kind: 'create', projectKey: bad, summary: 's' }, { accountId: 'bot-a' }), /projectKey/);
});
