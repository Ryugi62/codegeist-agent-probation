// infrastructure — Forge SDK를 아는 유일한 곳. 포트 구현체에 실제 SDK를 꽂는다.
import api, { assumeTrustedRoute } from '@forge/api';
import { kvs } from '@forge/kvs';
import Resolver from '@forge/resolver';
import { randomUUID } from 'node:crypto';
import { ProbationService } from '../application/probationService.ts';
import { makeJiraPort } from '../adapters/jiraRest.ts';
import { makeKvPorts } from '../adapters/kvStores.ts';
import { makeHandlers } from '../adapters/forgeHandlers.ts';

const service = new ProbationService({
  ...makeKvPorts({ get: (k) => kvs.get(k), set: (k, v) => kvs.set(k, v as any), delete: (k) => kvs.delete(k) }),
  jira: makeJiraPort((path, init) => api.asApp().requestJira(assumeTrustedRoute(path), {
    method: init?.method ?? 'GET',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(init?.body ? { body: init.body } : {}),
  })),
  clock: { now: () => new Date().toISOString(), newId: () => randomUUID() },
});
const h = makeHandlers(service);

export const requestWrite = (payload: Record<string, unknown>) => h.requestWriteAction(payload);
export const validate = (args: Record<string, unknown>) => h.validate(args);
export const onCommented = (event: Record<string, unknown>) => h.onCommented(event);

const resolver = new Resolver();
resolver.define('listDrafts', () => h.resolvers.listDrafts());
resolver.define('judgeDraft', ({ payload }: { payload: unknown }) => h.resolvers.judgeDraft(payload as { draftId?: string; verdict?: string }));
resolver.define('queue', () => h.resolvers.queue());
resolver.define('judgeMany', ({ payload }: { payload: unknown }) => h.resolvers.judgeMany(payload as { draftIds?: unknown; verdict?: string }));
export const resolverHandler = resolver.getDefinitions();
