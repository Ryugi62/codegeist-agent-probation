// Jira REST 어댑터 — 포트 Ports['jira'] 구현. @forge/api는 infrastructure가 requestJira로 주입한다.
import type { WriteRequest } from '../domain/probation.ts';
import type { Ports, WritePayload } from '../application/probationService.ts';

export type RequestJira = (path: string, init?: { method?: string; body?: string }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]+$/;
function checkKey(key: string, re = ISSUE_KEY): string {
  if (!re.test(key)) throw new Error(`invalid issue key: ${key}`);
  return key;
}
const adf = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

export function makeJiraPort(requestJira: RequestJira): Ports['jira'] {
  async function call(path: string, method: string, body?: unknown) {
    const res = await requestJira(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!res.ok) throw new Error(`Jira ${res.status} on ${method} ${path}`);
    return res;
  }
  return {
    async snapshot(issueKey) {
      const res = await call(`/rest/api/3/issue/${checkKey(issueKey)}?fields=status`, 'GET');
      const data = await res.json();
      return { status: String(data?.fields?.status?.name ?? '') };
    },
    async apply(r: WriteRequest, p: WritePayload) {
      switch (r.kind) {
        case 'comment': await call(`/rest/api/3/issue/${checkKey(r.issueKey)}/comment`, 'POST', { body: adf(p.body ?? '') }); return;
        case 'field_edit': await call(`/rest/api/3/issue/${checkKey(r.issueKey)}`, 'PUT', { fields: p.fields ?? {} }); return;
        case 'transition': await call(`/rest/api/3/issue/${checkKey(r.issueKey)}/transitions`, 'POST', { transition: { id: p.transitionId } }); return;
        case 'create': await call('/rest/api/3/issue', 'POST', {
          fields: { ...(p.fields ?? {}), project: { key: checkKey(r.area, PROJECT_KEY) }, summary: p.summary ?? '', issuetype: { name: 'Task' } },
        }); return;
      }
    },
  };
}
