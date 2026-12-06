// Forge KVS 어댑터 — 원장·초안·판정 기록·결정·에이전트 목록. @forge/kvs는 infrastructure가 KeyValue로 주입한다.
// 한계(SPEC 비목표): 원장은 키 1개 읽고-쓰기 — 동시 판정이 겹치면 마지막 쓰기가 이긴다.
import type { Ledger, StandingDecision } from '../domain/probation.ts';
import type { Ports, Draft, AuditEntry } from '../application/probationService.ts';

export interface KeyValue {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}
const AUDIT_CAP = 500;

export function makeKvPorts(kv: KeyValue): Omit<Ports, 'jira' | 'clock'> {
  const draftIds = async () => ((await kv.get('drafts:index')) as string[] | undefined) ?? [];
  return {
    ledger: {
      load: async () => ((await kv.get('ledger')) as Ledger | undefined) ?? {},
      save: (l) => kv.set('ledger', l),
    },
    decisions: { forArea: async (area) => ((await kv.get(`decisions:${area}`)) as StandingDecision[] | undefined) ?? [] },
    drafts: {
      async put(d: Draft) {
        await kv.set(`draft:${d.id}`, d);
        const ids = await draftIds();
        if (!ids.includes(d.id)) await kv.set('drafts:index', [...ids, d.id]);
      },
      get: async (id) => (await kv.get(`draft:${id}`)) as Draft | undefined,
      async remove(id) {
        await kv.delete(`draft:${id}`);
        await kv.set('drafts:index', (await draftIds()).filter(x => x !== id));
      },
      async list() {
        const all = await Promise.all((await draftIds()).map(id => kv.get(`draft:${id}`) as Promise<Draft | undefined>));
        return all.filter((d): d is Draft => d !== undefined);
      },
    },
    audit: {
      async append(e: AuditEntry) {
        const log = ((await kv.get('audit')) as AuditEntry[] | undefined) ?? [];
        await kv.set('audit', [...log, e].slice(-AUDIT_CAP));
      },
    },
    agents: { isAgent: async (id) => (((await kv.get('agents')) as string[] | undefined) ?? []).includes(id) },
  };
}

// 에이전트 목록 등록(증거표 D8) — 관리자 화면이 쓴다. 같은 id 두 번 등록은 한 번으로.
export function makeAgentRegistry(kv: KeyValue) {
  const list = async () => ((await kv.get('agents')) as string[] | undefined) ?? [];
  return {
    list,
    async add(accountId: string) {
      const ids = await list();
      if (!ids.includes(accountId)) await kv.set('agents', [...ids, accountId]);
    },
  };
}
