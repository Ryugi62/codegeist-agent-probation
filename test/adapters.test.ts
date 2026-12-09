import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeJiraPort, type RequestJira } from '../src/adapters/jiraRest.ts';
import { makeKvPorts, makeAgentRegistry, type KeyValue } from '../src/adapters/kvStores.ts';
import { makeHandlers } from '../src/adapters/forgeHandlers.ts';
import { ProbationService } from '../src/application/probationService.ts';
import type { WriteRequest } from '../src/domain/probation.ts';

function fakeJira(status = 'Open') {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  const rq: RequestJira = async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
    return { ok: true, status: 200, json: async () => ({ fields: { status: { name: status } } }) };
  };
  return { rq, calls };
}
const r = (kind: WriteRequest['kind'], issueKey = 'PAY-1'): WriteRequest => ({ agentId: 'bot-a', kind, area: 'PAY', issueKey, target: {} });
function memKv(): KeyValue & { m: Map<string, unknown> } {
  const m = new Map<string, unknown>();
  return { m, get: async (k) => m.get(k), set: async (k, v) => { m.set(k, structuredClone(v)); }, delete: async (k) => { m.delete(k); }, listPrefix: async (p: string) => [...m].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value: structuredClone(value) })), };
}

test('REST 계약: 댓글 = POST …/comment, ADF 본문', async () => {
  const j = fakeJira(); await makeJiraPort(j.rq).apply(r('comment'), { body: 'hello' });
  assert.equal(j.calls[0].method, 'POST'); assert.equal(j.calls[0].path, '/rest/api/3/issue/PAY-1/comment');
  assert.deepEqual(j.calls[0].body, { body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }] } });
});
test('REST 계약: 필드 = PUT /issue/{key}, 전환 = POST …/transitions, 생성 = POST /issue', async () => {
  const j = fakeJira(); const port = makeJiraPort(j.rq);
  await port.apply(r('field_edit'), { fields: { priority: { name: 'High' } } });
  await port.apply(r('transition'), { transitionId: '31' });
  await port.apply(r('create', 'PAY'), { summary: 'New', fields: { labels: ['agent'] } });
  assert.deepEqual(j.calls.map(c => `${c.method} ${c.path}`), [
    'PUT /rest/api/3/issue/PAY-1', 'POST /rest/api/3/issue/PAY-1/transitions', 'POST /rest/api/3/issue']);
  assert.deepEqual(j.calls[1].body, { transition: { id: '31' } });
  assert.deepEqual(j.calls[2].body, { fields: { labels: ['agent'], project: { key: 'PAY' }, summary: 'New', issuetype: { name: 'Task' } } });
});
test('REST 계약: 대상 상태 조회 = GET ?fields=status → { status }', async () => {
  const j = fakeJira("Won't Fix");
  assert.deepEqual(await makeJiraPort(j.rq).snapshot('PAY-1'), { status: "Won't Fix" });
  assert.equal(j.calls[0].path, '/rest/api/3/issue/PAY-1?fields=status');
});
test('REST: 경로 주입 이슈 키는 호출 전에 거부', async () => {
  const j = fakeJira(); const port = makeJiraPort(j.rq);
  await assert.rejects(() => port.snapshot('PAY-1/../../user'), /invalid issue key/);
  await assert.rejects(() => port.apply(r('comment', 'pay-1?x'), { body: 'x' }), /invalid issue key/);
  assert.equal(j.calls.length, 0);
});
test('REST: Jira 오류 응답은 예외(조용히 성공 처리 금지)', async () => {
  const rq: RequestJira = async () => ({ ok: false, status: 403, json: async () => ({}) });
  await assert.rejects(() => makeJiraPort(rq).apply(r('comment'), { body: 'x' }), /Jira 403/);
});
test('KV 저장소: 원장·초안 목록·판정 기록 왕복, 기록은 최근 500건만', async () => {
  const kv = memKv(); const p = makeKvPorts(kv);
  assert.deepEqual(await p.ledger.load(), {});
  await p.ledger.saveLanes({ 'a/comment/PAY': { approved: 1, rejected: 0, revocations: 0 } });
  assert.equal((await p.ledger.load())['a/comment/PAY'].approved, 1);
  const d = { id: 'd1', request: r('comment'), payload: { body: 'x' }, reason: 'probation', createdAt: 't' };
  await p.drafts.put(d); assert.deepEqual((await p.drafts.list()).map(x => x.id), ['d1']);
  await p.drafts.remove('d1'); assert.equal((await p.drafts.list()).length, 0); assert.equal(await p.drafts.get('d1'), undefined);
  for (let i = 0; i < 505; i++) await p.audit.append({ at: String(i), lane: 'l', issueKey: 'PAY-1', event: 'e', reason: 'r' });
  const log = kv.m.get('audit') as Array<{ at: string }>;
  assert.equal(log.length, 500); assert.equal(log[0].at, '5');
});
test('KV 저장소: 결정은 영역별 키, 에이전트 목록으로 신원 판별', async () => {
  const kv = memKv(); const p = makeKvPorts(kv);
  kv.m.set('decisions:PAY', [{ id: 'D-7', area: 'PAY', kinds: ['transition'], when: {}, rule: 'x' }]);
  kv.m.set('agents', ['bot-a']);
  assert.equal((await p.decisions.forArea('PAY')).length, 1); assert.equal((await p.decisions.forArea('WEB')).length, 0);
  assert.equal(await p.agents.isAgent('bot-a'), true); assert.equal(await p.agents.isAgent('human'), false);
});

