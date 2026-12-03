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
