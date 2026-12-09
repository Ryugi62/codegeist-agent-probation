// application 계층 — 유스케이스. domain만 import, I/O는 포트로 받는다(SPEC 「관문 2」).
import {
  decide, findConflict, recordVerdict, revoke, laneKey, approvalsToRelease, policyForKind, wilsonLowerBound,
  type WriteRequest, type WriteKind, type StandingDecision, type Ledger, type Policies, type Verdict,
} from '../domain/probation.ts';

export interface WritePayload {
  body?: string;                        // comment
  fields?: Record<string, unknown>;     // field_edit · create
  transitionId?: string;                // transition
  transitionName?: string;              // transition — 화면 표시용 목표 이름(선택)
  summary?: string;                     // create
}
export interface Draft { id: string; request: WriteRequest; payload: WritePayload; reason: string; createdAt: string; }
export interface AuditEntry { at: string; lane: string; issueKey: string; event: string; reason: string; }
export type LaneRef = Pick<WriteRequest, 'agentId' | 'kind' | 'area' | 'issueKey'>;

export interface Ports {
  ledger: { load(): Promise<Ledger>; saveLanes(changes: Ledger): Promise<void> };   // saveLanes = 준 칸만 덮어쓴다(D22)
  decisions: { forArea(area: string): Promise<StandingDecision[]> };
  drafts: { put(d: Draft): Promise<void>; get(id: string): Promise<Draft | undefined>; remove(id: string): Promise<void>; list(): Promise<Draft[]> };
  jira: { snapshot(issueKey: string): Promise<Record<string, string>>; apply(r: WriteRequest, p: WritePayload): Promise<void> };
  audit: { append(e: AuditEntry): Promise<void> };
  agents: { isAgent(accountId: string): Promise<boolean> };
  clock: { now(): string; newId(): string; random?(): number };
}

export interface LaneView {
  lane: string; agentId: string; kind: WriteKind; area: string; state: 'probation' | 'autonomous';
  approved: number; rejected: number; lowerBound: number; toRelease: number; revocations: number; pending: number;
  afterReject?: number; // 지금 한 건을 거절하면 자율까지 남을 승인 수(누르기 전에 대가를 보인다 — UX 8차)
}
export interface Queue { drafts: Draft[]; lanes: LaneView[]; decisions: Record<string, StandingDecision>; }
export const MAX_BATCH = 10;

export interface WriteAsk { agentId: string; kind: WriteKind; area: string; issueKey: string; payload: WritePayload; }
export interface WriteOutcome { status: 'applied' | 'drafted'; reason: string; draftId?: string; }

export class ProbationService {
  private readonly p: Ports;
  private readonly policies?: Policies;
  constructor(p: Ports, policies?: Policies) { this.p = p; this.policies = policies; }

  async requestWrite(ask: WriteAsk): Promise<WriteOutcome> {
    const target = ask.kind === 'create' ? {} : await this.p.jira.snapshot(ask.issueKey);
    const req: WriteRequest = { agentId: ask.agentId, kind: ask.kind, area: ask.area, issueKey: ask.issueKey, target };
    const d = await this.judge(req);
    if (d.action === 'apply') {
      await this.p.jira.apply(req, ask.payload);
      await this.log(req, 'applied', d.reason);
      return { status: 'applied', reason: d.reason };
    }
    const draftId = await this.hold(req, ask.payload, d.reason);
    return { status: 'drafted', reason: d.reason, draftId };
  }

  async judgeDraft(draftId: string, verdict: Verdict): Promise<WriteOutcome> {
    const draft = await this.p.drafts.get(draftId);
    if (!draft) throw new Error(`draft not found: ${draftId}`);
    if (verdict === 'approved') {
      // 승인 시점 재검사(J4-4): 대기 중 이슈가 서 있는 결정과 충돌하게 됐으면 반영하지 않고 사유를 갱신한다.
      // 사람이 그 충돌 사유를 본 뒤 다시 승인하면(Override) 반영한다.
      if (draft.request.kind !== 'create') {
        const target = await this.p.jira.snapshot(draft.request.issueKey);
        const conflict = findConflict({ ...draft.request, target }, await this.p.decisions.forArea(draft.request.area));
        const reason = conflict ? `conflict:${conflict.id}` : undefined;
        if (reason && draft.reason !== reason) {
          await this.p.drafts.put({ ...draft, reason });
          await this.log(draft.request, 'recheck', reason);
          return { status: 'drafted', reason };
        }
      }
      // 반영 성공 뒤에만 장부·초안을 바꾼다(J1-4) — 실패하면 오류를 올리고 초안은 남는다.
      await this.p.jira.apply(draft.request, draft.payload);
    }
    const ledger = await this.p.ledger.load();
    await this.persist(ledger, recordVerdict(ledger, draft.request, verdict, this.policies));
    await this.p.drafts.remove(draftId);
    await this.log(draft.request, verdict, `draft:${draftId}`);
    return { status: verdict === 'approved' ? 'applied' : 'drafted', reason: verdict };
  }

  async rejectApplied(ref: LaneRef): Promise<void> {
    const req = { ...ref, target: {} };
    const ledger = await this.p.ledger.load();
    await this.persist(ledger, recordVerdict(ledger, req, 'rejected', this.policies));
    await this.log(req, 'rejected-after-apply', 'human');
  }

