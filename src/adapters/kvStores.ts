// Forge KVS 어댑터 — 원장·초안·판정 기록·결정·에이전트 목록. @forge/kvs는 infrastructure가 KeyValue로 주입한다.
// 원장(D22): 칸마다 키 1개 — 서로 다른 칸 판정이 겹쳐도 서로 지우지 않는다. 같은 칸 동시 판정은 남은 한계(README).
import type { Ledger, LaneRecord, StandingDecision } from '../domain/probation.ts';
import type { Ports, Draft, AuditEntry } from '../application/probationService.ts';

export interface KeyValue {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  listPrefix(prefix: string): Promise<Array<{ key: string; value: unknown }>>;
}
const LEDGER = 'ledger:';
// 칸 키 agent/kind/area → ledger:<kind>:<area>:<agent>. Forge 키에 슬래시를 쓰지 않는다. 계정 id의 콜론은 맨 뒤라 되살릴 수 있다.
export function laneStorageKey(lane: string): string {
  const [agentId, kind, area] = lane.split('/');
  return `${LEDGER}${kind}:${area}:${agentId}`;
}
function laneFromStorageKey(key: string): string {
  const [kind, area, ...agent] = key.slice(LEDGER.length).split(':');
  return `${agent.join(':')}/${kind}/${area}`;
}
const AUDIT_CAP = 500;

export function makeKvPorts(kv: KeyValue): Omit<Ports, 'jira' | 'clock'> {
  const draftIds = async () => ((await kv.get('drafts:index')) as string[] | undefined) ?? [];
  return {
    ledger: {
      load: async () => Object.fromEntries((await kv.listPrefix(LEDGER)).map(({ key, value }) => [laneFromStorageKey(key), value as LaneRecord])),
      saveLanes: async (changes) => { await Promise.all(Object.entries(changes).map(([lane, rec]) => kv.set(laneStorageKey(lane), rec))); },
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

// 서 있는 결정 등록(증거표 D11, 레드팀 ③ⓒ) — 관리자 화면이 쓴다. 키 = decisions:<area>(makeKvPorts.decisions.forArea가 읽는 곳과 같다).
// 같은 id는 덮어쓴다(규칙 문구 수정). 해제는 id로.
export function makeDecisionRegistry(kv: KeyValue) {
  const list = async (area: string) => ((await kv.get(`decisions:${area}`)) as StandingDecision[] | undefined) ?? [];
  return {
    list,
    async put(d: StandingDecision) {
      await kv.set(`decisions:${d.area}`, [...(await list(d.area)).filter(x => x.id !== d.id), d]);
    },
    async remove(area: string, id: string) {
      await kv.set(`decisions:${area}`, (await list(area)).filter(x => x.id !== id));
    },
  };
}
