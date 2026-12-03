// Forge Custom UI 진입점 — 리졸버(queue·judgeDraft·judgeMany)를 bridge invoke로 부른다.
import { invoke, router } from '@forge/bridge';
import type { Screen } from '../../../src/adapters/approvalView.ts';
import { mount } from './ui.ts';

mount(document.getElementById('root')!, {
  screen: () => invoke<Screen>('queue'),
  judge: (draftId, verdict) => invoke('judgeDraft', { draftId, verdict }),
  judgeMany: (draftIds, verdict) => invoke('judgeMany', { draftIds, verdict }),
  openIssue: (issueKey) => { void router.open(`/browse/${issueKey}`); },
});
