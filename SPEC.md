# SPEC — Agent Probation (Codegeist 2026, Atlassian Forge)

## 목적
Jira에 새로 연결된 AI 에이전트의 쓰기를 처음에는 전부 **초안(draft)** 으로 붙잡고, 사람이 승인한 기록이 쌓이면
**(에이전트 × 쓰기 종류 × 결정 영역)** 칸마다 따로 자동 반영(autonomous)으로 풀어 준다.
서 있는 결정(standing decision)과 충돌하거나 사람이 거절하면 그 칸만 다시 수습(probation)으로 돌아간다.
권한을 미리 정하는 대신, 실제 기록으로 자율을 번다.

## 유비쿼터스 언어 (코드 이름과 1:1)
| 말 | 코드 | 뜻 |
|---|---|---|
| 에이전트 | `agentId` | 쓰기를 요청한 에이전트 신원(Forge 앱 MCP 도구 호출자·Rovo 에이전트 id) |
| 쓰기 종류 | `WriteKind` | `comment` · `field_edit` · `transition` · `create` |
| 결정 영역 | `area` | 결정이 서 있는 범위 — Jira 프로젝트 키(예: `PAY`) |
| 칸 | `Lane` = `agentId/kind/area` | 수습·자율 상태를 따로 갖는 최소 단위 |
| 수습 | `probation` | 칸의 모든 쓰기는 초안 — 사람 승인 뒤에만 반영 |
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
5. 출발값: 운영 로그 상위 차단 종류(E8 — 2,373건 중 상위 5종 61%)에 해당하는 위험 종류는 `minLowerBound`를 높게(0.95) 시작할 수 있다 — 정책은 종류별로 덮어쓴다.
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
