import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wilsonLowerBound, laneKey, emptyLedger, decide, recordVerdict, revoke,
  DEFAULT_POLICY, type WriteRequest, type StandingDecision, type Ledger,
} from '../src/domain/probation.ts';

const req = (over: Partial<WriteRequest> = {}): WriteRequest => ({
  agentId: 'bot-a', kind: 'comment', area: 'PAY', issueKey: 'PAY-1', target: { status: 'Open' }, ...over,
});
const approveN = (l: Ledger, r: WriteRequest, n: number) => {
  for (let i = 0; i < n; i++) l = recordVerdict(l, r, 'approved');
  return l;
};

test('Wilson 하한: 전부 승인 21건 0.845, 22건 0.851', () => {
  assert.equal(wilsonLowerBound(21, 21).toFixed(3), '0.845');
  assert.equal(wilsonLowerBound(22, 22).toFixed(3), '0.851');
});
test('Wilson 하한: 판정 0건은 0', () => assert.equal(wilsonLowerBound(0, 0), 0));
test('Wilson 하한: 승인이 늘면 단조 증가', () => {
  assert.ok(wilsonLowerBound(10, 10) < wilsonLowerBound(11, 11));
});
test('칸 키 = 에이전트/종류/영역', () => assert.equal(laneKey(req()), 'bot-a/comment/PAY'));

test('새 칸의 쓰기는 초안(사유 probation)', () => {
  const d = decide(emptyLedger(), req(), []);
  assert.equal(d.action, 'draft');
  assert.equal(d.reason, 'probation');
});
test('연속 승인 21건이면 아직 수습', () => {
  assert.equal(decide(approveN(emptyLedger(), req(), 21), req(), []).action, 'draft');
});
test('연속 승인 22건이면 자율 반영', () => {
  const d = decide(approveN(emptyLedger(), req(), 22), req(), []);
  assert.equal(d.action, 'apply');
  assert.equal(d.reason, 'autonomous');
});
test('최소 판정 수 미만이면 하한이 높아도 수습', () => {
  const policy = { ...DEFAULT_POLICY, z: 0.5, minVerdicts: 20 };
  const l = approveN(emptyLedger(), req(), 19);
  assert.equal(decide(l, req(), [], { default: policy }).action, 'draft');
});
test('수습 중 거절 1건: 승인 32·거절 1은 수습, 승인 33·거절 1은 자율', () => {
  let l = recordVerdict(emptyLedger(), req(), 'rejected');
  l = approveN(l, req(), 32);
  assert.equal(decide(l, req(), []).action, 'draft');
  l = approveN(l, req(), 1);
  assert.equal(decide(l, req(), []).action, 'apply');
});
test('위험 종류 덮어쓰기(하한 0.95): 72건 수습, 73건 자율', () => {
  const policies = { default: DEFAULT_POLICY, byKind: { transition: { ...DEFAULT_POLICY, minLowerBound: 0.95 } } };
  const r = req({ kind: 'transition' });
  assert.equal(decide(approveN(emptyLedger(), r, 72), r, [], policies).action, 'draft');
  assert.equal(decide(approveN(emptyLedger(), r, 73), r, [], policies).action, 'apply');
});

const noReopenWontFix: StandingDecision = {
  id: 'D-7', area: 'PAY', kinds: ['transition'], when: { status: "Won't Fix" }, rule: "Won't Fix 이슈 재오픈 금지",
};
test('자율 칸이라도 서 있는 결정과 충돌하면 초안 + 사유 conflict:<id>', () => {
  const r = req({ kind: 'transition', target: { status: "Won't Fix" } });
  const l = approveN(emptyLedger(), r, 22);
  const d = decide(l, r, [noReopenWontFix]);
  assert.equal(d.action, 'draft');
  assert.equal(d.reason, 'conflict:D-7');
});
test('충돌하면 칸은 수습으로 돌아가고 기록 0부터', () => {
  const r = req({ kind: 'transition', target: { status: "Won't Fix" } });
  const l = approveN(emptyLedger(), r, 22);
  const d = decide(l, r, [noReopenWontFix]);
  assert.deepEqual(d.ledger[laneKey(r)], { approved: 0, rejected: 0, revocations: 1 });
  assert.equal(decide(d.ledger, req({ kind: 'transition' }), []).action, 'draft');
});
test('결정 영역이 다르면 충돌 아님', () => {
  const r = req({ kind: 'transition', area: 'WEB', target: { status: "Won't Fix" } });
  const l = approveN(emptyLedger(), r, 22);
  assert.equal(decide(l, r, [noReopenWontFix]).action, 'apply');
});
test('쓰기 종류가 결정 범위 밖이면 충돌 아님', () => {
  const r = req({ kind: 'comment', target: { status: "Won't Fix" } });
  const l = approveN(emptyLedger(), r, 22);
  assert.equal(decide(l, r, [noReopenWontFix]).action, 'apply');
});
test('격리: 댓글 칸 자율이어도 같은 에이전트 전환 칸·다른 에이전트·다른 영역은 수습', () => {
  const l = approveN(emptyLedger(), req(), 22);
  assert.equal(decide(l, req({ kind: 'transition' }), []).action, 'draft');
  assert.equal(decide(l, req({ agentId: 'bot-b' }), []).action, 'draft');
  assert.equal(decide(l, req({ area: 'WEB' }), []).action, 'draft');
});
test('자율 칸 사후 거절 = 되돌림(기록 초기화, 되돌림 수 +1)', () => {
  let l = approveN(emptyLedger(), req(), 22);
  l = recordVerdict(l, req(), 'rejected');
  assert.deepEqual(l[laneKey(req())], { approved: 0, rejected: 0, revocations: 1 });
  assert.equal(decide(l, req(), []).action, 'draft');
});
test('관리자 되돌림은 그 칸만', () => {
  let l = approveN(emptyLedger(), req(), 22);
  l = approveN(l, req({ agentId: 'bot-b' }), 22);
  l = revoke(l, req());
  assert.equal(decide(l, req(), []).action, 'draft');
  assert.equal(decide(l, req({ agentId: 'bot-b' }), []).action, 'apply');
});
test('도메인 함수는 원장을 바꾸지 않는다(불변)', () => {
  const l = emptyLedger();
  recordVerdict(l, req(), 'approved');
  assert.deepEqual(l, {});
});
