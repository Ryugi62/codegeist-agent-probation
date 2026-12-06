# SPEC — Agent Probation (Codegeist 2026, Atlassian Forge)

## 목적
Jira에 새로 연결된 AI 에이전트의 쓰기를 처음에는 전부 **초안(draft)** 으로 붙잡고(예외: 표본 검토 정책 종류는 거절 전까지 N건 중 1건꼴 — D13 절), 사람이 승인한 기록이 쌓이면
**(에이전트 계정 × 쓰기 종류 × 결정 영역)** 칸마다 따로 자동 반영(autonomous)으로 풀어 준다.
서 있는 결정(standing decision)과 충돌하거나 사람이 거절하면 그 칸만 다시 수습(probation)으로 돌아간다.
권한을 미리 정하는 대신, 실제 기록으로 자율을 번다.

## 유비쿼터스 언어 (코드 이름과 1:1)
| 말 | 코드 | 뜻 |
|---|---|---|
| 에이전트 | `agentId` | 쓰기를 부른 **계정** — Forge가 넘기는 호출 문맥 accountId(액션 입력 아님). 에이전트마다 따로 기록하려면 에이전트마다 전용(서비스) 계정을 쓴다 |
| 쓰기 종류 | `WriteKind` | `comment` · `field_edit` · `transition` · `create` |
| 결정 영역 | `area` | 결정이 서 있는 범위 — Jira 프로젝트 키(예: `PAY`) |
| 칸 | `Lane` = `agentId/kind/area` | 수습·자율 상태를 따로 갖는 최소 단위 |
| 수습 | `probation` | 칸의 모든 쓰기는 초안 — 사람 승인 뒤에만 반영(표본 검토 `spotCheckEvery` 종류만 거절·되돌림 0인 동안 N건 중 1건꼴 초안) |
| 자율 | `autonomous` | 칸의 쓰기를 즉시 반영 |
| 초안 | `Draft` | 붙잡힌 쓰기 1건(승인/거절 대기) |
| 판정 | `Verdict` | 사람이 초안에 내린 `approved` / `rejected` |
| 서 있는 결정 | `StandingDecision` | 영역에서 유효한 결정(예: 「Won't Fix 이슈 재오픈 금지」) — 충돌 판정의 기준 |
| 풀림 기준 | `ReleasePolicy` | 승인률 Wilson 하한 ≥ `minLowerBound` ∧ 판정 수 ≥ `minVerdicts` |
| 되돌림 | `revoke` | 자율 칸을 수습으로 되돌림(충돌·거절·관리자) |

## 성공 조건 (숫자)
1. 풀림: 기본 정책(z=1.96, 하한 0.85, 최소 20건)에서 연속 승인 22건이면 자율, 21건이면 수습. (Wilson 하한 n/(n+z²): 21→0.845, 22→0.851)
2. 수습 중 거절은 기록으로 남고 풀림을 늦춘다: 승인 32·거절 1(33건)은 수습, 승인 33·거절 1(34건)에서 자율 — 시험 고정. 위험 종류 하한 0.95면 연속 승인 73건이 필요.
3. 충돌: 자율 칸이라도 서 있는 결정과 충돌하는 쓰기는 반영되지 않고 초안이 되며, 칸은 수습으로 돌아가고 판정 기록은 0부터 다시 쌓는다. 자율 칸의 사후 거절도 같다(되돌림 = 기록 초기화).
4. 격리: 한 칸의 상태 변화가 다른 칸(같은 에이전트 다른 종류, 다른 영역, 다른 에이전트)에 영향 0.
5. 출발값: 정책은 종류별로 덮어쓴다 — 위험 종류는 `minLowerBound`를 높게(0.95) 시작할 수 있다. 근거는 공개 Jira 재생(종류별 되돌림률 차이: 우선순위 낮춤 4.7%·담당 해제 7.9%·자동 종료 99.8% — 단 자동 종료는 394건이 한 사람의 하루 일괄 정책 롤백이고 개별 되돌림률은 2.5%)이며, 개인 로그 2,373건(상위 5종 61%)은 「종류별 칸」의 설계 동기일 뿐 근거가 아니다(D17).
6. 도메인 시험 ≥15개 통과, 도메인 코드는 Forge·Jira·I/O import 0.

## Given / When / Then
- G 새 칸 / W 에이전트 댓글 쓰기 요청 / T `draft`, 사유 `probation`.
- G 승인 22건 쌓인 칸 / W 쓰기 요청 / T `apply`.
- G 자율 칸 / W 서 있는 결정과 충돌하는 쓰기 요청 / T `draft`, 사유 `conflict:<결정 id>`, 칸 수습 복귀·기록 초기화.
- G 자율 칸 / W 사람이 이미 반영된 쓰기를 거절(사후 신고) / T 칸 수습 복귀.
- G `bot-a/comment/PAY` 자율 / W `bot-a/transition/PAY` 요청 / T `draft`.
- G 초안 / W 승인 / T 반영 명령 1건 + 판정 기록 +1.

## 집행 지점 (정직한 범위)
- 막을 수 있는 곳: ① 이 앱이 제공하는 Forge MCP 쓰기 도구(Rovo·제3자 에이전트가 이 도구로 쓸 때) ② Jira 워크플로 검증기(전환을 사람 손이 아닌 에이전트 계정이 할 때).
- 못 막는 곳: 에이전트가 자체 REST 토큰으로 직접 쓰는 경로 — 앱은 사후 감지(이벤트 트리거)로 칸을 수습으로 돌릴 뿐. 영상·설명에 이 한계를 적는다.

## 비목표
- 모델 학습·LLM 판정(충돌 판정은 규칙 대조). 결제·Marketplace 등록. 다중 사이트 데이터 공유.

## 구조 (Clean Architecture)
`src/domain/` ← `src/application/` ← `src/adapters/`(Forge resolver·MCP·storage) ← `src/infrastructure/`(manifest). 역방향 import 금지.

## 관문 2 — application 계층 + Forge 어댑터 (2026-12-03)
목적: 도메인 판정을 실제 쓰기 흐름에 꽂는다. 계정 없이 끝낼 수 있는 몫(시험·manifest)까지, 설치는 개발자 계정 뒤.
| 말 | 코드 | 뜻 |
|---|---|---|
| 쓰기 요청 | `requestWrite` | 에이전트 쓰기 1건 → 대상 상태 조회 → 판정 → 반영(`applied`) 또는 초안 저장(`drafted`) |
| 초안 판정 | `judgeDraft` | 사람이 초안을 승인(반영+기록)·거절(기록만) |
| 사후 거절 | `rejectApplied` | 이미 반영된 자율 쓰기를 사람이 거절 → 칸 되돌림 |
| 바깥 쓰기 감지 | `reportOutsideWrite` | 앱을 거치지 않은 에이전트 쓰기(자체 REST)를 이벤트로 감지 → 칸 되돌림(사후, 막지는 못함) |
| 전환 검증 | `validateTransition` | 워크플로 검증기 — 에이전트 계정의 전환이 수습 칸이면 막고 초안으로 |
| 판정 기록 | `AuditEntry` | 모든 판정 1줄(시각·칸·결과·사유) — 실측 표의 원자료 |
성공 조건(숫자):
1. application 시험 ≥10, 어댑터 계약 시험 ≥6, 구조 시험(역방향 import 0, domain·application의 `@forge` import 0) ≥1 — 전부 통과, 기존 도메인 18 유지.
2. 수습 칸 쓰기 1건 → Jira 쓰기 호출 0 · 초안 1 · 판정 기록 1. 승인 → Jira 쓰기 호출 정확히 1.
3. 자율 칸 충돌 쓰기 → Jira 쓰기 0 · 초안 1 · 칸 기록 0으로.
4. 사람 계정(에이전트 목록에 없는 계정)의 전환은 검증기가 항상 통과(사람 업무를 막지 않는다).
5. REST 경로: 댓글 `POST /rest/api/3/issue/{key}/comment`(ADF) · 필드 `PUT /rest/api/3/issue/{key}` · 전환 `POST …/transitions` · 생성 `POST /rest/api/3/issue` — 계약 시험 고정. 이슈 키는 `^[A-Z][A-Z0-9_]+-\d+$`만 통과(경로 주입 0).
비목표(이번 관문): Custom UI 승인 화면(다음 관문) · 실사이트 설치(개발자 계정 필요) · 동시 쓰기 잠금(원장 1키 읽고-쓰기 — 한계로 명시).

## 관문 3 — 승인 화면 (Custom UI, 2026-12-04)
목적: 수습 칸에 붙잡힌 초안을 사람이 한 화면에서 보고 승인·거절한다. r5 감점 「초기 전부 초안 → 도입 마찰」을 칸 단위 일괄 승인과 「자율까지 남은 승인 수」로 닫는다. 계정 없이 끝낼 몫(시험·번들·로컬 미리보기)까지.
| 말 | 코드 | 뜻 |
|---|---|---|
| 자율까지 남은 승인 | `approvalsToRelease` | 지금 기록에서 연속 승인 몇 건이면 칸이 자율이 되나(이미 자율이면 0) |
| 칸 현황 | `LaneView` | 칸 1개의 상태·승인·거절·Wilson 하한·남은 승인·되돌림·대기 초안 수 |
| 대기열 | `queue` | 초안 목록 + 칸 현황 + 충돌 결정 원문(화면 1회 호출) |
| 일괄 판정 | `judgeMany` | 같은 칸 초안 여러 건을 한 번에 승인·거절(한 번에 ≤10건, 칸이 섞이면 거부) |
| 화면 모델 | `toScreen` | 대기열 → 화면 문장(영어, 심사자 = Atlassian) — 순수 함수 |
성공 조건(숫자):
1. `approvalsToRelease`: 빈 칸 22 · 승인 21 → 1 · 승인 32·거절 1 → 1 · 자율 칸 0 · 위험 종류(0.95) 빈 칸 73 — 관문 1 성공 조건과 같은 숫자.
2. `judgeMany`: 같은 칸 3건 승인 → Jira 쓰기 3 · 칸 승인 +3 · 감사 줄 `approved` 3 / 11건 또는 칸 섞임 → 쓰기 0으로 거부.
3. 일괄 승인 중 칸이 자율로 풀려도 남은 초안은 사람 판정 그대로 처리(자동 반영으로 건너뛰지 않음 — 사람이 본 것만 기록).
4. `toScreen`: 충돌 초안은 결정 원문을 보여 준다 · 수습 초안은 「N more approvals to autonomy」 · 대기 0이면 빈 상태 문장 · 칸은 대기 많은 순.
5. 화면: 번들 1개(`static/approval/dist/main.js`) · manifest `jira:globalPage` 검증 통과 · 로컬 미리보기(실제 ProbationService + 메모리 포트)에서 승인 클릭 → 대기 수 −1 · 남은 승인 −1을 브라우저로 실측.
UX 검수 1차(3명, 62·63·72 · 막힘 0) 반영 규칙:
- 결정과 부딪히는 초안이 있는 칸이 맨 위, 칸 안에서도 충돌 먼저 · 상단 숫자 = 충돌 수 · 대기 수.
- 덮어쓰기(Override)·일괄 승인은 두 번 눌러야 Jira에 쓴다(첫 누름 = 쓰기 0, 5초 뒤 원래대로).
- 결과 한 줄은 판정한 칸 카드 안(role=status)에 뜨고 화면 안으로 스크롤, 「남은 승인 N」까지 말한다 · 거절이면 「A rejection raises the bar」 · 덮어쓰기면 「Overrode <결정 ID>」.
- 단건 승인·거절은 4초 「Undo」 창 뒤에 쓴다(그동안 쓰기 0) · 두 번 누름 확정은 0.4초 안 연타 무시 · 칸 카드 순서는 판정 사이에 바뀌지 않는다(3차 반영).
- 5차: 판정 직후 0.4초 안의 Undo 탭 무시(두 번 탭 오취소 방지) · 확정 대기는 「Tap again to confirm」 안내와 함께 다시 그려도 유지 · 결과는 칸별 최근 3줄 누적, Undo는 「Undone — … nothing was written」 · 거절 결과에 자율까지 남은 승인 수 전·후 · 화면을 떠나면(pagehide) 대기 판정을 즉시 쓴다 · Given 판정 대기 1건 When 승인을 0.1초 간격 두 번 탭 Then 5.5초 뒤 쓰기 1(test/ui_preview_test.py).
- 칸의 마지막 초안을 판정해도 그 칸 카드는 남아 진행 막대 변화를 보인다 · 판정 뒤 포커스는 다음 초안.
- 전환 초안은 「현재 상태 → 목표 이름」(transitionName 선택 입력) · 390 폭에서 칸 표는 세로 목록(가로 넘침 0).
- 8차(검수 r3 고칠 것 5, 2026-12-06): ① 유지·거절의 대가를 누르기 전에 숫자로 — 칸 현황 `afterReject`(한 건 거절 뒤 남을 승인) → 충돌 행 「Keeping is safe · approvals to go 22 → 33」·거절 대기 「Rejecting… 4 → 15 to autonomy」 ② 일괄 승인은 주 버튼이 되지 않음 · 확정 대기 = 흰 바탕 파란 테두리 + 「Approve 3 now · 4s」 초읽기 + 대상 키(PAY-12 · PAY-15 · PAY-18) ③ 접힌 칸 표 = 화살표 + 「3 lanes · 1 autonomous」 + 호버 ④ 결과 줄 = 왼쪽 파란 막대(회색 상자 아님) + 변화량만(「−1 / +11 to autonomy」) · 판정이 끝나면 지난 「Undone」 줄은 모든 칸에서 지움 ⑤ 충돌 사유 = 「Conflicts with decision WF-1 · See rule」 한 줄(원문은 펼치기) · 확정 안내는 같은 자리 문장을 바꿔 써 행 높이 불변 · 첫 화면 초안 1280×800 ≥3 · 390×844 ≥2 — 시험 test/ui_preview_test.py 「8-」 항목.
- 9차(검수 r4·r5·r6 = 81·82·84, 막힘 0, 수렴 통과 · 공통 지적, 2026-12-06): ① 결과·거절 대기 문구는 부호 대신 남은 승인 앞뒤 숫자 — 「approvals to go 4 → 3」「approvals to go 22 → 33」(「+11 to autonomy」가 좋은 소식처럼 거꾸로 읽힘 3/3) ② 두 번 누름 확정 대기 동안 버튼 폭·가로 위치 불변 — 글자 「Confirm · 4s」, 폭 고정, 확정 테두리는 배치에 영향 없는 윤곽선, 안내 「Confirm overrides WF-1. Can't be undone.」 — 시험 「9-」 항목.
- 10차(검수 r7·r8·r9 = 81·81·81, 막힘 0 · 9차 회귀 3/3, 2026-12-06): 대기(되돌리기 창) 행의 Undo 버튼은 폭 고정 ≥96px·390 가로 스크롤 0, 옆 문장은 줄바꿈 · 충돌 행 대기 문장은 「Keeping…」만(남은 승인 숫자는 위 안내에 한 번) · 확정 대기 폭은 눌림 축소 전 폭(offsetWidth) — 시험 「10-」 항목.
- 11차(검수 r10·r11·r12 = 84·83·82, 막힘 0, 2026-12-06): 사용자가 펼치고 접은 상태(칸 표 「All lanes」·충돌 규칙 원문)는 판정·이슈 링크로 다시 그려도 그대로 — 화면 폭 기본값은 처음 한 번만 · 시험 「11-」 항목.

## UI 수용기준 (승인 화면 — notes/원칙-디자인 체크리스트 10 구체화)
주 화면: mobile(390) — Jira 관리자가 폰·데스크톱 양쪽에서 연다. 1280에서도 정상.
1. 모바일 퍼스트: 390 가로 스크롤 0(칸 표는 세로 목록) · viewport 메타 · 확대 허용.
2. 한 화면 한 질문: 입력 0 · 화면에 채운 주 버튼 1 = 되돌릴 수 있는 맨 위 단건 판정(충돌 행이면 Keep decision) — 되돌릴 수 없는 일괄 승인은 옅은 파랑(UX 8차).
3. 타이포: 본문 16px · 보조 13~14 · 제목 24 굵게 · 12px 미만 없음 · 줄간격 1.5.
4. 여백: 4의 배수 · 카드 사이 24 · 라운드 20 · 좌우 20 · 음수 margin 0(`ux_review.py ds` hard 0·soft 0, 8차).
5. 하단: 일괄 승인 전폭 52px · 모든 버튼 ≥44px · 규칙 펼침 같은 글자 컨트롤 ≥28px(누름 영역 24 미만 0, PC 호버 반응) · 결과 한 줄은 판정한 칸 카드 안, 버튼을 가리지 않는다.
6. 숫자 먼저: 상단 숫자 28px(충돌 수 · 대기 수) · 칸마다 「N more approvals to autonomy」.
7. 근거: 풀림 식(Wilson 0.85·20)은 칸 표 아래 한 줄 보조글.
8. 문구: 결과 = 무엇이 · 어디에 쓰였는지 + 남은 승인 · 오류 = 원인 + 「Try again」.
9. 색·대비: 흰 바탕 + 파랑 #1b64da + 상태(빨강 #d22030·초록 #0a7f4f) · 글자 ≥4.5:1 · 포커스 링 3px 파랑.
10. 의존: 외부 폰트·CDN 0(시스템 글꼴, esbuild 단일 번들) · 저장 중 aria-busy · 불러오기 실패 화면.

비목표(관문 3): 실사이트 설치(계정 뒤) · 결정(StandingDecision) 편집 화면 · 다국어.

## 관문 4-선행 — 승인자 권한·에이전트 등록 (2026-12-06, 증거표 독립 판정 D6·D8)
- D6 승인자 권한: 앱은 asApp으로 Jira에 쓰므로, 승인·거절(judgeDraft·judgeMany)은 **누른 사람 신분(asUser)으로 그 영역 `EDIT_ISSUES` 권한**이 있을 때만 받는다. 호출자 accountId가 없으면 거부. 일괄 승인은 초안마다 같은 검사.
  - G 초안(PAY) / W PAY 권한 없는 사람이 승인 / T 거부(`not allowed`) · Jira 쓰기 0. W PAY 권한자 승인 / T 쓰기 1.
- D8 에이전트 등록: 관리자 화면 리졸버 `registerAgent`(Jira `ADMINISTER` 권한자만)·`listAgents`. 같은 id 재등록은 1번으로.
  - G 미등록 계정 bot-new / W 워크플로 전환 / T 통과(사람 취급). W 관리자가 bot-new 등록 후 전환 / T 수습으로 막힘.
- D11 결정 등록(레드팀 ③ⓒ, 2026-12-06): 관리자 리졸버 `registerDecision`·`removeDecision`(`ADMINISTER`만)·`listDecisions`, 키 `decisions:<area>`(충돌 판정이 읽는 곳과 같음). 입력 검증 = 종류 4개 안·조건 문자열 값 ≥1·규칙 문구 필수, 같은 id는 덮어쓰기.
  - G 자율 칸(bot-a×transition×PAY 승인 200) · 상태 Won't Fix / W 관리자가 WF-1 등록 후 전환 요청 / T 초안 `conflict:WF-1` · Jira 쓰기 0 · 칸 승인 0·회수 1. 대조: 등록 없으면 같은 요청은 반영.
- ~~남은 한계(D7)~~ → 관문 4-선행 b에서 닫음.

## 관문 4-선행 b — 칸 신원은 호출 문맥에서 (2026-12-06, 증거표 독립 판정 D7)
근거: Forge rovo-action 문서 원문 「Your app should never rely on values passed as inputs to perform critical checks like authorization. If you need a user's `accountId` read it from the `context`.」(https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/, 2026-08-03 수정본, 12/06 열람).
- 칸 키의 에이전트 = **핸들러 두 번째 인자(context)의 accountId**(`context.accountId`, 없으면 `context.principal.accountId`). 액션 입력 `agentId`는 manifest에서 뺀다.
- 입력에 `agentId`가 와도 호출자와 다르면 거부(`does not match caller`) — 입력값으로 남의 자율 칸을 쓰는 길 0.
- 칸 주인 계정은 자기 초안을 판정하지 못한다(`cannot judge own draft`) — 사람이 Rovo로 부린 쓰기를 그 사람이 스스로 22번 승인해 자율을 푸는 길 0(재판정 우회로 2).
- Forge 진입점 `requestWriteFromForge(payload, context)` — 신원은 두 번째 인자에서만, payload 안 `context`·`principal`·`agentId`는 칸 키에 안 쓴다.
- 호출자 신원이 없으면 거부(`no caller identity`) — 이름 없는 쓰기 0.
- 집행 지점 ①을 manifest에 실재시킨다: `rovo:mcp` 모듈(Preview)이 `request-write` 액션을 도구로 노출 → Rovo Studio 맞춤 에이전트·MCP 호환 제3자 클라이언트(Preview)의 쓰기도 이 액션으로만 들어온다. 그 경로의 문맥에 accountId가 실리는지는 D1 뒤 실측 — 안 실리면 쓰기는 거부되고(안전 쪽) 이 주장은 「Rovo 액션 경로」로 줄인다.
  - G bot-a 칸 자율(승인 22) / W bot-b 문맥으로 입력 agentId=bot-a / T 거부 · Jira 쓰기 0 · 초안 0.
  - G 같은 상태 / W bot-b 문맥, agentId 입력 없음 / T 칸 bot-b/comment/PAY 수습 → 초안 1.
  - G 문맥 accountId 없음 / W 요청 / T 거부.
  - G bot-b 초안 / W bot-b가 승인·일괄 승인 / T 거부 · 쓰기 0. W 다른 승인자 / T 쓰기 1.
  - G payload에 context·principal=bot-a / W 두 번째 인자 없음 / T 거부. W 두 번째 인자 bot-b / T 칸 bot-b.
  - G manifest / W 공식 검증기 / T valid · action inputs에 agentId 없음 · rovo:mcp tools ∋ request-write.
- 남은 한계(정직): 문맥 accountId는 「에이전트를 부린 계정」이다 — 사람이 Rovo 에이전트로 쓰면 그 사람 칸, 에이전트 전용 계정(서비스 계정)이면 그 계정 칸. 문서에 호출 에이전트 key는 실리지 않는다(같은 페이지 null) → 칸은 **계정 단위**. 같은 계정에 붙은 여러 에이전트·MCP 클라이언트는 그 계정의 자율을 함께 쓴다(재판정 우회로 1 — 막지 못함, 전용 계정 권장으로 운영). 실사이트 문맥 필드 경로는 D1(계정) 뒤 실측.

## D13·D17 — 단순 기준선 대비 가치 · 표본 검토 (2026-12-06, 레드팀 ②⑦)
- 기준선: 워크플로 조건으로 봇의 close 한 종류만 금지 = 검토 0·되돌림 404/713(56.7%) 정지 — 단 어느 종류가 나빠질지 미리 알아야 한다.
- 가치 문장: 종류별 칸은 기준선보다 **245건 더** 멈춘다. 91.0%를 단독 헤드라인으로 쓰지 않는다.
- 가치 문장(독립 재판정 J-D13 반영): 검토 4,090건 대 0건 — 더 막은 1건당 검토 16.7건(close 405 검토를 빼지 않는다).
- 표본 검토 `ReleasePolicy.spotCheckEvery = N`: 수습 칸에서 첫 건은 항상 초안, 이후 난수 < 1/N이면 초안(난수 없으면 N건마다 — 재생용), 나머지는 반영(사유 `spot-check`). 충돌은 언제나 초안. 거절·되돌림이 1건이라도 있는 칸은 전부 검토. 풀림은 검토된 판정 22건 뒤. 사람은 `rejectApplied` 리졸버(프로젝트 편집 권한·칸 주인 아님·그 영역 이슈 키·있는 칸만)로 반영된 쓰기를 거절로 기록한다.
- 설치 기본값 `RECOMMENDED_POLICIES`: comment만 1/5, field_edit·transition·create는 전부 검토. 재생: 필드 수정까지 1/5로 해도 이 봇은 초반 거절로 전부 검토로 돌아가 검토 1건만 줄었다(4,089 대 4,090). 댓글 저위험은 설계 가정(이 봇은 댓글 0건).
- 2,373건(개인 코딩 에이전트 로그)은 「종류별 칸」의 설계 동기일 뿐 기본값 근거가 아니다. Won't Fix 재오픈 4,748건 중 고쳐짐 27%·다시 Won't Fix 55%.
- 시험: `test/d13-baseline.test.ts` 11건 · `test/d13-review.test.ts` 6건(빨강 영수증 `.scratch/codegeist-d13/red-receipt*.txt`).