  async reportOutsideWrite(ref: LaneRef): Promise<'revoked' | 'ignored'> {
    if (!(await this.p.agents.isAgent(ref.agentId))) return 'ignored';
    const req = { ...ref, target: {} };
    const ledger = await this.p.ledger.load();
    await this.persist(ledger, revoke(ledger, req));
    await this.log(req, 'revoked', 'outside-write');
    return 'revoked';
  }

  async validateTransition(t: { accountId: string; area: string; issueKey: string; transitionId: string; transitionName?: string }):
    Promise<{ result: boolean; errorMessage?: string }> {
    if (!(await this.p.agents.isAgent(t.accountId))) return { result: true };
    const req: WriteRequest = {
      agentId: t.accountId, kind: 'transition', area: t.area, issueKey: t.issueKey,
      target: await this.p.jira.snapshot(t.issueKey),
    };
    const d = await this.judge(req);
    if (d.action === 'apply') { await this.log(req, 'applied', d.reason); return { result: true }; }
    const id = await this.hold(req, { transitionId: t.transitionId, ...(t.transitionName ? { transitionName: t.transitionName } : {}) }, d.reason);
    return { result: false, errorMessage: `Agent on probation for ${laneKey(req)} (${d.reason}) — held as draft ${id} for human approval.` };
  }

  listDrafts(): Promise<Draft[]> { return this.p.drafts.list(); }

  // 같은 칸 초안 ≤10건을 한 번에 판정 — 사람이 본 것만 기록(칸이 중간에 풀려도 건너뛰지 않음).
  async judgeMany(draftIds: string[], verdict: Verdict): Promise<{ judged: number }> {
    if (draftIds.length === 0) return { judged: 0 };
    if (draftIds.length > MAX_BATCH) throw new Error(`batch must be at most ${MAX_BATCH} drafts`);
    const drafts = await Promise.all(draftIds.map(id => this.p.drafts.get(id)));
    if (drafts.some(d => !d)) throw new Error('draft not found in batch');
    if (new Set(drafts.map(d => laneKey(d!.request))).size !== 1) throw new Error('batch must stay within one lane');
    for (const id of draftIds) await this.judgeDraft(id, verdict);
    return { judged: draftIds.length };
  }

  // 화면 1회 호출: 초안 + 칸 현황 + 초안이 가리키는 충돌 결정 원문.
  async queue(): Promise<Queue> {
    const [drafts, ledger] = await Promise.all([this.p.drafts.list(), this.p.ledger.load()]);
    const keys = new Set([...Object.keys(ledger), ...drafts.map(d => laneKey(d.request))]);
    const lanes: LaneView[] = [...keys].map(key => {
      const [agentId, kind, area] = key.split('/') as [string, WriteKind, string];
      const rec = ledger[key] ?? { approved: 0, rejected: 0, revocations: 0 };
      const pol = policyForKind(this.policies, kind);
      const toRelease = approvalsToRelease(rec, pol);
      return {
        lane: key, agentId, kind, area, state: toRelease === 0 ? 'autonomous' : 'probation',
        approved: rec.approved, rejected: rec.rejected, revocations: rec.revocations, toRelease,
        afterReject: approvalsToRelease(toRelease === 0 ? { ...rec, approved: 0, rejected: 0 } : { ...rec, rejected: rec.rejected + 1 }, pol),
        lowerBound: wilsonLowerBound(rec.approved, rec.approved + rec.rejected, pol.z),
        pending: drafts.filter(d => laneKey(d.request) === key).length,
      };
    });
    const decisions: Record<string, StandingDecision> = {};
    for (const area of new Set(drafts.filter(d => d.reason.startsWith('conflict:')).map(d => d.request.area)))
      for (const dec of await this.p.decisions.forArea(area)) decisions[dec.id] = dec;
    return { drafts, lanes, decisions };
  }

  private async judge(req: WriteRequest) {
    const [ledger, decisions] = await Promise.all([this.p.ledger.load(), this.p.decisions.forArea(req.area)]);
    const d = decide(ledger, req, decisions, this.policies, this.p.clock.random?.());
    await this.persist(ledger, d.ledger);
    return d;
  }

  // D22: 바뀐 칸만 쓴다 — 다른 칸을 옛 값으로 덮어쓰지 않는다.
  private async persist(before: Ledger, after: Ledger): Promise<void> {
    const changed = Object.fromEntries(Object.entries(after).filter(([k, v]) => JSON.stringify(before[k]) !== JSON.stringify(v)));
    if (Object.keys(changed).length > 0) await this.p.ledger.saveLanes(changed);
  }

  private async hold(req: WriteRequest, payload: WritePayload, reason: string): Promise<string> {
    const id = this.p.clock.newId();
    await this.p.drafts.put({ id, request: req, payload, reason, createdAt: this.p.clock.now() });
    await this.log(req, 'drafted', reason);
    return id;
  }

  private log(req: WriteRequest, event: string, reason: string) {
    return this.p.audit.append({ at: this.p.clock.now(), lane: laneKey(req), issueKey: req.issueKey, event, reason });
  }
}
