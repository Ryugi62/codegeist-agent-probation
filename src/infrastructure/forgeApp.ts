// infrastructure — Forge SDK를 아는 유일한 곳. 포트 구현체에 실제 SDK를 꽂는다.
import api, { assumeTrustedRoute } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import Resolver from '@forge/resolver';
import { randomUUID, randomInt } from 'node:crypto';
import { ProbationService } from '../application/probationService.ts';
import { RECOMMENDED_POLICIES } from '../domain/probation.ts';
import { makeJiraPort } from '../adapters/jiraRest.ts';
import { makeKvPorts, makeAgentRegistry, makeDecisionRegistry } from '../adapters/kvStores.ts';
import { makeHandlers } from '../adapters/forgeHandlers.ts';

// 접두 조회(D22 칸별 원장) — 페이지(최대 100)를 끝까지 넘긴다.
async function listPrefix(prefix: string): Promise<Array<{ key: string; value: unknown }>> {
  const out: Array<{ key: string; value: unknown }> = [];
  let cursor: string | undefined;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany<unknown>();
    out.push(...page.results.map(r => ({ key: r.key, value: r.value })));
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}
const kvAdapter = { get: (k: string) => kvs.get(k), set: (k: string, v: unknown) => kvs.set(k, v as any), delete: (k: string) => kvs.delete(k), listPrefix };
const service = new ProbationService({
  ...makeKvPorts(kvAdapter),
  jira: makeJiraPort((path, init) => api.asApp().requestJira(assumeTrustedRoute(path), {
    method: init?.method ?? 'GET',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(init?.body ? { body: init.body } : {}),
  })),
  clock: { now: () => new Date().toISOString(), newId: () => randomUUID(), random: () => randomInt(0, 2 ** 31) / 2 ** 31 },
}, RECOMMENDED_POLICIES);
// 승인자 권한(D6): 판정을 누른 사람 신분(asUser)으로 Jira mypermissions를 묻는다 — 앱 권한(asApp)으로 판단하지 않는다.
async function hasPermission(projectKey: string | undefined, permission: string): Promise<boolean> {
  const q = new URLSearchParams({ permissions: permission, ...(projectKey ? { projectKey } : {}) });
  const res = await api.asUser().requestJira(assumeTrustedRoute(`/rest/api/3/mypermissions?${q}`), { headers: { Accept: 'application/json' } });
  if (!res.ok) return false;
  const body = (await res.json()) as { permissions?: Record<string, { havePermission?: boolean }> };
  return body.permissions?.[permission]?.havePermission === true;
}
const access = {
  canJudge: (_accountId: string, area: string) => hasPermission(area, 'EDIT_ISSUES'),
  isAdmin: (_accountId: string) => hasPermission(undefined, 'ADMINISTER'),
};
const h = makeHandlers(service, access, makeAgentRegistry(kvAdapter), makeDecisionRegistry(kvAdapter));

// Rovo 액션·MCP 도구 핸들러는 (payload, context)를 받는다 — 신원은 context에서만(D7).
export const requestWrite = (payload: Record<string, unknown>, context?: unknown) => h.requestWriteFromForge(payload, context);
export const validate = (args: Record<string, unknown>) => h.validate(args);
export const onCommented = (event: Record<string, unknown>) => h.onCommented(event);

const resolver = new Resolver();
resolver.define('listDrafts', () => h.resolvers.listDrafts());
resolver.define('judgeDraft', ({ payload, context }: { payload: unknown; context: { accountId?: string } }) => h.resolvers.judgeDraft(payload as { draftId?: string; verdict?: string }, context));
resolver.define('queue', () => h.resolvers.queue());
resolver.define('judgeMany', ({ payload, context }: { payload: unknown; context: { accountId?: string } }) => h.resolvers.judgeMany(payload as { draftIds?: unknown; verdict?: string }, context));
resolver.define('rejectApplied', ({ payload, context }: { payload: unknown; context: { accountId?: string } }) => h.resolvers.rejectApplied(payload as { lane?: unknown; issueKey?: unknown }, context));
resolver.define('listAgents', () => h.resolvers.listAgents());
resolver.define('registerAgent', ({ payload, context }: { payload: unknown; context: { accountId?: string } }) => h.resolvers.registerAgent(payload as { accountId?: unknown }, context));
resolver.define('listDecisions', ({ payload }: { payload: unknown }) => h.resolvers.listDecisions(payload as { area?: unknown }));
resolver.define('registerDecision', ({ payload, context }: { payload: unknown; context: { accountId?: string } }) => h.resolvers.registerDecision(payload as Record<string, unknown>, context));
resolver.define('removeDecision', ({ payload, context }: { payload: unknown; context: { accountId?: string } }) => h.resolvers.removeDecision(payload as { area?: unknown; id?: unknown }, context));
export const resolverHandler = resolver.getDefinitions();