// D7: 에이전트 신원은 호출 문맥에서 온다(입력 agentId 아님).
const BOT_A = { accountId: 'bot-a' };
function wired(status = 'Open') {
  const kv = memKv(); kv.m.set('agents', ['bot-a']);
  const j = fakeJira(status);
  let n = 0;
  const svc = new ProbationService({ ...makeKvPorts(kv), jira: makeJiraPort(j.rq), clock: { now: () => 't', newId: () => `d${++n}` } });
  const h = makeHandlers(svc, { canJudge: async () => true, isAdmin: async () => true }, makeAgentRegistry(kv));
  // 기존 시험은 승인자 문맥 없이 부른다 — 권한 있는 승인자 u-1로 채운다(권한 거부는 D6 시험이 따로 본다).
  const judgeDraft = h.resolvers.judgeDraft, judgeMany = h.resolvers.judgeMany;
  h.resolvers.judgeDraft = (p, ctx = { accountId: 'u-1' }) => judgeDraft(p, ctx);
  h.resolvers.judgeMany = (p, ctx = { accountId: 'u-1' }) => judgeMany(p, ctx);
  return { h, j, kv };
}
test('Rovo 액션: 수습 칸 댓글 요청 → Jira 쓰기 0, 초안 id 반환 · 영역 = 이슈 키 앞부분', async () => {
  const { h, j } = wired();
  const out = await h.requestWriteAction({ kind: 'comment', issueKey: 'PAY-9', body: 'hi' }, BOT_A);
  assert.equal(out.status, 'drafted'); assert.equal(out.draftId, 'd1');
  assert.deepEqual(j.calls.map(c => c.method), ['GET']);
});
test('Rovo 액션: 모르는 쓰기 종류·호출자 신원 없음은 거부', async () => {
  const { h } = wired();
  await assert.rejects(() => h.requestWriteAction({ kind: 'delete', issueKey: 'PAY-9' }, BOT_A), /kind/);
  await assert.rejects(() => h.requestWriteAction({ kind: 'comment', issueKey: 'PAY-9' }), /no caller identity/);
});
test('워크플로 검증기: 수습 에이전트 → result false · 사람 → true', async () => {
  const { h } = wired();
  const agent = await h.validate({ issue: { key: 'PAY-3' }, transition: { id: 31 }, atlassianId: 'bot-a' });
  assert.equal(agent.result, false);
  const human = await h.validate({ issue: { key: 'PAY-3' }, transition: { id: 31 }, atlassianId: 'u-1' });
  assert.equal(human.result, true);
});
test('댓글 이벤트: 에이전트 계정이 앱 밖에서 쓴 댓글 → 칸 되돌림', async () => {
  const { h, kv } = wired();
  kv.m.set('ledger:comment:PAY:bot-a', { approved: 22, rejected: 0, revocations: 0 });
  const res = await h.onCommented({ issue: { key: 'PAY-4' }, comment: { author: { accountId: 'bot-a' } } });
  assert.equal(res, 'revoked');
  assert.equal((kv.m.get('ledger:comment:PAY:bot-a') as { revocations: number }).revocations, 1);
});
test('승인 화면 리졸버: 목록 → 승인 → Jira 쓰기 1', async () => {
  const { h, j } = wired();
  await h.requestWriteAction({ kind: 'comment', issueKey: 'PAY-9', body: 'hi' }, BOT_A);
  assert.equal((await h.resolvers.listDrafts()).length, 1);
  await h.resolvers.judgeDraft({ draftId: 'd1', verdict: 'approved' });
  assert.equal(j.calls.filter(c => c.method === 'POST').length, 1);
  await assert.rejects(() => h.resolvers.judgeDraft({ draftId: 'd1', verdict: 'maybe' }), /verdict/);
});

