// 수습 도메인 — 순수 함수만. Forge·Jira·I/O를 모른다(SPEC.md 「구조」).

export type WriteKind = 'comment' | 'field_edit' | 'transition' | 'create';
export type Verdict = 'approved' | 'rejected';

export interface WriteRequest {
  agentId: string;
  kind: WriteKind;
  area: string;                       // 결정 영역 = Jira 프로젝트 키
  issueKey: string;
  target: Record<string, string>;     // 쓰기 대상 이슈의 현재 상태 조각(예: { status: "Won't Fix" })
}

export interface StandingDecision {
  id: string;
  area: string;
  kinds: WriteKind[];
  when: Record<string, string>;       // 대상 조각이 전부 일치하면 이 쓰기는 결정과 충돌
  rule: string;
}

export interface ReleasePolicy { z: number; minLowerBound: number; minVerdicts: number; }
export interface Policies { default: ReleasePolicy; byKind?: Partial<Record<WriteKind, ReleasePolicy>>; }

export interface LaneRecord { approved: number; rejected: number; revocations: number; }
export type Ledger = Readonly<Record<string, LaneRecord>>;

export interface Decision { action: 'apply' | 'draft'; reason: string; ledger: Ledger; }

export const DEFAULT_POLICY: ReleasePolicy = { z: 1.96, minLowerBound: 0.85, minVerdicts: 20 };
const DEFAULT_POLICIES: Policies = { default: DEFAULT_POLICY };
const EMPTY: LaneRecord = { approved: 0, rejected: 0, revocations: 0 };

export function wilsonLowerBound(approved: number, total: number, z = 1.96): number {
  if (total <= 0) return 0;
  const p = approved / total;
  const z2 = z * z;
  const centre = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total));
  return (centre - margin) / (1 + z2 / total);
}

export const laneKey = (r: Pick<WriteRequest, 'agentId' | 'kind' | 'area'>): string =>
  `${r.agentId}/${r.kind}/${r.area}`;

export const emptyLedger = (): Ledger => ({});

const lane = (l: Ledger, r: WriteRequest): LaneRecord => l[laneKey(r)] ?? EMPTY;
const policyFor = (p: Policies, kind: WriteKind): ReleasePolicy => p.byKind?.[kind] ?? p.default;

export function isAutonomous(l: Ledger, r: WriteRequest, policies: Policies = DEFAULT_POLICIES): boolean {
  const rec = lane(l, r);
  const pol = policyFor(policies, r.kind);
  const total = rec.approved + rec.rejected;
  return total >= pol.minVerdicts && wilsonLowerBound(rec.approved, total, pol.z) >= pol.minLowerBound;
}

export function findConflict(r: WriteRequest, decisions: readonly StandingDecision[]): StandingDecision | undefined {
  return decisions.find(d =>
    d.area === r.area && d.kinds.includes(r.kind) &&
    Object.entries(d.when).every(([k, v]) => r.target[k] === v));
}

export function revoke(l: Ledger, r: WriteRequest): Ledger {
  const rec = lane(l, r);
  return { ...l, [laneKey(r)]: { approved: 0, rejected: 0, revocations: rec.revocations + 1 } };
}

export function decide(
  l: Ledger, r: WriteRequest, decisions: readonly StandingDecision[], policies: Policies = DEFAULT_POLICIES,
): Decision {
  const conflict = findConflict(r, decisions);
  if (conflict) return { action: 'draft', reason: `conflict:${conflict.id}`, ledger: revoke(l, r) };
  if (isAutonomous(l, r, policies)) return { action: 'apply', reason: 'autonomous', ledger: l };
  return { action: 'draft', reason: 'probation', ledger: l };
}

export function recordVerdict(
  l: Ledger, r: WriteRequest, v: Verdict, policies: Policies = DEFAULT_POLICIES,
): Ledger {
  if (v === 'rejected' && isAutonomous(l, r, policies)) return revoke(l, r);   // 자율 칸 사후 거절 = 되돌림
  const rec = lane(l, r);
  const next = v === 'approved' ? { ...rec, approved: rec.approved + 1 } : { ...rec, rejected: rec.rejected + 1 };
  return { ...l, [laneKey(r)]: next };
}

// 자율까지 남은 연속 승인 수(이미 자율이면 0). 승인만 더하면 하한은 단조 증가하므로 첫 통과 지점을 찾는다.
export function approvalsToRelease(rec: LaneRecord, policy: ReleasePolicy = DEFAULT_POLICY, cap = 10_000): number {
  for (let k = 0; k <= cap; k++) {
    const total = rec.approved + k + rec.rejected;
    if (total >= policy.minVerdicts && wilsonLowerBound(rec.approved + k, total, policy.z) >= policy.minLowerBound) return k;
  }
  return Infinity;
}

export const policyForKind = (p: Policies | undefined, kind: WriteKind): ReleasePolicy =>
  p?.byKind?.[kind] ?? p?.default ?? DEFAULT_POLICY;
