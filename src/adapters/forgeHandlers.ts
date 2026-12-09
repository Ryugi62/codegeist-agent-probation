// Forge 모듈 입력(Rovo 액션·워크플로 검증기·이벤트 트리거·리졸버) ↔ 유스케이스 변환. Forge SDK는 모른다.
import type { WriteKind, Verdict, StandingDecision } from '../domain/probation.ts';
import type { ProbationService } from '../application/probationService.ts';
import { toScreen } from './approvalView.ts';

const KINDS: readonly WriteKind[] = ['comment', 'field_edit', 'transition', 'create'];
const verdictOf = (v: unknown): Verdict => {
  if (v !== 'approved' && v !== 'rejected') throw new Error(`bad verdict: ${String(v)}`);
  return v;
};
const areaOf = (issueKey: string) => issueKey.split('-')[0];

function need(v: unknown, name: string): string {
  if (typeof v !== 'string' || v.length === 0) throw new Error(`missing ${name}`);
  return v;
}

// 승인자 권한(증거표 D6): 앱은 asApp으로 쓰므로, 판정을 누른 사람이 그 영역(Jira 프로젝트)에 쓸 권한이 있는지 여기서 본다.
export interface Access {
  canJudge(accountId: string, area: string): Promise<boolean>;
  isAdmin(accountId: string): Promise<boolean>;
}
export interface AgentRegistry { list(): Promise<string[]>; add(accountId: string): Promise<void>; }
export interface DecisionRegistry {
  list(area: string): Promise<StandingDecision[]>;
  put(d: StandingDecision): Promise<void>;
  remove(area: string, id: string): Promise<void>;
}
export interface CallerContext { accountId?: string; }

// 증거표 D11: 관리자 입력을 도메인 결정으로 — 종류는 KINDS 안·조건은 문자열 값 ≥1·규칙 문구 필수.
function decisionOf(p: Record<string, unknown>): StandingDecision {
  const id = need(p.id, 'id'); const area = need(p.area, 'area');
  const rule = typeof p.rule === 'string' && p.rule.trim() ? p.rule : (() => { throw new Error('missing rule'); })();
  const kinds = p.kinds;
  if (!Array.isArray(kinds) || kinds.length === 0 || kinds.some(k => !KINDS.includes(k as WriteKind))) throw new Error('bad kinds (comment|field_edit|transition|create)');
  const when = p.when as Record<string, unknown> | undefined;
  if (!when || typeof when !== 'object' || Object.keys(when).length === 0 || Object.values(when).some(v => typeof v !== 'string')) throw new Error('bad when (string values, at least one)');
  return { id, area, kinds: kinds as WriteKind[], when: when as Record<string, string>, rule };
}

// 증거표 D7: 신원은 액션 입력(모델이 뽑은 값 — 환각·사칭 가능)이 아니라 Forge가 넘기는 호출 문맥에서만 읽는다.
export function callerOf(context: unknown): CallerContext {
  const c = (context ?? {}) as { accountId?: unknown; principal?: { accountId?: unknown } };
  const pick = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : undefined);
  return { accountId: pick(c.accountId) ?? pick(c.principal?.accountId) };
}