// 증거표 D6 — 승인자는 그 영역(Jira 프로젝트)에 쓸 권한이 있어야 한다(앱은 asApp으로 쓰므로 화면에서 막는다).
function wiredWithAccess(allowed: Record<string, string[]>, admins: string[] = []) {
  const kv = memKv(); kv.m.set('agents', ['bot-a']);
  const j = fakeJira();
  let n = 0;
  const svc = new ProbationService({ ...makeKvPorts(kv), jira: makeJiraPort(j.rq), clock: { now: () => 't', newId: () => `d${++n}` } });
  const access = {
    canJudge: async (accountId: string, area: string) => (allowed[accountId] ?? []).includes(area),
    isAdmin: async (accountId: string) => admins.includes(accountId),
  };
  return { h: makeHandlers(svc, access, makeAgentRegistry(kv)), j, kv };
}
test('D6 승인 권한: 영역 쓰기 권한 없는 사람의 승인은 거부 · Jira 쓰기 0', async () => {
  const { h, j } = wiredWithAccess({ 'u-pay': ['PAY'] });
  await h.requestWriteAction({ kind: 'comment', issueKey: 'PAY-9', body: 'hi' }, BOT_A);
  await assert.rejects(() => h.resolvers.judgeDraft({ draftId: 'd1', verdict: 'approved' }, { accountId: 'u-ops' }), /not allowed/);
  assert.equal(j.calls.filter(c => c.method === 'POST').length, 0);
  await h.resolvers.judgeDraft({ draftId: 'd1', verdict: 'approved' }, { accountId: 'u-pay' });
  assert.equal(j.calls.filter(c => c.method === 'POST').length, 1);
});
test('D6 승인 권한: 일괄 승인도 같은 검사 · 호출자 없음(accountId 비어 있음)은 거부', async () => {
  const { h } = wiredWithAccess({ 'u-pay': ['PAY'] });
  await h.requestWriteAction({ kind: 'comment', issueKey: 'PAY-9', body: 'hi' }, BOT_A);
  await assert.rejects(() => h.resolvers.judgeMany({ draftIds: ['d1'], verdict: 'approved' }, { accountId: 'u-ops' }), /not allowed/);
  await assert.rejects(() => h.resolvers.judgeDraft({ draftId: 'd1', verdict: 'approved' }, {}), /not allowed/);
});
// 증거표 D8 — 에이전트 목록 등록 경로(관리자만). 없으면 검증기·댓글 트리거가 새 설치에서 아무도 못 알아본다.
test('D8 에이전트 등록: 관리자가 등록하면 검증기가 그 계정을 수습으로 막는다 · 비관리자 등록 거부', async () => {
  const { h } = wiredWithAccess({}, ['u-admin']);
  const before = await h.validate({ issue: { key: 'PAY-3' }, transition: { id: 31 }, atlassianId: 'bot-new' });
  assert.equal(before.result, true);
  await assert.rejects(() => h.resolvers.registerAgent({ accountId: 'bot-new' }, { accountId: 'u-x' }), /not allowed/);
  await h.resolvers.registerAgent({ accountId: 'bot-new' }, { accountId: 'u-admin' });
  await h.resolvers.registerAgent({ accountId: 'bot-new' }, { accountId: 'u-admin' });
  assert.deepEqual(await h.resolvers.listAgents(), ['bot-a', 'bot-new']);
  const after = await h.validate({ issue: { key: 'PAY-3' }, transition: { id: 31 }, atlassianId: 'bot-new' });
  assert.equal(after.result, false);
});
