// Forge 모듈 입력(Rovo 액션·워크플로 검증기·이벤트 트리거·리졸버) ↔ 유스케이스 변환. Forge SDK는 모른다.
import type { WriteKind, Verdict } from '../domain/probation.ts';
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

export function makeHandlers(svc: ProbationService) {
  return {
    // Rovo 액션 입력: agentId · kind · issueKey(생성이면 projectKey) · body|fieldsJson|transitionId|summary
    async requestWriteAction(input: Record<string, any>) {
      const agentId = need(input.agentId, 'agentId');
      const kind = input.kind as WriteKind;
      if (!KINDS.includes(kind)) throw new Error(`unsupported kind: ${String(input.kind)}`);
      const issueKey = kind === 'create' ? need(input.projectKey, 'projectKey') : need(input.issueKey, 'issueKey');
      const fields = typeof input.fieldsJson === 'string' ? JSON.parse(input.fieldsJson) : input.fields;
      return svc.requestWrite({
        agentId, kind, issueKey, area: kind === 'create' ? issueKey : areaOf(issueKey),
        payload: { body: input.body, fields, transitionId: input.transitionId, transitionName: input.transitionName, summary: input.summary },
      });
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
      async judgeMany(p: { draftIds?: unknown; verdict?: string }) {
        const verdict = verdictOf(p.verdict);
        if (!Array.isArray(p.draftIds) || p.draftIds.some(x => typeof x !== 'string')) throw new Error('missing draftIds');
        return svc.judgeMany(p.draftIds as string[], verdict);
      },
      judgeDraft(p: { draftId?: string; verdict?: string }) {
        if (p.verdict !== 'approved' && p.verdict !== 'rejected') return Promise.reject(new Error(`bad verdict: ${p.verdict}`));
        return svc.judgeDraft(need(p.draftId, 'draftId'), p.verdict as Verdict);
      },
    },
  };
}