export function makeHandlers(svc: ProbationService, access: Access, registry: AgentRegistry, decisions?: DecisionRegistry) {
  async function mustAdmin(ctx: CallerContext | undefined, what: string) {
    if (!ctx?.accountId || !(await access.isAdmin(ctx.accountId))) throw new Error(`not allowed to ${what} (Jira admin only)`);
  }
  const needDecisions = () => { if (!decisions) throw new Error('decision registry not wired'); return decisions; };
  async function mustJudge(ctx: CallerContext | undefined, draftIds: string[]) {
    const who = ctx?.accountId;
    const drafts = await svc.listDrafts();
    for (const id of draftIds) {
      const d = drafts.find(x => x.id === id);
      if (!d) throw new Error(`draft not found: ${id}`);
      if (!who || !(await access.canJudge(who, d.request.area))) throw new Error(`not allowed to judge drafts in ${d.request.area}`);
      // D7 재판정: 칸 주인(그 계정)이 자기 초안을 승인하면 수습이 무의미 — 다른 사람만 판정한다.
      if (who === d.request.agentId) throw new Error('cannot judge own draft');
    }
  }
  return {
    // Rovo 액션·MCP 도구 입력: kind · issueKey(생성이면 projectKey) · body|fieldsJson|transitionId|summary
    // 칸의 에이전트 = 호출 문맥 accountId(D7). 입력 agentId가 오면 호출자와 같을 때만 받는다.
    async requestWriteAction(input: Record<string, any>, ctx?: CallerContext) {
      const agentId = ctx?.accountId;
      if (!agentId) throw new Error('no caller identity');
      if (input.agentId !== undefined && input.agentId !== agentId) throw new Error('agentId does not match caller');
      const kind = input.kind as WriteKind;
      if (!KINDS.includes(kind)) throw new Error(`unsupported kind: ${String(input.kind)}`);
      const issueKey = kind === 'create' ? need(input.projectKey, 'projectKey') : need(input.issueKey, 'issueKey');
      // J-D22-2: 생성의 영역 = projectKey 그대로라 Jira 프로젝트 키 꼴만(콜론·소문자·슬래시면 칸 키가 다른 칸처럼 되살아난다).
      if (kind === 'create' && !/^[A-Z][A-Z0-9_]+$/.test(issueKey)) throw new Error('invalid projectKey (Jira project key, e.g. PAY)');
      const fields = typeof input.fieldsJson === 'string' ? JSON.parse(input.fieldsJson) : input.fields;
      return svc.requestWrite({
        agentId, kind, issueKey, area: kind === 'create' ? issueKey : areaOf(issueKey),
        payload: { body: input.body, fields, transitionId: input.transitionId, transitionName: input.transitionName, summary: input.summary },
      });
    },
    // Forge 핸들러 (payload, context) 그대로 — 신원은 두 번째 인자에서만(payload 안 context·principal 무시).
    requestWriteFromForge(payload: Record<string, any>, context: unknown) {
      return this.requestWriteAction(payload, callerOf(context));
    },
    // jira:workflowValidator 페이로드: issue.key · transition.id · atlassianId(전환을 한 계정)
    async validate(args: Record<string, any>) {
      const issueKey = need(args?.issue?.key, 'issue.key');
      return svc.validateTransition({
        accountId: String(args?.atlassianId ?? ''), area: areaOf(issueKey), issueKey,
        transitionId: String(args?.transition?.id ?? ''),
      transitionName: args?.transition?.name ? String(args.transition.name) : undefined,
      });
    },
    // avi:jira:commented:issue — 앱은 asApp으로 쓰므로 에이전트 계정이 작성자면 앱 밖 쓰기다.
    async onCommented(event: Record<string, any>) {
      const issueKey = need(event?.issue?.key, 'issue.key');
      return svc.reportOutsideWrite({
        agentId: String(event?.comment?.author?.accountId ?? ''), kind: 'comment', area: areaOf(issueKey), issueKey,
      });
    },
    resolvers: {
      listDrafts: () => svc.listDrafts(),
      queue: async () => toScreen(await svc.queue()),
      async judgeMany(p: { draftIds?: unknown; verdict?: string }, ctx?: CallerContext) {
        const verdict = verdictOf(p.verdict);
        if (!Array.isArray(p.draftIds) || p.draftIds.some(x => typeof x !== 'string')) throw new Error('missing draftIds');
        await mustJudge(ctx, p.draftIds as string[]);
        return svc.judgeMany(p.draftIds as string[], verdict);
      },
      async judgeDraft(p: { draftId?: string; verdict?: string }, ctx?: CallerContext) {
        const verdict = verdictOf(p.verdict);
        const id = need(p.draftId, 'draftId');
        await mustJudge(ctx, [id]);
        return svc.judgeDraft(id, verdict);
      },
      // D13: 표본 검토로 바로 반영된(또는 자율 칸의) 쓰기를 사람이 되돌렸다고 기록 → 그 칸은 전부 검토로.
      async rejectApplied(p: { lane?: unknown; issueKey?: unknown }, ctx?: CallerContext) {
        const [agentId, kind, area, ...rest] = need(p?.lane, 'lane').split('/');
        if (!agentId || !area || rest.length || !KINDS.includes(kind as WriteKind)) throw new Error('bad lane (agent/kind/area)');
        const who = ctx?.accountId;
        if (!who || !(await access.canJudge(who, area))) throw new Error(`not allowed to reject writes in ${area}`);
        if (who === agentId) throw new Error('not allowed: cannot reject own lane');
        const issueKey = typeof p.issueKey === 'string' ? p.issueKey : '';
        if (!issueKey || areaOf(issueKey) !== area) throw new Error(`issueKey must be an issue in ${area}`);
        if (!(await svc.queue()).lanes.some(l => l.lane === `${agentId}/${kind}/${area}`)) throw new Error('unknown lane');
        await svc.rejectApplied({ agentId, kind: kind as WriteKind, area, issueKey });
        return { rejected: p.lane };
      },
      listAgents: () => registry.list(),
      async registerAgent(p: { accountId?: unknown }, ctx?: CallerContext) {
        const id = need(p.accountId, 'accountId');
        if (!ctx?.accountId || !(await access.isAdmin(ctx.accountId))) throw new Error('not allowed to register agents (Jira admin only)');
        await registry.add(id);
        return { registered: id };
      },
      listDecisions: (p: { area?: unknown }) => needDecisions().list(need(p?.area, 'area')),
      async registerDecision(p: Record<string, unknown>, ctx?: CallerContext) {
        await mustAdmin(ctx, 'register decisions');
        const d = decisionOf(p ?? {});
        await needDecisions().put(d);
        return { registered: d.id };
      },
      async removeDecision(p: { area?: unknown; id?: unknown }, ctx?: CallerContext) {
        await mustAdmin(ctx, 'remove decisions');
        await needDecisions().remove(need(p?.area, 'area'), need(p?.id, 'id'));
        return { removed: p.id };
      },
    },
  };
}
