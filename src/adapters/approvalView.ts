// 화면 모델 — 대기열을 승인 화면 문장으로. 순수 함수, Forge·DOM을 모른다(SPEC 「관문 3」).
import type { WriteKind } from '../domain/probation.ts';
import type { Queue, LaneView, Draft } from '../application/probationService.ts';

export interface ScreenItem { id: string; issueKey?: string; what: string; preview: string; why: string; conflict: boolean; at: string; decisionId?: string; rule?: string; }
export interface ScreenGroup {
  lane: string; title: string; state: 'probation' | 'autonomous'; progress: string;
  approved: number; needed: number; revocations: number; items: ScreenItem[]; note: string;
  toGo: number; afterReject?: number; // 자율까지 남은 승인 · 한 건 거절 뒤 남을 승인
}
export interface Screen { waiting: number; conflicts: number; autonomous: number; onProbation: number; groups: ScreenGroup[]; lanes: ScreenGroup[]; empty?: string; }

const KIND_LABEL: Record<WriteKind, string> = { comment: 'Comment', field_edit: 'Field edit', transition: 'Transition', create: 'Create issue' };
const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function what(d: Draft): string {
  const r = d.request;
  if (r.kind === 'create') return `Create issue in ${r.area}`;
  if (r.kind === 'transition') return `Transition ${r.issueKey}`;
  return `${KIND_LABEL[r.kind]} on ${r.issueKey}`;
}
function preview(d: Draft): string {
  const p = d.payload;
  if (p.body) return clip(p.body);
  if (p.summary) return clip(p.summary);
  if (p.transitionId) {
    const from = d.request.target?.status;
    const to = p.transitionName ?? `transition ${p.transitionId}`;
    return from ? `${from} → ${to}` : `Move to ${to}`;
  }
  if (p.fields) return clip(Object.entries(p.fields).map(([k, v]) => `${k} → ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', '));
  return '';
}
function progress(l: LaneView): string {
  if (l.state === 'autonomous') return 'Autonomous — writes apply directly. Any rejection sends it back to probation.';
  return `${plural(l.toRelease, 'more approval')} to autonomy`;
}
const NOTE_PROBATION = 'Held while this lane is on probation. Approving writes it to Jira; a rejection raises the bar for autonomy.';
function group(l: LaneView, items: ScreenItem[]): ScreenGroup {
  return {
    note: l.state === 'autonomous' ? '' : NOTE_PROBATION,
    lane: l.lane, title: `${l.agentId} · ${KIND_LABEL[l.kind]} · ${l.area}`, state: l.state, progress: progress(l),
    approved: l.approved, needed: l.approved + l.toRelease, revocations: l.revocations, items,
    toGo: l.toRelease, ...(l.afterReject !== undefined ? { afterReject: l.afterReject } : {}),
  };
}

export function toScreen(q: Queue): Screen {
  const items = (d: Draft): ScreenItem => {
    const id = d.reason.startsWith('conflict:') ? d.reason.slice('conflict:'.length) : '';
    const dec = id ? q.decisions[id] : undefined;
    return {
      id: d.id, issueKey: d.request.kind === 'create' ? undefined : d.request.issueKey, what: what(d), preview: preview(d), at: d.createdAt, conflict: Boolean(id),
      why: id ? `Conflicts with standing decision ${id}: ${dec?.rule ?? 'rule not found'}` : '',
      ...(id ? { decisionId: id, rule: dec?.rule ?? 'rule not found' } : {}),
    };
  };
  const byLane = (l: LaneView) => q.drafts.filter(d => `${d.request.agentId}/${d.request.kind}/${d.request.area}` === l.lane);
  const conflicts = (l: LaneView) => byLane(l).filter(d => d.reason.startsWith('conflict:')).length;
  // 결정과 부딪히는 초안이 있는 칸이 먼저(가장 위험한 것부터), 그다음 대기 많은 순. 칸 안에서도 충돌 먼저.
  const groups = q.lanes.filter(l => l.pending > 0)
    .sort((a, b) => conflicts(b) - conflicts(a) || b.pending - a.pending || a.lane.localeCompare(b.lane))
    .map(l => group(l, byLane(l).map(items).sort((x, y) => Number(y.conflict) - Number(x.conflict))));
  const lanes = [...q.lanes].sort((a, b) => a.lane.localeCompare(b.lane)).map(l => group(l, []));
  return {
    waiting: q.drafts.length,
    conflicts: q.drafts.filter(d => d.reason.startsWith('conflict:')).length,
    autonomous: q.lanes.filter(l => l.state === 'autonomous').length,
    onProbation: q.lanes.filter(l => l.state === 'probation').length,
    groups, lanes,
    ...(q.drafts.length === 0 ? { empty: 'Nothing waiting. When an agent on probation tries to write, it shows up here.' } : {}),
  };
}
