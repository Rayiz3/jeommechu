# JMC 설계 문서

> 상태: 초안 (마지막 갱신 2026-12-19: MIT 라이선스(13장). 2026-12-16: 지점 별칭(3장, 7.2, 9장). 2026-12-15: 지도 수집을 결과 수에 따라 영역 분할로(2장), 파일 불러오기를 `add_places` 도구로(7.2, 9장), 별점만 있는 후기 답장은 LLM 없이 처리(6.1), 3장·8.2절의 낡은 서술 정리. 2026-12-14: 사람에게 보이는 문구를 `src/messages/`로(5.6), Slack 긴 답 나눠 보내기(6.5), 주말 알림 없음 명시(5.1), Slack 앱 만들기 링크(5.5), Docker 없이 터미널 실행과 `--env` 옵션(9.1, 11.4), Slack 매니페스트에 `channels:read`·`groups:read` 추가(5.5), 카카오 API 단계별 확인 스크립트(14.1), 기술 스택을 구현에 맞춤(express 유지, `@clack/prompts`·pino 도입, 11.1), 8.4·12.3·14.1의 낡은 서술 정리. 2026-12-13: 따로 먹은 곳 답장 처리와 맥락별 도구 목록(5.1, 6.4), 개인별 쿨타임과 불참 보고(4.8), 시뮬레이터(4.10), 대화형 첫 설정(9.1), 백업·복원과 지점 내보내기·불러오기·영구 삭제(9.2), CLI 원격 모드(9.1), 'Slack으로 로그인'과 OAuth 앱 허용 목록(8.3), 범위 제외 3건, 신원 확인과 신뢰 경계(8.3) 명시, Slack 알림 시각과 후기 답장 처리(5.1, 5.2, 10), 팀원별 피드백 요청(8.2), OAuth 커넥터(8.3), Docker 배포, 원격 프록시 재연결, 운영 형태(11.4) 명시, 2단계 LLM 파싱, Ollama 네이티브 연동, 키 관리(`jmc config`), 개인 토큰, MCP(stdio·원격) 구현)
> 이름: **JMC** (점심 메뉴 추천 / 저녁 메뉴 추천의 중의적 표현) · CLI `jmc`

점심 메뉴를 추천하는 셀프호스팅 오픈소스 도구. 팀 단위로 Slack 알림과 피드백을 주고받고, Claude나 Codex 같은 에이전트에서 MCP로도 쓸 수 있다.

---

## 1. 목표와 범위

### 목표

- 사용자(팀)가 사는 지역 주변의 지점을 대상으로, 여러 요소를 종합한 **확률 기반** 추천을 매번 다르게 제공한다.
- 지점은 지도 API로 수집하거나 사용자가 직접 입력한다.
- Slack으로 점심 추천 알림과 점심 후 피드백을 주고받는다.
- 팀원 각자의 피드백을 이후 추천에 반영한다.
- 같은 기능을 Slack, MCP(Claude, Codex), CLI에서 일관되게 쓸 수 있다.

### 범위 밖

- 공용 웹사이트나 다중 테넌트 SaaS. 각 팀이 직접 호스팅한다.
- 지도 API가 제공하지 않는 평점이나 리뷰의 크롤링.

---

## 2. 전체 구조

```
                 ┌────────────────── JMC 서버 (상주) ──────────────────┐
 Slack ─────────▶│ Slack 어댑터 ─┬─ 버튼 핸들러 ───────────┐           │
 (Socket Mode)   │               └─ 내장 LLM 파서 ─────────┤           │
                 │                                         ▼           │
 Claude/Codex ──▶│ MCP 어댑터 (stdio 프록시 / Streamable HTTP) ─▶ 도구 레지스트리 │
                 │                                         ▲           │
 터미널 ────────▶│ CLI 어댑터 ─────────────────────────────┘           │
                 │                                                     │
                 │   core 추천 엔진 · SQLite · 스케줄러 · 지도 API 클라이언트 │
                 └─────────────────────────────────────────────────────┘
```

- **core**: 추천 알고리즘과 저장소. 추천 함수는 순수 함수로 둔다.
  `recommend(state, context, rng_seed) → [후보, 확률, 근거]`
- **도구 레지스트리**: 모든 기능의 단일 정의. 어댑터는 이걸 각자의 형식으로 노출하는 얇은 변환 계층이다.
- **Slack 어댑터**: Bolt + Socket Mode. 공개 URL 없이 동작한다.
- **MCP 어댑터**: 같은 도구 레지스트리를 MCP 도구로 노출한다.
- **CLI**: 도구와 1:1인 명령 + 운영 전용 명령.
- **스케줄러**: 팀별 점심 알림과 피드백 요청. 추천은 **발송 시각에** 계산한다(Slack 예약 메시지를 쓰지 않는다).

### 지도 API

- **카카오 로컬 API를 기본으로 한다.** 카테고리 검색(음식점 FD6)과 반경 검색이 되고, `category_name`(예: 음식점 > 한식 > 국밥)으로 장르를 자동 분류할 수 있다.
- 한 조회로 받을 수 있는 결과는 최대 45건이다(`total_count`가 더 커도). 그래서 반경 크기가 아니라 **결과 수**를 기준으로 나눈다. 원을 덮는 사각형 하나를 먼저 조회하고, 45건을 넘는 영역만 4등분해 다시 조회한다. 마지막에 팀 위치에서의 거리로 반경 밖을 뺀다 (결정 2026-12-15).
- 미리보기 직후의 실제 수집은 같은 서버 프로세스에서 10분 동안 앞선 조회 결과를 다시 쓴다.
- 네이버 지역 검색은 한 번에 받는 결과가 매우 적어 대량 수집에 불리하다.
- 두 API 모두 가격과 평점은 제공하지 않는다. 가격대는 사용자 입력과 피드백으로 채운다.
- 지도 공급자는 플러그인으로 교체할 수 있게 한다.

---

## 3. 데이터 모델 (제안)

| 엔티티             | 주요 필드                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| `team`             | 이름, Slack 채널, 위치(lat/lng), 설정                                                                         |
| `member`           | 팀, Slack user ID(팀 안에서 유일), 역할(admin/member), 개인 설정, `deactivated_at`(팀에서 빠짐)                |
| `place`            | 이름, 별칭[], 장르, 위치, 거리, 가격대, 영업시간, 지도 출처 ID, 메모, `removed_at` |
| `daily_session`    | 팀, 날짜, 제시된 후보(노출 이력), 확정 지점, 확정한 멤버, 상태                                                |
| `visit`            | 팀, 지점, 날짜, 근거(점심 확정/피드백/정정), 출처                                                             |
| `feedback`         | 멤버, 지점, 날짜, 평점, aspects[], 메모, 출처                                                                 |
| `ban`              | 팀 또는 멤버, 지점, `ban_until`                                                                               |
| `feedback_decline` | 멤버, 날짜, 출처. 후기를 거절한 날. 대기 중인 후기는 저장하지 않고 계산한다(8.2절)                           |
| `event`            | 모든 변경의 이벤트 로그: actor, 도구 이름, 입력, 결과, 출처(slack/mcp/cli), 원문 메시지, 파싱 결과            |
| `api_token`        | 멤버, 해시, 만료                                                                                              |
| `confirm_token`    | actor, 대기 중인 작업, 만료                                                                                   |

- 지점 속성에는 사용자가 직접 넣은 값과 지도에서 가져온 값만 저장한다. 비쌈·웨이팅 같은 피드백 태그는 지점에 저장하지 않고, 추천할 때 최근 1년 피드백에서 감쇠 합(`aspectSignals`)으로 계산한다.
- 별칭(`aliases`)은 팀이 부르는 다른 이름이다(지점마다 최대 10개). 이름과 똑같이 검색되므로 CLI, Slack 답장, MCP 어디서나 통한다. 풀에 있는 다른 지점의 이름이나 별칭과 겹치면 붙일 수 없고, 나중에 같은 이름의 지점이 들어오면 실제 이름이 별칭보다 먼저다 (결정 2026-12-16).
- 지점 제거는 **소프트 삭제**(`removed_at`)로 처리한다. 방문 기록과 통계를 보존하기 위해서다.
- 이벤트 로그는 undo, 감사, 파서 재처리의 근거가 된다.

---

## 4. 추천 알고리즘

### 4.1 흐름

```
후보 지점 전체
  │ ① 하드 필터
  │ ② 기본 선호 점수 s_i
  │ ③ 쿨타임 배수 (지점 × 장르)
  │ ④ softmax로 확률 분포
  │ ⑤ 탐험 쿼터 슬롯과 다양성 보정을 넣어 샘플링
  ▼
추천 N개 + 각 추천의 근거
```

### 4.2 하드 필터

- 밴 중인 지점 (`ban_until > now`)
- 제거된 지점
- ~~영업시간 외~~: 하지 않는다 (결정 2026-12-13). `hours`는 참고용 자유 텍스트로만 저장한다.
- 최대 거리 초과, 예산 초과
- 팀원의 비토
- 오늘 이미 보여준 후보 (다시 뽑기 시)

### 4.3 기본 선호 점수

$$s_i = \beta_d f_{dist}(i) + \beta_p f_{price}(i) + \beta_r f_{rating}(i) + \beta_f f_{freq}(i)$$

| 요소 | 정의                                                                                                      |
| ---- | --------------------------------------------------------------------------------------------------------- |
| 거리 | $f = -d / d_0$. 예: $d_0$ = 300m면 300m마다 선호가 e배 감소                                               |
| 가격 | 선호 가격대와의 차이에 대한 페널티                                                                        |
| 평점 | 베이지안 평균 $(\Sigma\text{평점} + m \cdot \text{전체평균}) / (n + m)$. 표본이 적은 지점의 과대평가 방지 |
| 빈도 | $\log(1 + \text{감쇠된 방문수})$. 방문수는 시간에 따라 감쇠(예: 반감기 60일)                              |

### 4.4 쿨타임

**지점 쿨타임.** 방문 직후 바닥값 $m_r$에서 1로 회복한다.

$$C_r(i) = 1 - (1 - m_r)\, e^{-\Delta t / \tau_r}$$

예: $m_r$ = 0.05, $\tau_r$ = 5일이면 어제 간 곳은 거의 안 나오고 2주쯤 지나면 거의 회복된다.

**장르 쿨타임.** 최근 그 장르를 얼마나 먹었는지 누적한다.

$$g = \sum_{\text{해당 장르 방문}} e^{-\Delta t / \tau_g}, \qquad C_g(i) = \frac{1}{1 + \alpha g}$$

### 4.5 확률 분포

$$P(i) \propto e^{s_i / T} \cdot C_r(i) \cdot C_g(i)$$

온도 $T$가 낮으면 고득점 지점에 집중하고, 높으면 무작위에 가까워진다. 사용자 설정 "모험 지수"로 노출한다.

### 4.6 탐험 쿼터

빈도 가중치만 있으면 단골이 계속 단골이 되는 쏠림 루프가 생긴다. 이를 쿼터로 깬다.

- 후보를 **익숙한 풀**(방문 k회 이상)과 **탐험 풀**(k회 미만 또는 신규)로 나눈다.
- 매일 `credit += ε`(예: 0.25). `credit ≥ 1`이면 그날 슬롯 하나를 탐험 풀에서 뽑고 `credit -= 1`.
- 단순 ε-greedy와 달리 쿼터가 정확히 지켜진다.
- 대안: Thompson sampling. 쿼터를 명시적으로 보장해야 하므로 크레딧 방식을 기본으로 한다.

### 4.7 다양성

여러 개를 추천할 때는 비복원 추출을 하고, 하나 뽑을 때마다 같은 장르의 남은 후보에 임시 페널티(예: ×0.3)를 준다.

### 4.8 팀 합산: 평균에서 불만 빼기 (Average without Misery)

- 한 명이라도 개인 점수가 임계값 미만이거나 비토하면 제외한다.
- 남은 후보의 팀 점수 = 팀원 점수 평균 − λ·표준편차.
- **개인별 쿨타임** (결정 2026-12-13): 오늘 참여자마다 자기 점심 기록으로 지점 쿨타임 $C_r$과 장르 쿨타임 $C_g$를 계산하고, 참여자들의 **기하평균**(로그 공간의 평균)을 팀의 쿨타임으로 쓴다. 모두 같이 먹었다면 팀 방문 기준과 같은 값이 된다.
  - 한 사람의 점심 기록 = 그 사람이 빠지지 않은 날의 팀 방문 + 따로 먹은 곳.
  - 빠진 날: 개인 패스(`skip_today`), 다른 팀원이 알려 준 불참("지수님은 오늘 같이 안 먹어요" → `skip_today(member)`), 따로 먹은 곳 보고(`report_visit(member)`), 팀과 다른 지점에 남긴 피드백.
  - 따로 알려 주지 않으면 팀 방문에 같이 간 것으로 본다. Slack 멤버는 처음 버튼을 누를 때 생기므로, 가입일로 판단하면 같이 다닌 사람을 새로 온 사람으로 잘못 볼 수 있기 때문이다.
  - 팀은 가 봤지만 오늘 참여자 중 안 가 본 사람이 있으면 근거에 "지수님은 아직 안 가 봤어요"를 붙인다.
  - 방문 빈도(f_freq), 탐험 풀, "N일 만에 다시 추천" 근거는 팀 방문 기준을 유지한다.

### 4.9 신호의 해석

| 신호                             | 반영                                                     |
| -------------------------------- | -------------------------------------------------------- |
| 방문                             | last_visit, 감쇠 방문수, 장르 누적 g                     |
| 평점                             | 그 멤버의 개인 선호, 지점의 베이지안 평점                |
| 지점 속성 태그 (비쌈, 웨이팅 등) | 추천할 때 계산하는 지점 신호 (공유 사실)                 |
| 추천했지만 선택되지 않음         | 노출 이력만 기록. 가중치에는 반영하지 않거나 아주 약하게 |
| 피드백 무응답                    | 정보 없음. 중립 점수로 채우지 않는다                     |
| 밴                               | 하드 필터                                                |

### 4.10 파라미터 튜닝

τ, α, ε, T 등은 시뮬레이터(`jmc simulate`)로 가상 사용자 60일을 돌려 튜닝한다 (구현 2026-12-13, `src/sim`). 볼 지표는 다음과 같다.

- 같은 지점 재방문 간격 분포
- 장르 연속 횟수
- 커버리지 (풀 중 한 번이라도 추천된 비율)
- 상위 5곳 점유율

시뮬레이션 결과는 기본값의 근거로 문서화한다.

**시뮬레이터 모델** (구현 2026-12-13)

- 가상 팀원마다 숨은 효용이 있다: 지점 공통 품질 + 개인의 장르 선호 + 지점별 잡음 − 거리. 같은 곳을 최근에 먹었으면 효용이 줄어든다(질림, 반감 약 7일).
- 근무일마다 팀원 일부(10%)가 빠지고, 빠진 사람 절반은 풀의 다른 곳에서 따로 먹는다. 실제 추천 엔진(`recommend`, 탐험 크레딧 포함)이 후보 N개를 내고, 팀은 참여자 평균 효용이 높은 후보를 주로(소프트맥스) 고른다. 참여자의 60%가 효용에 잡음을 더한 평점을 남긴다.
- 지표에 더해 만족도(고른 곳의 평균 효용)와 그날 최고 지점의 효용(참고)을 보여 준다.
- `--vary 파라미터=값,값`으로 한 파라미터의 여러 값을 같은 시드로 비교하고, `--runs`로 시드를 바꿔 평균 낸다. `--real-places`는 이 PC 팀의 실제 지점과 팀 알고리즘 설정으로 돌린다. `--report`는 지표와 점심 기록을 HTML로 남긴다.
- 첫 결과(기본값, 가상 지점 25곳, 팀원 4명, 60일, 3회 평균): 재방문 간격 중앙값 약 8일, 상위 5곳 점유율 약 57%, 커버리지 약 99%, 같은 장르 최장 연속 3회. **바로 다음 날 같은 곳에 가는 경우가 실행마다 한 번쯤 생긴다**(어제 간 곳의 쿨타임 배수가 약 0.22라 "거의 안 나온다"보다 약하다). 기본값 조정은 아직 하지 않았다.

---

## 5. Slack 흐름

알림은 두 가지다.

### 5.1 점심 알림과 추천

팀 채널에 카드를 올린다.

- **시각** (결정 2026-12-13): 기본 12:00, 팀 설정 `lunchTime`으로 바꾼다. 근무일에만, 공휴일은 건너뛴다. 근무일은 팀 설정 `workdays`(기본 월~금)이므로 **주말에는 점심 카드도 후기 DM도 자동으로 나가지 않는다**. 요일과 날짜는 서버 시계가 아니라 팀 시간대로 판단하므로 Docker(UTC)·터미널·작업 스케줄러 등 실행 방식과 무관하다. 주말에 관리자가 `/jmc today`·`/jmc feedback`으로 직접 보내는 것만 예외다.

```
🍚 오늘의 점메추 (12:00)
1) OO국밥 · 한식 · 250m · ~9천원   "2주 만에 다시 추천"
2) XX마라탕 · 중식 · 400m · ~1.2만원
3) △△파스타 · 양식 · 600m · ~1.3만원  🆕 탐험 슬롯
[1] [2] [3]   [다시 뽑기]  [오늘 패스]
```

- 후보마다 **추천 근거 한 줄**을 보여준다.
- **확정** (결정 2026-12-13): 팀원 누구든 다음 중 하나로 오늘의 지점을 확정한다. 투표와 마감 시각 자동 확정은 두지 않는다.
  - Slack 카드의 후보 버튼을 누른다.
  - 답변으로 지점을 밝힌다. 예: "오늘은 OO국밥 감", 또는 지점 이름만 "OO국밥". Slack(스레드 답장, 봇 멘션)과 MCP 모두 해당한다.
  - 확정 뒤 다른 팀원이 다른 지점을 확정하면 마지막 확정으로 바꾸고, 카드에 누가 어디로 확정했는지 표시한다.
- **다시 뽑기**: 이미 보여준 후보를 당일 제외하고 다시 샘플링한다. 새 메시지 대신 기존 메시지를 수정한다.
- **자연어 답장**: 카드의 **스레드 답장과 봇 멘션만** 파싱한다. 채널 전체는 보지 않는다.

| 답장 예                             | 처리                                                        |
| ----------------------------------- | ----------------------------------------------------------- |
| "2번", "오늘은 마라탕 감", "OO국밥" | 확정 (`confirm_choice`)                                     |
| "중식 말고 다시"                    | 제약을 걸고 다시 뽑기                                       |
| "지수님은 오늘 같이 안 먹어요", "<@지수> 오늘 휴가" | 그 팀원을 오늘 패스로 (`skip_today(member)`, 누구나) |
| "지수님은 따로 마라탕 먹었대", "저 어제 따로 국밥 갔어요" | 그 사람이 따로 먹은 곳으로 기록 (`report_visit(member)`). 오늘이면 오늘 패스도 함께. 팀 확정으로는 처리하지 않는다. 지점이 분명하지 않으면 규칙은 추측하지 않고 LLM에 넘긴다 |
| "오늘 도시락"                       | 개인 패스                                                   |
| "그냥 김밥천국 가자"                | 목록 밖 지점: 검색해서 매칭하고 확정, 없으면 지점 등록 제안 |

### 5.2 점심 후 피드백

- **시각** (결정 2026-12-13): 기본은 점심 안내 **1시간 30분 뒤**다. 점심 시각을 바꾸면 함께 움직인다. 간격(`feedbackDelayMinutes`, 10분~12시간)이나 고정 시각(`feedbackTime`)으로 바꿀 수 있다. 후기 질문은 점심 안내보다 뒤, 같은 날이어야 한다.
- 팀원별 **DM**으로 보낸다. 채널보다 솔직한 평가를 얻기 쉽다.
- 확정 결과로 미리 채운 질문을 보낸다.

  ```
  오늘 OO국밥 가셨나요?
  [네]  [다른 곳]  [안 먹음/따로]
  → (네) ★1~5   태그: [맛있음] [짰음] [비쌈] [양 많음] [웨이팅]
  ```
- 버튼만으로 끝나게 하고, 자연어 답장도 받는다.
- **후기 질문에 대한 답장은 피드백으로 간주한다** (결정 2026-12-13). 질문을 받은 뒤 DM으로 보낸 글은 그날 그 지점의 피드백으로 저장한다.
  - 글은 그대로 메모(`note`)에 남긴다. LLM이 있으면 평점과 태그를 뽑고, 없으면 간단한 규칙으로 뽑는다("4점", "★★★★", "짰어요", "웨이팅", "양 많았어요" 등).
  - "안 먹었어요", "따로 먹음", "패스"는 피드백 건너뛰기(`decline_feedback`)로 처리한다.
  - 지점 이름만 보내면 실제로 간 곳으로 기록하고 평가 양식을 다시 보낸다. 확정되지 않은 날에는 먼저 어디서 먹었는지 묻는다.
  - 답하고 나면 다음 DM은 평소처럼 처리한다. 질문은 다음 점심 카드가 올라갈 때 조용히 끝난다.
- **독촉하지 않는다.** 피드백은 필수가 아니다. 후기 질문은 하루에 한 번만 보내고, 답하지 않은 팀원에게 다시 보내지 않는다. 관리자의 `/jmc feedback`도 이미 보낸 날에는 다시 보내지 않는다. MCP 안내문도 에이전트가 먼저 후기를 묻거나 재촉하지 않게 한다. pending은 다음 날 점심 알림 때 조용히 만료된다(MCP에서는 최근 3일까지 사용자가 원할 때 남길 수 있다, 8.2절).
- 늦게 온 피드백("어제 거 별로였어")도 날짜를 해석해서 받는다.
- 개인별로 피드백 DM 수신을 끌 수 있다(`feedback_dm` 설정). DM 안의 수신 거부 버튼은 두지 않는다 (결정 2026-12-13).

### 5.3 방문과 평가의 분리

피드백이 필수가 아니므로, 방문 기록을 피드백에만 의존하면 쿨타임이 동작하지 않는다.

| 구분                  | 출처                                                                                                                                | 반영 대상           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 방문 (팀 사실)        | 점심 확정이 방문이 됨. 확정이 없어도 피드백에서 간 곳을 밝히면 방문으로 기록. 피드백에서 누구 한 명이라도 "다른 곳"이라고 하면 정정 | 쿨타임, 방문 빈도   |
| 평가 (개인)           | 피드백                                                                                                                              | 개인 선호 → 팀 합산 |
| 지점 속성 (공유 사실) | 피드백 태그                                                                                                                         | 지점 신호 (계산)    |

**확정도 피드백도 없어 어디 갔는지 알 수 없는 날은 없는 날로 처리한다** (결정 2026-12-13). 방문을 기록하지 않고, 추천 후보를 근거로 방문을 추정하지도 않는다. 쿨타임과 방문 빈도는 그날 갱신되지 않는다.

---

### 5.4 팀원 등록

Slack 채널 하나가 팀 하나다. 관리자가 미리 명단을 만들지 않아도 된다.

1. **채널 연결**: 앱을 설치하고 채널을 팀에 연결한 사람이 admin이 된다. 채널은 한 팀에만 연결된다.
2. **자동 등록**: 채널에서 처음 반응한 사람(버튼, 멘션, 답장)을 그 순간 member로 등록한다. Slack user ID와 표시 이름을 저장하므로 표시 이름이 바뀌어도 같은 사람이다.
3. **기존 멤버와 연결**: CLI나 MCP에서 이름으로만 만든 멤버 중 표시 이름이 같은 사람(공백·대소문자 무시)이 있으면, 등록 전에 본인에게만 보이는 메시지로 묻는다.
   - "네, 같은 사람이에요" → 그 멤버에 Slack 계정을 연결한다. 기록이 이어진다.
   - "아니요" → 새 멤버로 등록한다. 이름이 겹치면 `지수 (2)`처럼 붙인다.
   - 답을 받은 뒤 원래 하려던 동작(버튼 등)을 이어서 실행한다.
4. **관리자 추가**: "@지수 팀원으로 추가해줘"처럼 멘션하면 `add_member(name, slack_user_id)`로 바로 등록하거나, 같은 이름의 미연결 멤버에 연결한다. Slack 어댑터는 LLM에 넘기기 전에 멘션을 `<@U…|표시 이름>`으로 풀어 둔다.
5. **채널을 나가면** 삭제하지 않고 비활성으로 둔다. 기록은 남고 오늘의 참여자와 팀 합산에서 빠진다. 다시 반응하면 자동으로 돌아온다.
6. **MCP와 함께 쓰는 사람**: Slack `/jmc token`으로 받은 토큰은 그 멤버에 묶이므로 따로 등록하지 않는다.

### 5.5 Slack 연결 방식

**봇 모드(Bolt Socket Mode)로 연결한다** (결정 2026-12-13). Incoming Webhook URL은 쓰지 않는다. 웹훅은 채널에 보내기만 할 수 있어서 버튼, 답장, 누가 눌렀는지(Slack user ID)를 받을 수 없기 때문이다.

- 환경변수 두 개: `SLACK_BOT_TOKEN`(`xoxb-…`), `SLACK_APP_TOKEN`(`xapp-…`, `connections:write`). 공개 URL은 필요 없다.
- 앱은 [docs/slack-app-manifest.yaml](slack-app-manifest.yaml)로 만든다. 설정 부담을 줄이려고 매니페스트를 채운 앱 만들기 링크(`https://api.slack.com/apps?new_app=1&manifest_json=<URL 인코딩한 JSON>`)를 README 버튼, `jmc slack app-link [--open]`, `jmc init`의 서버 설정 단계(링크 안내 → 브라우저 열기 → 토큰 입력)에 둔다(결정 2026-12-14). 셀프호스팅은 그대로이고, 팀마다 앱을 만드는 절차만 줄인다. 링크용 매니페스트는 `src/adapters/slack/manifest.ts`에 있고, 테스트가 YAML 파일과 같은지 확인한다. 봇 범위는 `app_mentions:read`, `channels:read`, `groups:read`, `channels:history`, `groups:history`, `im:history`, `im:write`, `chat:write`, `commands`, `users:read`다. `channels:read`·`groups:read`는 팀원이 채널을 나간 것을 감지하는 `member_left_channel` 이벤트에 필요하다(없으면 매니페스트 등록이 거부된다).
- `/jmc connect <팀 이름>`으로 채널을 팀에 연결한다. 새 팀이면 실행한 사람이 관리자, 기존 팀이면 그 팀 관리자만 연결할 수 있다(이름만 있는 관리자는 본인 확인 후 연결).
- `/jmc time`(알림 시각 보기·바꾸기), `/jmc today`(카드 지금 올리기), `/jmc feedback`(후기 질문 지금 보내기, 관리자, 하루 한 번), `/jmc token`(개인 토큰), `/jmc login`(커넥터 로그인 코드), `/jmc help`. 그 밖의 텍스트는 멘션처럼 처리한다.
- 답장 처리 순서: 짧은 답장 규칙(`2번`, 지점 이름, `다시`, `중식 말고 다시`, `패스`) → LLM(설정된 경우) → 안내. 규칙만으로도 점심 흐름은 동작한다.
- 피드백 DM은 별점(라디오)과 태그(체크박스, 최대 10개)를 고른 뒤 *보내기*로 한 번에 저장한다. 확정 지점이 없으면 후보 버튼과 "다른 곳"으로 어디 갔는지 먼저 묻는다. DM에 지점 이름만 보내면 방문으로 기록하고 별점 양식을 다시 보낸다.

### 5.6 메시지 문구

사람에게 보여 주는 문구는 채널과 상관없이 모두 `src/messages/` 폴더에 둔다(결정 2026-12-14). 문구를 고칠 때는 이 폴더만 바꾸고 다시 빌드하면 된다. 코드는 값만 채운다. 파일은 문구가 보이는 곳으로 나눈다.

| 파일        | 문구                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------- |
| `slack.ts`  | Slack: 점심 카드, 피드백 DM, 답장, `/jmc` 도움말                                          |
| `cli.ts`    | 터미널: `jmc --help` 설명, 명령 출력과 오류, `jmc init` 마법사, 설정 키 설명, 시뮬레이터 지표 |
| `tools.ts`  | 도구 결과(CLI·Slack·MCP 공통)와 확인 요청 요약                                            |
| `errors.ts` | 도구·서비스 오류(CLI·Slack·MCP 공통)                                                      |
| `mcp.ts`    | MCP 응답, HTTP 엔드포인트, OAuth 로그인 페이지                                            |
| `common.ts` | 추천 이유, 가격·거리 표기, "(없음)" 같은 공통 문구                                         |

- `src/messages/index.ts` 머리말에 이 표와 편집 방법이 있다.
- 값을 넣어야 하는 문구는 함수로 둔다. Slack에서는 지점·사람 이름을 호출하는 쪽에서 이스케이프한 뒤 넘긴다.
- 여기 두지 않는 것:
  - 장르·태그 이름(`src/domain/genres.ts`, `aspects.ts`): 입력을 해석하는 별칭과 한 표에 있어야 해서
  - LLM이 읽는 글(프롬프트, 도구 설명, MCP 안내문): 사람이 아니라 모델에게 주는 지시라서
  - 답장에서 알아듣는 말(`src/llm/rules.ts`의 "패스", "2번" 등)
  - Slack 앱 매니페스트(`docs/slack-app-manifest.yaml`)와 서버 로그

## 6. 자연어 처리 (Slack 내장 LLM)

### 6.1 원칙: LLM은 번역만, 연산은 코드가

```
Slack 메시지
  → [LLM] 도구 호출 (구조화된 이벤트)
  → [코드] 검증: 지점 ID 존재 여부, 값 범위
  → [코드] 도구 handler 실행 (고정 규칙)
  → [코드] 응답
```

- LLM이 정하는 것은 "어떤 도구, 어떤 지점, 어떤 측면, 긍정/부정"까지다.
- 후기 질문에 별점만 답한 메시지("4점", "★★★★")는 LLM 없이 저장한다. 다른 말이 하나라도 붙으면 LLM이 읽는다 (결정 2026-12-15).
- 측면별 연산은 코드의 **고정 매핑 표**로 처리한다. 결과가 재현 가능하고 모델을 바꿔도 동작이 같다.
- 한 메시지에 여러 의도가 섞일 수 있으므로 여러 도구 호출을 허용한다.
- 의도 분류와 내용 추출은 기본적으로 **한 번의 LLM 호출**(tool use)로 처리한다.
- **2단계 파싱**(작은 로컬 모델용): ① 라우팅: 맥락에 노출된 도구 이름 중 최대 3개를 고른다. 출력은 도구 이름 enum으로 제한한 JSON이다. 맞는 도구가 없으면 되물을 한 문장을 받는다. ② 추출: 고른 도구마다 그 도구의 입력 스키마 하나만 주고 JSON으로 채운다. 두 단계 모두 스키마로 출력을 강제한다.
- `llm.two_stage`(`auto|on|off`, 기본 `auto`)로 고른다. `auto`는 Ollama에서만 2단계를 쓴다.
- 1단계든 2단계든 결과는 도구 호출 목록이고, 검증과 실행은 레지스트리가 한다.

### 6.2 측면 분류와 연산

aspect는 고정 enum이다: `taste`, `price`, `portion`, `wait`, `distance`, `ambience`, `hygiene`. 자유 텍스트는 `note`에만 남긴다.

| 측면            | 연산                                                   |
| --------------- | ------------------------------------------------------ |
| taste           | 지점 평점(베이지안), 개인 선호 갱신                    |
| price "비쌌다"  | 지점의 가격 **추정치** 갱신. 사용자 선호를 바꾸지 않음 |
| wait            | 지점 대기 추정치 갱신 (요일·시간대별 가능)             |
| distance "멀다" | 지점 거리 보정 또는 개인 거리 민감도 β_d 소폭 조정     |
| portion         | 지점 속성 갱신                                         |

### 6.3 지점 식별

LLM이 혼자 지점을 맞히게 하지 않는다. 맥락을 프롬프트에 넣는다.

- 오늘과 어제의 추천 목록
- 이 사용자와 팀의 최근 방문 5~10개
- 원문 키워드로 퍼지 매칭한 상위 후보

LLM은 후보 중에서 고르기만 하고, 확신이 없으면 null을 반환한다. 그러면 코드가 버튼으로 되묻는다.

### 6.4 맥락별 도구 노출

| 맥락              | 노출 도구                                                          |
| ----------------- | ------------------------------------------------------------------ |
| 점심 카드 스레드  | confirm_choice, reroll_today, skip_today, report_visit, search_places, add_place, get_today |
| 피드백 DM         | report_visit, skip_today, submit_feedback, decline_feedback, get_pending_feedback, search_places, undo, get_today, get_history, get_settings, update_settings |
| 봇 멘션 / 일반 DM | 권한 내 전체                                                       |

### 6.5 안전장치

- 원문과 파싱 결과를 이벤트 로그에 함께 저장한다.
- 가벼운 변경(평점 등)은 즉시 반영하고 "반영했어요 (되돌리기)" 버튼을 단다.
- 영향이 큰 변경(밴, 제거, 팀 설정)은 2단계 확인을 거친다.
- "아니 그거 말고 순대국집" 같은 정정은 undo 후 재적용으로 처리한다.
- 긴 답(지점 목록 등)은 Slack 섹션 한도(3000자)에 맞춰 여러 블록으로 나눠 보낸다. 그래도 Slack이 블록을 거부하면 줄인 일반 텍스트로 다시 보내, 사용자가 무응답을 겪지 않게 한다.

---

## 7. 도구 레지스트리

### 7.1 정의 방식

모든 기능을 도구 하나로 한 번 정의하고, Slack 내장 LLM, Slack 버튼, MCP, CLI가 공유한다.

```ts
defineTool({
  name: "remove_place",
  description: "…",           // LLM이 읽는 설명
  input: z.object({ place_id: z.string(), reason: z.string().optional() }),
  effect: "destructive",      // read | write | destructive
  role: "member",             // 최소 권한
  handler: (ctx, input) => …   // ctx.actor, ctx.team은 어댑터가 주입
})
```

### 7.2 도구 목록

**조회 (read)**

| 도구                                  | 설명                                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `get_today`                           | 오늘 추천, 확정 지점과 확정한 멤버, 내 피드백 대기(`myPendingFeedback`), 팀 피드백 응답 수         |
| `get_pending_feedback`                | 내가 아직 평가하지도 거절하지도 않은 최근 3일의 점심. 지점을 모르면 그날 후보를 준다               |
| `search_places(query, filters?)`      | 이름·장르·표현으로 지점 찾기                                                                       |
| `list_places(filters?, sort?, page?)` | 풀 목록                                                                                            |
| `get_place(place_id)`                 | 속성, 평점, 방문 이력, 쿨타임 상태                                               |
| `search_map(query)`                   | 지도 공급자(카카오)에서 음식점 검색. 결과를 `add_place`의 `map`으로 넘겨 추가                      |
| `get_stats(scope, period, metrics?)`  | 통계                                                                                               |
| `get_history(scope, period)`          | 방문·피드백 기록                                                                                   |
| `explain_recommendation(place_id?)`   | 점수 요소, 쿨타임 배수, 확률                                                                       |
| `list_bans`                           | 밴 목록과 만료일                                                                                   |
| `get_settings(scope)`                 | 팀/개인 설정                                                                                       |
| `get_team_feedback(date?)`            | 팀 피드백 **요약만**: 응답 수, 평균 평점, 측면 태그별 개수. 누가 어떻게 평가했는지는 공개하지 않음 |

**추천과 점심 흐름 (write)**

| 도구                              | 설명                                                                    |
| --------------------------------- | ----------------------------------------------------------------------- |
| `recommend(constraints?, count?)` | 즉석 추천. 상태를 바꾸지 않아 구현상 effect는 read                      |
| `open_today`                      | 오늘의 추천 카드 생성 (보통 스케줄러가 호출). 이미 있으면 그대로 둠     |
| `reroll_today(constraints?)`      | 오늘 카드 다시 뽑기                                                     |
| `confirm_choice(place_id)`        | 오늘 지점 확정 (버튼, "오늘은 ~감", 지점 이름 답변). 다시 호출하면 변경 |
| `skip_today(member?)`             | 개인 패스. `member`(이름, ID, Slack 멘션)를 주면 그 팀원이 오늘 같이 안 먹는다고 표시(팀원 누구나) |

**방문과 피드백 (write)**

| 도구                                                          | 설명                        |
| ------------------------------------------------------------- | --------------------------- |
| `report_visit(place_id, date?, member?)`                      | 방문 기록, 확정된 방문 정정. `member`를 주면 그 사람이 따로 먹은 곳으로 기록(팀 방문은 그대로, 그 사람의 쿨타임에만 반영) |
| `submit_feedback(place_id, date?, rating?, aspects[], note?)` | 개인 평가와 지점 속성 신호  |
| `decline_feedback(date?)`                                     | 그날 점심 피드백 건너뛰기 (안 먹음, 따로 먹음). 모든 채널의 요청이 닫힘 |

**지점 관리**

| 도구                                          | 효과         | 설명                                       |
| --------------------------------------------- | ------------ | ------------------------------------------ |
| `add_place(manual \| map_ref)`                | write        | 직접 입력 또는 지도 결과로 추가, 중복 검사 |
| `add_places(places[], dry_run?)`              | write (확인) | 여러 곳을 한 번에 추가(최대 500), 이미 있는 곳은 건너뜀. 되돌리기도 한 번에 |
| `import_places(center?, radius, categories?)` | write (확인) | 지도 API로 일괄 수집, 미리보기 후 확정     |
| `update_place(place_id, patch)`               | write        | 속성 수정 (manual 값)                      |
| `add_place_alias(place_id, aliases[])` / `remove_place_alias` | write | 별칭 붙이기·떼기. 되돌리기 가능 |
| `remove_place(place_id, reason?)`             | destructive  | 풀에서 제거 (소프트 삭제)                  |
| `restore_place(place_id)`                     | write        | 제거 취소                                  |
| `ban_place(place_id, days)` / `unban_place`   | write        | 기간 한정 숨김                             |

**팀원 관리 (admin)**

MCP에서 "지수 팀원으로 추가해줘"처럼 자연어로 쓸 수 있게 도구로 둔다. 팀 생성과 토큰 발급은 CLI에만 둔다. Slack 자동 등록은 도구가 아니라 어댑터가 처리한다(5.4절).

| 도구                                      | 효과         | 설명                                                                                  |
| ----------------------------------------- | ------------ | ------------------------------------------------------------------------------------- |
| `list_members(include_inactive?)`         | read         | 멤버 이름, 역할, Slack 연결 여부                                                      |
| `add_member(name, role?, slack_user_id?)` | write        | 멤버 추가. Slack ID가 있으면 같은 이름의 미연결 멤버에 연결. 빠진 멤버는 다시 활성화  |
| `set_member_role(member, role)`           | write (확인) | 역할 변경. 마지막 관리자는 내릴 수 없음                                               |
| `remove_member(member)`                   | destructive  | 기록이 없으면 삭제, 있으면 비활성. 자기 자신과 마지막 관리자는 뺄 수 없음             |

**설정과 기타**

| 도구                            | 효과                   | 설명                                            |
| ------------------------------- | ---------------------- | ----------------------------------------------- |
| `update_settings(scope, patch)` | write (팀 범위는 확인) | 점심·피드백 시각, 거리 한도, 모험 지수, DM 수신 |
| `undo(event_id?)`               | write                  | 되돌리기                                        |
| `confirm(token)`                | —                      | 2단계 확인                                      |

### 7.3 밴과 제거의 차이

|          | 밴               | 제거                  |
| -------- | ---------------- | --------------------- |
| 기간     | 만료일 있음      | 무기한                |
| 의미     | 당분간 보기 싫음 | 폐업, 이전, 잘못 등록 |
| 기록     | 유지             | 유지 (소프트 삭제)    |
| 되돌리기 | `unban_place`    | `restore_place`       |

영구 삭제(purge)는 도구로 노출하지 않고 관리자 CLI에만 둔다.

### 7.4 규칙

1. **2단계 확인**: destructive 도구와 일괄·팀 범위 변경은 먼저 `{ requires_confirmation, token, summary }`를 반환한다. Slack은 버튼으로, MCP 에이전트는 사용자에게 물은 뒤 `confirm(token)`으로, CLI는 프롬프트나 `--yes`로 확정한다. 토큰은 짧게 만료되고 같은 actor만 쓸 수 있다.
2. **actor는 파라미터가 아니다**: 어댑터가 주입한다(Slack user ID, MCP/CLI 토큰). 스키마에 `user_id`를 두지 않아 사칭을 막는다.
3. **권한 기본값**: 조회·확정·피드백·개인 설정과 지점 추가·수정은 member(감사 로그 남김). 제거·일괄 import·팀 설정은 admin, 또는 member + 2단계 확인. 팀 설정으로 조정 가능.
4. **반환값**: 적용 내용과 `event_id`를 돌려준다. 문장화는 각 LLM이나 어댑터가 한다.

### 7.5 통계 도구

```ts
get_stats({
  scope: "me" | "team" | { place_id },
  period: "7d" | "30d" | "90d" | "all" | { from, to },
  metrics?: ["visits_by_place", "visits_by_genre", "avg_rating",
             "spend_estimate", "avg_distance", "exploration_rate",
             "top_rated", "coverage"]
})
```

`exploration_rate`와 `coverage`로 추천 쏠림을 팀이 직접 확인할 수 있다.

---

## 8. MCP 연동

### 8.1 동작 방식

- MCP 경로에서는 서버 쪽 LLM 파서가 필요 없다. 사용자의 Claude나 GPT가 대화를 해석해 도구를 직접 호출한다.
- 지점 식별은 `search_places` → `submit_feedback` 같은 도구 연쇄로 이뤄진다.
- 도구 설명에 aspect 목록과 의미를 적어 모델 간 차이를 줄인다.
- MCP는 **당겨오기(pull)만** 가능하다. 대화창으로 알림을 밀어넣을 수 없으므로 알림은 Slack이 맡고, MCP 사용자는 `get_today`로 밀린 질문을 확인한다.

### 8.2 여러 채널이 섞인 팀

예: A, B는 Slack으로, C는 Claude로 피드백.

1. 팀원별 피드백 요청(pending)이 생긴다.
2. 어느 채널로 응답하든 같은 도구가 실행되고 그 멤버의 pending이 닫힌다.
3. 같은 날 다른 채널로 다시 응답하면 수정으로 처리한다(같은 멤버, 지점, 날짜면 덮어쓰기).
4. Slack 카드를 갱신해 **요약만** 보여준다. 예: "피드백 3명 · 평균 ★3.7 · 짰음 1". 누가 어떤 평가를 했는지, 어느 채널로 답했는지는 표시하지 않는다.
5. 이벤트에 `source`를 기록한다.

구현 (2026-12-13):

- pending은 테이블에 저장하지 않고 **계산한다**. 최근 3일 중 점심이 있던 날(방문 기록이나 추천 카드가 있는 날, 오늘은 피드백 시각 이후)에서, 그 멤버가 평가했거나(어느 지점이든), 거절했거나(`decline_feedback`), 그날 패스한 날을 뺀다. 저장하는 것은 거절(`feedback_declines`)뿐이다. 스케줄러 없이도, Slack이 없는 팀에서도 같은 규칙이 적용된다.
- 확정되지 않은 날은 지점 대신 그날 후보를 돌려준다. 멤버가 지점을 골라 평가하면 방문도 기록된다.
- MCP 사용자는 `get_today`의 `myPendingFeedback`이나 `get_pending_feedback`으로 확인한다. 서버 안내문(instructions)은 사용자가 점심이나 후기 이야기를 꺼냈을 때만 참고하고, 먼저 묻거나 재촉하지 말라고 안내한다.
- Slack 피드백 DM은 이미 평가했거나 거절한 멤버에게 보내지 않는다. DM의 "안 먹음 / 따로" 버튼은 `decline_feedback`을 실행한다.
- 도구 레지스트리에 실행 후 알림(`onExecuted`)을 두었다. 같은 서버 프로세스에서 MCP나 Slack으로 피드백이 들어오면 Slack 카드의 요약 줄을 다시 그린다. MCP·CLI에서 확정·다시 뽑기·패스를 해도 카드가 갱신된다. 별도 프로세스인 CLI에서 남긴 피드백은 다음 카드 갱신 때 반영된다.

### 8.3 사용자 식별

**채널별 신원 확인과 신뢰 경계** (결정 2026-12-13)

역할(`admin`/`member`)은 DB의 멤버 행에 있다. 도구는 실행 주체(actor)의 역할로 권한을 판단하고, actor는 어댑터가 채널마다 다음과 같이 정한다.

| 채널 | 실행 주체를 정하는 방법 | 인증 |
| --- | --- | --- |
| Slack | Slack 사용자 ID → 연결된 멤버 (5.4절) | Slack이 보장 |
| 원격 MCP (`/mcp`) | 개인 토큰 또는 OAuth access token → 발급받은 멤버 | 토큰 |
| CLI 원격 모드 (`--server`) | 개인 토큰 → 발급받은 멤버 (원격 MCP와 같다) | 토큰 |
| CLI, 로컬 `jmc mcp` | `config.json`의 `user` (`jmc init --user`), 또는 `--as <멤버>` | **없음** |

- **서버 기기에 접근할 수 있는 사람이 서버 관리자다.** CLI는 인증하지 않고, `--as`로 어느 멤버로든 실행할 수 있다. 이 사람은 DB 파일, `config.json`, `secrets.json`을 직접 읽고 고칠 수 있으므로, CLI에 비밀번호를 두어도 실제로 막는 것이 없다.
- 그래서 CLI의 관리자 검사(팀 설정, 다른 멤버의 토큰 발급 등)는 보안 장치가 아니라 실수를 막는 장치다. `jmc init`으로 팀을 만든 사람이 첫 관리자가 되고, 이후 CLI는 그 사람으로 실행된다.
- **실제 보안 경계는 Slack과 원격 MCP다.** 팀원은 이 두 경로(CLI 원격 모드 포함)로만 들어오고, 그 경로에서는 Slack 계정이나 토큰으로 신원을 확인한다. 팀원에게 서버 기기의 셸 접근 권한을 주지 않는다.
- 서버 기기에서는 누구나 `jmc token issue --user <이름>`이나 `jmc token login-code --user <이름>`으로 다른 멤버의 토큰과 로그인 코드를 만들 수 있다(`--as`로 관리자가 될 수 있으므로). 서버 기기의 OS 계정과 `$JMC_HOME`(Docker는 `jmc-data` 볼륨)을 운영자만 접근하게 둔다.

- **개인 토큰** (기본): Slack `/jmc token` 또는 `jmc token issue`로 발급하고 MCP 설정에 넣는다.
  - 형식 `jmc_…`, 발급할 때 한 번만 보여 주고 DB에는 SHA-256 해시만 저장한다. 기본 유효 기간 90일(`--days 0`이면 무기한).
  - `jmc token list`, `jmc token revoke <ID 또는 앞부분>`. 본인 토큰은 본인이, 팀의 모든 토큰은 관리자가 폐기할 수 있다.
  - 멤버가 비활성이 되면 그 멤버의 토큰은 바로 쓸 수 없다. 멤버를 삭제하면 토큰도 지운다.
- **OAuth**: claude.ai나 ChatGPT 커넥터에 원격 MCP로 붙일 때의 정석. 공개 주소(`server.public_url`, https)를 설정하면 켜진다.
  - JMC가 직접 인가 서버가 된다. MCP SDK의 OAuth 라우터로 메타데이터(RFC 8414, RFC 9728), 동적 클라이언트 등록(RFC 7591), PKCE(S256), 토큰·폐기 엔드포인트를 제공한다.
  - **로그인**: 비밀번호가 없다. 연결 화면에서 다음 중 하나로 로그인한다.
    - **Slack으로 로그인** (결정 2026-12-13): Sign in with Slack(OpenID Connect). Slack 앱의 Client ID와 Client Secret(`slack.client_id`, `slack.client_secret`)을 설정하고 Slack 앱에 리디렉션 URL `<공개 주소>/oauth/slack/callback`을 등록하면 버튼이 생긴다. Slack이 알려 준 사용자 ID에 연결된 활성 멤버로 로그인한다. 연결된 멤버가 없으면 채널에서 `/jmc`나 카드 버튼을 한 번 써서 계정을 연결하라고 안내한다. state와 nonce를 확인하고, ID 토큰은 Slack 토큰 엔드포인트에서 TLS로 직접 받으므로 서명 대신 `iss`, `aud`, `nonce`, `exp`를 검사한다.
    - Slack `/jmc login`(또는 `jmc token login-code`)으로 받은 일회용 코드(`ABCD-1234`, 10분, 한 번만)나 개인 토큰.
  - 연결 화면의 공통 사항: 화면에 요청한 앱 이름과 이동할 주소(예: claude.ai)를 보여 주고, 직접 시작한 연결이 아니면 입력하지 말라고 안내한다. 로그인 시도는 IP당 10분에 20번으로 제한한다.
  - **토큰**: access token(`jmca_…`, 1시간)과 refresh token(`jmcr_…`, 90일, 갱신할 때마다 둘 다 교체). 연결 하나가 `api_tokens`의 `kind=oauth` 행이 되어 `jmc token list`에 앱 이름으로 보이고 `jmc token revoke`로 끊는다. 멤버가 비활성이 되면 바로 끊긴다.
  - `/mcp`는 OAuth access token과 개인 토큰을 모두 받는다. 인증이 없으면 401과 함께 `WWW-Authenticate`의 `resource_metadata`로 메타데이터 위치를 알려 준다.
  - 인가 코드와 로그인 진행 상태는 메모리에 둔다(5~10분). 서버가 재시작되면 진행 중이던 연결만 다시 하면 된다.
  - 클라이언트 등록은 동적으로 받되(MCP 커넥터의 표준 방식), **돌아갈 주소(redirect_uri)의 호스트가 허용 목록에 있어야 한다** (결정 2026-12-13). 기본 허용 목록은 `claude.ai`, `claude.com`, `chatgpt.com`, `openai.com`(하위 도메인 포함)과 로컬 앱용 `localhost`, `127.0.0.1`, `[::1]`이다. `server.oauth_redirect_hosts`(`JMC_OAUTH_REDIRECT_HOSTS`, 쉼표 구분, `*`면 모두)로 바꾼다. 목록에 없으면 등록이 `invalid_client_metadata`로 거부되고, 목록이 바뀐 뒤 예전에 등록된 앱은 연결 화면에서 막는다. 실제 권한은 여전히 멤버가 로그인해야 생긴다.
- MCP로만 쓰는 팀원은 관리자가 `add_member`로 추가하고 `jmc token issue --user <이름>`으로 토큰을 만들어 준다. 토큰이 그 멤버에 묶인다.
- Slack 계정과 멤버의 연결은 5.4절.

### 8.4 연결 방식

구현 (2026-12-13):

- `jmc mcp`: stdio MCP. `--server` 없이 실행하면 이 PC의 DB에 설정의 멤버(`--as`로 변경)로 붙는다. 개인용이나 서버 PC에서 쓴다.
- `jmc mcp --server <원격 서버 주소> --token <토큰>`(또는 `remote.server`/`remote.token`, `JMC_SERVER`/`JMC_TOKEN`): stdio 프록시. 주소에 경로가 없으면 `/mcp`를 붙인다. 별도 HTTP API를 두지 않고 원격 서버의 MCP 엔드포인트로 도구 목록과 호출을 그대로 전달한다. 서버 재시작을 견딘다(11.4절).
- `jmc serve --mcp-http [--port 8787] [--host 127.0.0.1]`: 원격 MCP(Streamable HTTP, `/mcp`). 상태 없는(stateless) 모드로 요청마다 `Authorization: Bearer <토큰>`을 확인하고 그 멤버로 실행한다. `/healthz`는 상태 확인용이다. 기본은 127.0.0.1에만 열고, 외부에 열 때는 HTTPS 프록시 뒤에 둔다.
- 도구는 레지스트리 전체를 그대로 노출한다. `readOnlyHint`, `destructiveHint`를 붙이고, 결과는 한국어 요약과 JSON을 함께 준다. 2단계 확인이 필요하면 `structuredContent`에 `requires_confirmation`, `token`, `summary`를 담아 돌려준다.

| 방식                                                                     | 클라이언트                               | 노출 범위                                                                              |
| ------------------------------------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------------- |
| **로컬 stdio 프록시** (기본): 사용자 PC의 `jmc mcp`가 원격 서버의 `/mcp`로 전달 | Claude Desktop, Claude Code, Codex CLI   | 사내망·VPN(Tailscale 등) 접근이면 충분                                                 |
| **원격 MCP** (선택): 서버가 Streamable HTTP 제공                         | 위 + claude.ai 웹·모바일, ChatGPT 커넥터 | 공급자 서버가 접속하므로 인터넷에 노출된 HTTPS 필요 (Cloudflare Tunnel 등) + 인증 필수 |

두 방식은 같은 도구 레지스트리를 호출하며 전송 계층만 다르다.

---

## 9. CLI

### 9.1 공통 규칙

```
jmc <그룹> <동작> [인자] [옵션]

  --team <name>   대상 팀 (init에서는 만들 팀 이름)
  --as <member>   다른 멤버로 실행 (서버 기기 관리용, 인증 없음. 8.3절)
  --json          JSON 출력
  --yes, -y       2단계 확인 건너뛰기
  --config <path> 설정 파일 (기본: $JMC_HOME/config.json, JMC_HOME 기본값 ~/.jmc)
  --server <url>  원격 서버로 실행 (remote.server, JMC_SERVER)
  --token <t>     원격 서버용 개인 토큰 (remote.token, JMC_TOKEN)
  --env <file>    환경변수 파일 읽기 (KEY=값. 이미 있는 환경변수가 우선)
```

- `--env`는 Docker 없이 서버를 돌릴 때 Docker용 `.env`를 그대로 쓰기 위한 옵션이다(11.4). 이름을 `--env-file`로 하지 않은 이유: Node는 스크립트 뒤의 인자까지 훑어 `--env-file`을 직접 처리하고, 파일이 없으면 프로세스를 끝내 버린다. 파일은 Node 내장 `process.loadEnvFile`로 읽으며, 모든 하위 명령보다 먼저(`preAction`) 적용한다.

- **대화형 첫 설정** (결정 2026-12-13): Codex나 Claude Code처럼, 설정이 없는 PC에서 `jmc`만 치거나 `jmc init`을 옵션 없이 실행하면 어떻게 쓸지부터 묻는다.
  1. **팀 서버에 연결**: 서버 주소와 개인 토큰(Slack `/jmc token`)을 받아 연결을 확인하고 `remote.server`, `remote.token`에 저장한다(원격 모드). DB는 만들지 않는다.
  2. **이 PC를 팀 서버로**: 팀 이름, 내 이름(첫 관리자), 시간대 → LLM(쓰지 않음/Anthropic/OpenAI/Ollama, 키와 모델) → 카카오 키와 팀 위치 주소 → Slack 봇·앱 토큰 → 외부 접속 주소. 비밀 값은 입력을 숨기고, 건너뛴 항목은 나중에 `jmc config set`으로 넣는다.
  3. **혼자 써 보기**: 2에서 Slack과 외부 주소 질문을 뺀 것.
  - 터미널이 아니면(파이프, Docker 비대화형) 묻지 않고 `--team`/`--user` 또는 `config set`을 안내한다. 질문 흐름은 `src/adapters/cli/setup.ts`에 있고 테스트는 대본을 넣은 프롬프터로 한다.
- **원격 모드** (구현 2026-12-13): `--server`(또는 `remote.server`, `JMC_SERVER`)가 있으면 도구 기반 명령(`today`, `pick`, `place …`, `feedback …`, `settings …`, `stats`, `undo`, `tool` 등)을 원격 서버의 `/mcp`로 보낸다. 별도 HTTP API는 없고 MCP의 도구 호출을 그대로 쓴다. 서버는 도구 결과를 `structuredContent`(`{tool, result, event_id}`)로도 돌려주고, CLI는 그것으로 로컬과 같은 형식으로 출력한다.
  - 토큰의 주인으로 실행된다. `--as`, `--team`은 쓸 수 없다. 2단계 확인은 로컬과 같다(`[y/N]` 또는 `--yes`).
  - 팀원 PC 설정: `jmc config set remote.server https://<서버 주소>`, `jmc config set remote.token`(입력을 숨겨서 물어봄). `jmc init` 없이 쓸 수 있다. `jmc doctor`가 연결을 확인한다.
  - DB를 직접 다루는 명령(`init`, `serve`, `token`, `team`, `location`, `log`, `llm`)은 서버 기기 전용이고, 원격 모드에서는 안내와 함께 거부한다.
  - 원격 모드의 이벤트 출처는 `mcp`로 남는다.
  - `jmc mcp`도 같은 설정을 쓴다. `remote.server`가 있으면 stdio 프록시가 된다.
- CLI 옵션 설명은 한국어로 보여 준다. 도구 스키마의 설명은 LLM·MCP용 영어로 두고, CLI는 필드별 한국어 설명표(`src/adapters/cli/options.ts`)를 쓴다.

- `<place>`는 ID 또는 이름. 모호하면 터미널에서는 선택, 비대화형에서는 후보와 함께 에러.
- 파괴적 명령은 `[y/N]` 프롬프트. 비대화형에서는 `--yes` 없으면 거부.
- 도구와 1:1인 명령의 옵션은 도구 스키마에서 자동 생성한다. 필드 `price_min`은 `--price-min`이 된다.
- 범위(scope)는 전역 `--team`과 겹치지 않도록 `--scope team|me`로 지정한다.

### 9.2 명령 목록

**운영 (CLI 전용)**

```bash
jmc init                                   # 대화형 첫 설정 (9.1절). `jmc`만 쳐도 설정이 없으면 시작
jmc init --team <팀> --user <이름> [--db <경로>] [--timezone Asia/Seoul]   # 비대화형
jmc doctor                                 # 키, DB, Slack, 스케줄러 점검
jmc serve [--no-slack] [--no-scheduler] [--mcp-http --port 8787 --host 127.0.0.1 --public-url <https 주소>]
          [--llm-provider <p>] [--llm-model <m>] [--two-stage auto|on|off]
jmc mcp [--server <url> --token <t>]       # stdio MCP (로컬 DB 또는 원격 프록시)
jmc llm test [메시지] [--context card|dm|mention] [--two-stage on]   # 파싱만, 실행 안 함
jmc config list | get <key> [--show] | set <key> [value] [--stdin] | unset <key>
jmc backup [file]                          # SQLite 온라인 백업. 서버가 켜져 있어도 됨. 기본 $JMC_HOME/backups/jmc-날짜-시각.db
jmc restore <file> [-y]                    # 서버를 멈추고 실행. 지금 DB는 *-before-restore.db로 자동 백업, 오래된 백업은 열 때 마이그레이션
```

**팀, 멤버, 토큰 (admin. 멤버 명령은 7.2절 팀원 관리 도구와 같다. 팀과 토큰은 CLI 전용)**

```bash
jmc team create <name> --admin <이름> [--timezone <tz>]   # 기본 팀은 바꾸지 않음
jmc team list
jmc member list [--all]
jmc member add <user> [--role admin|member] [--slack <userId>]
jmc member remove <user>                                  # 기록이 있으면 비활성
jmc member role <user> admin|member
jmc token issue [--user <u>] [--days 90] [--label <메모>]   # 다른 멤버 것은 관리자
jmc token login-code [--user <u>]                         # 커넥터 연결 화면용 일회용 코드
jmc token list [--all] | jmc token revoke <id>
jmc slack app-link [--open]                              # 설정이 채워진 Slack 앱 만들기 링크 (5.5)
```

**위치**

```bash
jmc location set "주소" | --lat <lat> --lng <lng>
jmc location show
```

**지점**

```bash
jmc place search <query>
jmc place list [--genre] [--max-distance] [--price-max] [--sort distance|name|price] [--include-removed]
jmc place show <place>
jmc place add --name … --genre … [--price-min 9000] [--price-max 11000] [--distance-m 250] [--address] [--hours] [--note]
jmc place add --from-map "<검색어>"
jmc place import [--radius 700] [--dry-run]
jmc place edit <place> [--genre] [--price-min] [--price-max] [--hours] [--note] [--clear price-min,hours]
jmc place alias add <place> <alias...>     # 별칭은 <place> 자리와 검색에 이름처럼 쓸 수 있음
jmc place alias remove <place> <alias...>
jmc place remove <place> [--reason]
jmc place restore <place>
jmc place purge <place>                    # CLI·서버 기기 전용, admin. 방문·피드백·밴까지 영구 삭제, 지점 이름을 다시 입력해 확인
jmc place export [--format csv|json] [--output <file>] [--include-removed]   # 서버 기기 전용. CSV는 엑셀용 BOM 포함
jmc place load <file> [--dry-run]          # CSV·JSON(export 형식 또는 list_places 결과). add_places로 500곳씩 추가하고 undo 한 번에 한 묶음을 되돌림. 같은 이름은 건너뜀. 원격 모드 가능. 파일을 지정한 것을 확인으로 보고 다시 묻지 않음
```

**밴**

```bash
jmc ban add <place> --days 14
jmc ban list
jmc ban remove <place>
```

**추천과 오늘의 점심**

```bash
jmc rec [--count 3] [--exclude-genres chinese,snack] [--include-genres] [--price-max] [--max-distance] [--seed]
jmc today                                  # = today show
jmc today open                             # 오늘의 추천 카드 만들기 (open_today)
jmc today reroll [--exclude-genres …]
jmc pick <place>                           # 오늘 지점 확정 (다시 실행하면 변경)
jmc skip
jmc explain <place>
```

**방문과 피드백**

```bash
jmc visit <place> [--date yesterday|YYYY-MM-DD]
jmc feedback <place> [--rating 4] [--tag salty,pricey,waiting] [--note] [--date]   # = feedback add
jmc feedback list [--date]
jmc feedback pending                       # 아직 피드백을 안 남긴 점심
jmc feedback decline [--date]              # 그날은 피드백 건너뛰기
jmc history [--scope team|me] [--period 7d|30d|90d|365d|all]
```

**통계와 설정**

```bash
jmc stats [--scope team|me] [--place <place>] [--period …] [--metrics …]
jmc settings show [--scope team|me]
jmc settings set <key> <value> [--scope team|me]
#   me: temperature, max_distance, budget, feedback_dm
#   team: lunch_time, feedback_delay_minutes(기본 90), feedback_time(고정, 비우면 간격 사용),
#         workdays(mon-fri), recommend_count, max_distance, algo.<파라미터>
```

**기록과 되돌리기**

```bash
jmc log [--limit 20]
jmc undo [event_id]
```

**개발과 튜닝 (CLI 전용)**

```bash
jmc simulate [--days 60] [--users 4] [--seed 1] [--runs 3] [--places 25] [--count 3]
             [--real-places] [--params <파일>] [--vary <파라미터=값,값>] [--report out.html]   # 4.10절
jmc tools [--json]                         # 도구 목록과 스키마
jmc tool <name> [json]                     # 도구를 JSON 입력으로 직접 호출
```

### 9.3 사용 예

```bash
jmc init                                   # 또는 jmc init --team 우리팀 --user 홍길동
jmc location set "서울 강남구 테헤란로 123"
jmc place import --radius 700 --dry-run
jmc place import --radius 700 -y
jmc place add --name "회사앞 김밥" --genre snack --price-max 7000 --distance-m 120
jmc today open
jmc pick 김밥
jmc feedback 김밥 --rating 4 --tag cheap
```

---

## 10. 스케줄러와 설정

- **팀별**: 점심 시각(기본 12:00), 후기 질문 시각(기본 점심 90분 뒤, 간격이나 고정 시각), 근무 요일, 공휴일 건너뛰기, 시간대.
- 알림 시각은 관리자가 바꾼다. Slack `/jmc time`(보기는 누구나), `jmc settings set lunch_time 11:30 --scope team`, 자연어("점심 알림 11시 반으로 바꿔줘", LLM 필요). 팀 설정이라 2단계 확인을 거친다.
  - `/jmc time 11:30` · `/jmc time 후기 2시간 뒤` · `/jmc time 후기 13:30` · `/jmc time 후기 기본`. "1시 반"처럼 오전/오후가 없는 1~6시는 오후로 읽는다.
- **개인별**: 모험 지수(T), 최대 거리, 선호 가격대, 피드백 DM 수신 여부.
- 추천은 발송 시각에 계산한다.
- pending 피드백은 다음 날 점심 알림 시 만료한다.

---

## 11. 기술 스택

**구현 언어는 TypeScript로 확정했다 (2026-12-13).** 전 구성 요소를 TypeScript 하나로 통일한다. 도구 레지스트리의 zod 스키마 하나를 LLM 도구, MCP 도구, CLI 옵션, 설정 검증에 재사용할 수 있고, Slack·MCP·LLM 공식 SDK가 TS 쪽에서 가장 충실하기 때문이다.

### 11.1 구성 요소

| 영역        | 선택                                       | 이유                                                                          |
| ----------- | ------------------------------------------ | ----------------------------------------------------------------------------- |
| 런타임      | Node.js 24 LTS, TypeScript (ESM)           | `npx jmc`로 배포 가능                                                         |
| 패키지 관리 | pnpm                                       |                                                                               |
| 스키마      | zod v4                                     | 내장 `z.toJSONSchema()`로 LLM·MCP 도구 스키마 생성                            |
| DB          | SQLite + better-sqlite3 + Drizzle ORM      | 셀프호스팅에 파일 하나면 충분. 마이그레이션은 drizzle-kit. Postgres 전환 용이 |
| Slack       | @slack/bolt (Socket Mode)                  | 공개 URL 불필요                                                               |
| MCP         | @modelcontextprotocol/sdk                  | stdio와 Streamable HTTP 지원                                                  |
| LLM         | Vercel AI SDK (`ai` + 공급자 패키지)       | Anthropic, OpenAI, Ollama를 같은 인터페이스로. zod 도구 정의를 바로 받음      |
| HTTP        | express                                    | 원격 MCP 엔드포인트와 OAuth. MCP SDK의 OAuth 라우터·Bearer 미들웨어(8.3절)가 express용이라 함께 쓴다. 별도 내부 API는 없다 |
| 스케줄러    | croner                                     | 시간대 지원 cron, 프로세스 내장                                               |
| 날짜·시간대 | `Intl.DateTimeFormat` (내장)               | 팀 시간대의 날짜·시각 계산. 날짜는 `YYYY-MM-DD` 문자열(`src/core/dates.ts`)로 다뤄 별도 라이브러리가 필요 없다 |
| 공휴일      | date-holidays                              | 한국 공휴일 건너뛰기                                                          |
| 한글 검색   | es-hangul                                  | 초성 검색, 자모 분해로 지점 매칭                                              |
| 난수        | 시드 고정 PRNG (mulberry32, 직접 구현)     | 추천 재현, 테스트, `--seed`                                                   |
| 지도        | 카카오 로컬 REST API (fetch 직접 호출)     | 장소 검색, 주소→좌표 변환                                                     |
| CLI         | commander + @clack/prompts                 | 도구 스키마에서 옵션 자동 생성, `jmc init` 대화형 설정                        |
| 키 저장     | @napi-rs/keyring                           | OS 키체인                                                                     |
| 로깅        | pino (+ pino-pretty)                       | `jmc serve`의 로그. 터미널이면 읽기 쉬운 줄, 아니면(Docker, systemd) JSON 한 줄씩. `JMC_LOG_LEVEL`(기본 info) |
| 테스트      | vitest                                     |                                                                               |
| 린트·포맷   | Biome                                      |                                                                               |
| 빌드        | tsdown                                     |                                                                               |
| 배포        | npm 패키지 + Docker 이미지 (node:24-slim)  | `jmc serve`는 Docker Compose + SQLite 볼륨                                    |
| CI          | GitHub Actions                             |                                                                               |

### 11.2 저장소 구조

처음에는 단일 패키지로 시작하고, 폴더 경계를 설계 계층에 맞춘다. 경계가 굳으면 모노레포로 나눌 수 있다.

```
jeommechu/
├─ src/
│  ├─ core/          # 추천 알고리즘. 순수 함수, I/O 없음
│  ├─ store/         # Drizzle 스키마, 마이그레이션, 저장소
│  ├─ tools/         # 도구 레지스트리 (defineTool + handler)
│  ├─ llm/           # AI SDK 래퍼, 프롬프트, 맥락 구성, 평가
│  ├─ providers/map/ # 카카오 (교체 가능한 인터페이스)
│  ├─ adapters/
│  │  ├─ slack/      # Bolt, Block Kit 카드, 버튼 핸들러
│  │  ├─ mcp/        # stdio와 HTTP 전송, OAuth (express)
│  │  └─ cli/        # commander
│  ├─ scheduler/     # croner, 팀별 작업
│  └─ sim/           # 시뮬레이터
├─ docs/DESIGN.md
├─ drizzle/          # 마이그레이션 파일
├─ Dockerfile, compose.yaml
└─ package.json      # bin: jmc
```

### 11.3 운영상 주의

- **better-sqlite3는 네이티브 모듈**이다. Alpine 등 특이 환경에서는 빌드 도구가 필요할 수 있으므로 Docker는 slim(Debian) 이미지를 쓴다.
- **스케줄러 놓침 복구**: 재시작 시 오늘 세션 상태를 확인해 마감 전이면 늦게라도 보내고, 지났으면 건너뛴다.
- **백업**: `jmc backup`에 더해 Litestream 연속 백업을 선택지로 문서화한다.

### 11.4 운영 형태

"셀프호스팅"은 팀이 자기 기기나 서버에서 돌린다는 뜻이고, 개인 노트북에서 돌리는 것을 전제로 하지 않는다.

- **서버 1대**: 항상 켜져 있는 팀 기기 한 대가 `jmc serve`를 돌리고 DB를 가진다. 사무실 미니 PC, NAS, 라즈베리 파이, 저렴한 VPS 등이다.
- **팀원**: Slack, 원격 MCP(`jmc mcp --server`, 또는 `/mcp`에 직접 연결), CLI 원격 모드(`remote.server`)로 쓴다. 팀원 PC에는 DB가 없다.
- **로컬 `jmc mcp`**: 혼자 쓰거나 서버 기기에서 관리할 때만 쓴다.
- **서버 기기 접근 = 관리자 권한**: CLI와 로컬 `jmc mcp`는 인증이 없다. 서버 기기의 셸과 `$JMC_HOME`은 운영자만 접근하게 둔다 (8.3절).
- 서버가 꺼지면 Slack 카드, 피드백 DM, 원격 MCP가 모두 멈춘다. 점심 시각을 놓쳐도 피드백 시각 전에 다시 켜지면 그날 카드를 올린다.
- Slack은 Socket Mode라 서버에 공개 주소가 필요 없다. 원격 MCP를 사무실 밖에서 쓰려면 HTTPS 터널이나 리버스 프록시가 필요하다.

구현 (2026-12-13):

- **Docker**: `Dockerfile`(node:24-slim 2단계 빌드, `JMC_HOME=/data`, `JMC_SECRET_STORE=file`, 사용자 `node`)과 `compose.yaml`(`restart: unless-stopped`, 볼륨 `jmc-data:/data`, 포트 `127.0.0.1:8787`, `/healthz` 헬스체크, 호스트 Ollama용 `host.docker.internal`). 키는 `.env`(선택)나 `docker compose run --rm jmc config set <키>`로 넣는다.
- 기본 명령은 `serve --mcp-http --host 0.0.0.0`이다. Slack 토큰이 있으면 Slack과 스케줄러도 함께 뜬다. 설정이 없으면 컨테이너가 오류로 종료되므로 먼저 `docker compose run --rm jmc init`을 실행한다.
- **Docker 없이 (터미널)** (결정 2026-12-14): Docker Desktop을 설치하기 어려운 팀을 위해 터미널 실행도 정식 선택지로 둔다. `node dist/cli.mjs serve --mcp-http`를 그대로 실행하고, 키는 `config set`(OS 키체인)이나 `--env .env`로 준다. 항상 켜 두는 방법은 README에 OS별로 둔다.
  - Windows: 작업 스케줄러에 node를 직접 등록한다. 트리거는 둘이다. 로그온 트리거로 바로 띄우고, 5분마다 반복하는 시간 트리거에 `MultipleInstances IgnoreNew`를 두어 실행 중이면 무시하고 꺼져 있으면 다시 띄운다. 관리자 권한이 필요 없다. 이 PC(Windows 11)에서 등록, 시간 트리거 시작, 중복 방지, 강제 종료 뒤 재시작(1분 간격으로 시험해 60초 뒤), 중지를 확인했다. 실제 로그오프·로그온은 시험하지 않았다.
  - 확인 중 알게 된 것: 작업 스케줄러의 "실패 시 다시 시작"은 프로세스가 끝난 경우에는 동작하지 않았다. 로그온 트리거에 붙인 반복은 실제 로그온이 일어나야 시작되므로, 반복은 따로 둔 시간 트리거에 붙인다. PowerShell로 감싸면 `Stop-ScheduledTask`가 node를 남기고 로그도 버퍼에 갇혀서, 감싸지 않고 node를 직접 실행한다(콘솔 창이 하나 보인다). 로그온 없이 돌리는 S4U 방식은 관리자 권한이 필요하다.
  - macOS(launchd `KeepAlive`), Linux(systemd `Restart=always`)는 예시만 두었다(미검증).
- **원격 프록시 복원력**: 프록시는 시작할 때 서버에 붙지 않고 첫 요청 때 연결한다. 실패하면 연결을 버리고 한 번 다시 시도한다. 서버가 꺼져 있으면 도구 목록은 로컬 레지스트리 목록으로 대신하고, 호출은 "JMC 서버에 연결할 수 없어요" 오류 결과를 돌려준다. 토큰이 거부되면 새로 발급하라고 안내한다. 서버가 다시 켜지면 클라이언트를 재시작하지 않고 이어서 쓴다.

---

## 12. LLM 설정

### 12.1 LLM이 필요한 곳

| 경로  | 키 필요 여부                          |
| ----- | ------------------------------------- |
| Slack | 필요. 서버의 내장 LLM이 자연어를 파싱 |
| MCP   | 불필요. 사용자의 Claude/Codex가 해석  |
| CLI   | 불필요. 명령이 구조화되어 있음        |

키는 `jmc serve`를 돌리는 서버 한 곳에만 있으면 된다. LLM 설정이 없으면 Slack은 버튼과 짧은 답장 규칙(5.5절)만으로 동작한다.

### 12.2 공급자 자동 감지

`llm.provider`가 설정되지 않았으면 다음 순서로 감지한다. 결과는 `jmc doctor`에 표시한다.

1. `ANTHROPIC_API_KEY`가 있으면 Anthropic
2. `OPENAI_API_KEY`가 있으면 OpenAI
3. 로컬 Ollama(`localhost:11434`)가 응답하면 Ollama
4. 모두 없으면 LLM 없이 동작

- API 키가 필요하다. Claude Pro/Max, ChatGPT Plus 같은 구독은 API 키를 제공하지 않는다.
- Docker로 실행하면 호스트 환경변수가 전달되지 않는다. `compose.yaml`의 `environment`나 `.env`로 넘긴다. Docker 없이 같은 `.env`를 쓰려면 `jmc --env .env serve`.

### 12.3 설정 우선순위와 저장

```
CLI 옵션 > 환경변수 > 프로그램 설정 (OS 키체인 또는 설정 파일)
```

구현 (2026-12-13): 저장한 값도 프로그램 안에서는 환경변수 이름으로 다룬다. 그래서 `jmc config set`으로 저장한 키와 `export`한 키가 똑같이 동작하고, 같은 키가 둘 다 있으면 환경변수가 이긴다. `serve`와 `llm test`의 `--llm-provider`, `--llm-model`, `--two-stage`가 그 위에 온다.

| 키                  | 환경변수                | 비밀 |
| ------------------- | ----------------------- | ---- |
| `llm.provider`      | `JMC_LLM_PROVIDER`      |      |
| `llm.model`         | `JMC_LLM_MODEL`         |      |
| `llm.two_stage`     | `JMC_LLM_TWO_STAGE`     |      |
| `anthropic.api_key` | `ANTHROPIC_API_KEY`     | ✓    |
| `openai.api_key`    | `OPENAI_API_KEY`        | ✓    |
| `ollama.host`       | `OLLAMA_HOST`           |      |
| `ollama.num_ctx`    | `JMC_OLLAMA_NUM_CTX`    |      |
| `ollama.keep_alive` | `JMC_OLLAMA_KEEP_ALIVE` |      |
| `kakao.api_key`     | `KAKAO_REST_API_KEY`    | ✓    |
| `slack.bot_token`   | `SLACK_BOT_TOKEN`       | ✓    |
| `slack.app_token`   | `SLACK_APP_TOKEN`       | ✓    |
| `server.public_url` | `JMC_PUBLIC_URL`        |      |
| `server.oauth_redirect_hosts` | `JMC_OAUTH_REDIRECT_HOSTS` | |
| `slack.client_id`   | `SLACK_CLIENT_ID`       |      |
| `slack.client_secret` | `SLACK_CLIENT_SECRET` | ✓    |
| `remote.server`     | `JMC_SERVER`            |      |
| `remote.token`      | `JMC_TOKEN`             | ✓    |

```bash
jmc config set anthropic.api_key  # 값을 비우면 입력을 숨겨서 물어봄
jmc config set llm.model claude-haiku-5-5
jmc config list                   # 값(비밀은 가림)과 출처
jmc config unset anthropic.api_key
```

- 비밀 값은 OS 키체인(`@napi-rs/keyring`, 서비스 이름 `jmc`)에 저장한다. `JMC_HOME`을 바꾸면 서비스 이름에 해시를 붙여 기본 항목과 섞이지 않게 한다.
- 키체인을 쓸 수 없거나 `JMC_SECRET_STORE=file`이면 `$JMC_HOME/secrets.json`(권한 600)에 저장한다. 비밀이 아닌 값은 `config.json`의 `settings`에 둔다.
- 명령줄 인자로 비밀 값을 주면 셸 기록에 남는다고 경고한다. `--stdin`도 지원한다.

- 키는 OS 키체인(Windows 자격 증명 관리자, macOS 키체인, Linux Secret Service)에 저장하는 것을 기본으로 한다.
- 키체인을 쓸 수 없는 서버나 Docker 환경에서는 권한을 제한한 설정 파일이나 `.env`에 저장한다.
- 프로그램이 시스템 환경변수를 직접 바꾸지 않는다(예: `setx`). 필요하면 사용자가 설정하도록 안내만 한다.

### 12.4 기본 모델

- 파싱용 기본 모델은 Claude Haiku 5.5(`claude-haiku-5-5`). 구조화 추출에는 작은 모델로 충분하고 호출 빈도가 낮아 비용이 작다.
- `llm.provider`, `llm.model`로 OpenAI나 로컬 Ollama로 교체할 수 있다.
- 작은 로컬 모델을 위해 "라우팅 → 의도별 스키마" 2단계 파싱을 둔다 (6.1절). Ollama는 기본으로 켜진다.
- OpenAI 기본 모델은 `gpt-6-luna`다. 이전 기본값 `gpt-5-mini`는 지원이 종료되어 바꿨다 (결정 2026-12-16). Ollama 기본 모델 `qwen3:8b`는 실제로 검증하지 않은 값이다. `llm.model`로 바꾼다.

### 12.5 로컬 모델 (Ollama)

JMC의 LLM 작업은 범위가 좁다(짧은 한국어 메시지, 맥락별 도구 4~6개, 코드가 좁힌 지점 후보). 그래서 범용으로 Haiku급인 30B급까지 갈 필요 없이, 도구 호출을 잘하는 8~14B급으로 충분할 것으로 본다. 실제 적합성은 `jmc llm test`로 예문을 넣어 보며 확인한다.

**VRAM 추정 (Q4 양자화 기준, 대략치)**: 가중치 ≈ 파라미터 수 × 약 0.6바이트 + KV 캐시와 오버헤드 1~2GB.

| 급      | 예시 모델                          | 실사용 VRAM | 맞는 GPU                           |
| ------- | ---------------------------------- | ----------- | ---------------------------------- |
| 7~8B    | Qwen3 8B, EXAONE 7.8B              | 6~8GB       | 8GB 카드                           |
| 12~14B  | Qwen3 14B, Gemma 3 12B             | 10~12GB     | 12~16GB 카드                       |
| 20B MoE | gpt-oss-20b                        | 14~16GB     | 16GB 카드                          |
| 30B MoE | Qwen3 30B-A3B                      | 20~22GB     | 24GB 카드 (일부 CPU 오프로드 가능) |
| 27~32B  | Gemma 3 27B, Qwen3 32B, EXAONE 32B | 20~24GB     | 24GB 카드                          |

모델 라인업은 빠르게 바뀌므로 위 이름은 예시다. 검증된 모델 목록은 평가 결과로 README에 관리한다.

**운영 메모**

- Ollama는 마지막 요청 후 일정 시간(기본 5분, `keep_alive`)이 지나면 모델을 VRAM에서 내린다. JMC는 점심·피드백 시간대에만 호출하므로 VRAM을 상시 점유하지 않는다. 첫 호출에 로딩 지연이 몇 초 생긴다.
- CPU만으로도 동작은 한다. 출력이 짧아(약 100토큰) 8B급이면 수 초~수십 초 수준이다.
- **컨텍스트 길이(`num_ctx`)를 명시한다**(예: 8k). 기본값이 작아서 넘치면 에러 없이 앞부분이 잘린다.
- **JSON 스키마로 출력을 강제한다**(Ollama `format`). 작은 모델일수록 효과가 크다.
- 맥락별 도구 노출(6.4절)을 지킨다. 작은 모델일수록 도구 수가 정확도에 크게 영향을 준다.

**구현** (2026-12-13): Ollama는 OpenAI 호환 엔드포인트가 아니라 네이티브 `/api/chat`으로 호출한다. 호환 엔드포인트로는 `num_ctx`를 줄 수 없기 때문이다.

- `options.num_ctx` 기본 8192(`ollama.num_ctx`), `keep_alive` 기본 `5m`(`ollama.keep_alive`), `temperature` 0.
- 1단계는 Ollama `tools`, 2단계의 두 호출은 `format`에 JSON 스키마를 넣어 출력을 강제한다.
- 연결할 수 없으면 "Ollama(<주소>)에 연결하지 못했어요"로 알린다. `jmc llm test`로 미리 확인한다.

### 12.6 파싱 평가 세트

만들지 않는다 (결정 2026-12-13). 규칙 파서와 LLM 경로는 단위·통합 테스트로 확인하고, 모델 적합성은 `jmc llm test`로 직접 본다.

---

## 13. 결정 기록과 남은 항목

### 13.1 결정 기록

| 날짜       | 항목                  | 결정                                                                                                      | 반영 위치    |
| ---------- | --------------------- | --------------------------------------------------------------------------------------------------------- | ------------ |
| 2026-12-13 | 구현 언어             | TypeScript                                                                                                | 11장         |
| 2026-12-13 | 점심 확정 방식        | 팀원 누구든 Slack 버튼 또는 답변("오늘은 ~감", 지점 이름)으로 확정. Slack과 MCP 모두. 투표·자동 확정 없음 | 5.1절, 7.2절 |
| 2026-12-13 | 어디 갔는지 모르는 날 | 없는 날로 처리 (방문 기록·추정 없음)                                                                      | 5.3절        |
| 2026-12-13 | 팀원 피드백 공개 범위 | 요약만 (응답 수, 평균, 태그 개수)                                                                         | 7.2절, 8.2절 |
| 2026-12-13 | 프로젝트 이름         | JMC (점심/저녁 메뉴 추천)                                                                                 | 문서 상단    |
| 2026-12-13 | 원격 MCP 인증         | 개인 토큰 먼저, OAuth는 이후                                                                              | 8.3절        |
| 2026-12-13 | 팀원 관리             | 멤버 추가·역할·삭제를 레지스트리 도구로 두어 MCP에서 자연어로 쓴다. 팀 생성·토큰은 CLI 전용                | 7.2절, 9.2절 |
| 2026-12-13 | Slack 연결 방식       | 봇 모드(Bolt Socket Mode, 봇 토큰 + 앱 토큰). 웹훅은 버튼·답장을 받을 수 없어 쓰지 않음                    | 5.5절        |
| 2026-12-13 | Slack 팀원 등록       | 채널=팀. 처음 반응하면 자동 등록, 설치자는 admin, 같은 이름 미연결 멤버는 본인 확인 후 연결, 멘션으로 관리자 추가, 채널을 나가면 비활성 | 5.4절        |
| 2026-12-13 | 따로 먹은 곳 답장     | "OO님은 따로 XX 먹었대"는 규칙이 먼저 잡아 `report_visit(member)`로 기록(확정으로 새지 않게 사람 이야기는 지점 이름 답장에서 제외). 카드 스레드 도구에 report_visit, DM 도구에 skip_today 추가 | 5.1, 6.4절   |
| 2026-12-13 | 개인별 쿨타임         | 참여자마다 자기 점심 기록(빠지지 않은 팀 방문 + 따로 먹은 곳)으로 쿨타임을 계산해 기하평균. 다른 팀원의 불참 보고(`skip_today(member)`), 따로 먹은 곳(`report_visit(member)`), "OO님은 아직 안 가 봤어요" 근거 | 4.8절        |
| 2026-12-13 | 대화형 첫 설정        | `jmc`/`jmc init`이 설정 없을 때 "팀 서버에 연결 / 이 PC를 서버로 / 혼자 써 보기"를 묻고 차례로 설정 | 9.1절        |
| 2026-12-13 | 시뮬레이터            | `jmc simulate`: 가상 팀원·지점으로 실제 추천 엔진을 돌려 4.10절 지표를 냄. `--vary`로 파라미터 비교 | 4.10절       |
| 2026-12-13 | 데이터 이동           | `backup`/`restore`(복원 전 자동 백업), `place export`/`load`(CSV·JSON), `place purge`(관리자, 되돌릴 수 없음) | 9.2절        |
| 2026-12-13 | 범위에서 제외 2       | `jmc llm eval`(파싱 평가 세트), `migrate`(DB를 열 때 자동 적용), `team show`, `notify test`는 만들지 않는다 | 9.2, 12.6절  |
| 2026-12-13 | CLI 원격 모드         | `--server`/`remote.server`가 있으면 도구 기반 명령을 원격 `/mcp`로 보냄(토큰 주인으로 실행). DB 명령은 서버 기기 전용 | 9.1절        |
| 2026-12-13 | OAuth 로그인·허용 목록 | 연결 화면에 'Slack으로 로그인'(OIDC) 추가. 클라이언트 redirect 호스트 허용 목록(기본 Claude·ChatGPT·로컬) | 8.3절        |
| 2026-12-13 | 범위에서 제외         | 영업시간 필터, 피드백 DM 수신 거부 버튼은 만들지 않는다(개인 쿨타임은 같은 날 다시 넣기로 함, 4.8절) | 4.2, 5.2, 14.3절 |
| 2026-12-13 | 신뢰 경계             | CLI·로컬 MCP는 인증 없음: 서버 기기 접근이 곧 관리자 권한. 보안 경계는 Slack과 원격 MCP(토큰). CLI 관리자 검사는 실수 방지용 | 8.3절        |
| 2026-12-13 | Slack 알림 시각       | 점심 안내·추천 기본 12:00, 후기 질문 기본 점심 90분 뒤(간격 또는 고정 시각). 관리자가 `/jmc time` 등으로 변경 | 5.1, 5.2, 10장 |
| 2026-12-13 | 후기 답장             | 후기 질문에 대한 DM 답장을 그 점심의 피드백으로 저장(메모 + 평점·태그 추출). 질문은 하루 한 번, 독촉 없음 | 5.2절        |
| 2026-12-13 | 팀원별 피드백 요청    | pending을 저장하지 않고 계산(최근 3일, 점심이 있던 날 − 평가·거절·패스). 거절만 저장. 채널과 무관하게 닫힘 | 8.2절        |
| 2026-12-13 | OAuth 커넥터          | JMC가 인가 서버(SDK 라우터, 동적 등록, PKCE). 로그인은 Slack `/jmc login` 일회용 코드나 개인 토큰. 연결은 `api_tokens`의 oauth 행 | 8.3절        |
| 2026-12-14 | 문구를 한 폴더로           | 사람에게 보이는 문구를 채널과 상관없이 `src/messages/`에 모으고, 보이는 곳(Slack, CLI, 도구 결과, 오류, MCP)별로 파일을 나눈다. 코드를 건드리지 않고 문구를 고칠 수 있게 한다 | 5.6절 |
| 2026-12-14 | Slack 앱 만들기 링크     | 셀프호스팅은 유지하고, 매니페스트를 채운 생성 링크로 앱 만들기를 줄인다. README 버튼, `jmc slack app-link`, `jmc init` 안내 | 5.5, 9.1절 |
| 2026-12-14 | Docker 없이 터미널 실행 | Docker Desktop 없이 `serve`를 정식 선택지로 둔다. `--env <file>` 전역 옵션 추가. Windows는 작업 스케줄러(로그온 트리거 + 5분 반복 시간 트리거, 관리자 권한 불필요), macOS·Linux는 예시 | 9.1, 11.4절 |
| 2026-12-14 | 기술 스택 정리        | HTTP는 express 유지(SDK OAuth 라우터가 express용). Hono·date-fns·pure-rand는 쓰지 않음. 대화형 설정은 `@clack/prompts`, 서버 로그는 pino | 11.1, 11.2절 |
| 2026-12-13 | 운영 형태             | 항상 켜진 팀 기기 1대가 서버(`jmc serve`, DB), 팀원은 Slack과 원격 MCP로 사용. 개인 노트북 호스팅은 전제로 하지 않음 | 11.4절       |
| 2026-12-15 | 지도 수집 방식 | 반경 격자 대신 결과 수가 45건을 넘는 영역만 4등분. 반경 300m에서도 45곳에서 잘리던 문제와, 반경 밖 지점이 섞이던 문제를 없앤다 | 2장 |
| 2026-12-15 | 파일 불러오기 도구화 | CLI에 있던 중복 검사와 추가를 `add_places` 도구로 옮긴다. 원격 모드의 호출 수가 줄고 한 번에 되돌릴 수 있다 | 7.2, 9장 |
| 2026-12-15 | 별점만 있는 답장 | 후기 질문에 "4점", "★★★★"처럼 별점만 답하면 LLM을 부르지 않는다. 다른 말이 붙으면 그대로 LLM이 읽는다 | 6.1절 |
| 2026-12-16 | 지점 별칭 | 이름을 바꾸지 않고 팀이 부르는 이름을 여러 개 붙인다. 별칭 하나는 지점 하나만 가리킨다 | 3장, 7.2, 9장 |
| 2026-12-19 | 라이선스              | MIT. 팀마다 자유롭게 설치하고 고쳐 쓰는 도구라 제약이 적은 것을 고름(소스 공개 의무가 있는 AGPL은 쓰지 않음) | `LICENSE`    |

### 13.2 데이터로 정할 항목

결정 방법은 정해졌고, 구현 후 결과로 값을 정한다.

| 항목                                     | 결정 방법               |
| ---------------------------------------- | ----------------------- |
| 알고리즘 파라미터 기본값 (τ, α, ε, T 등) | 시뮬레이터 (4.10절)     |
| 로컬 모델 권장 목록                      | `jmc llm test`로 사용자가 확인 |

---

## 14. 구현 현황

> 이 장은 구현이 진행될 때마다 갱신한다.

### 14.1 1차 구현 (2026-12-13)

| 영역 | 상태 | 위치 |
|---|---|---|
| core 추천 엔진 (필터, 점수, 쿨타임, softmax, 탐험 크레딧, 다양성, 팀 합산) | 완료, 단위 테스트 | `src/core` |
| 저장소 (SQLite + Drizzle, 마이그레이션) | 완료 | `src/store`, `drizzle/` |
| 도구 레지스트리 (검증, 권한, 2단계 확인, 이벤트 로그, undo) | 완료, 통합 테스트 | `src/tools` |
| 도구 35개 (7.2절 전체 + `search_map`, `open_today`) + 시스템 도구 `confirm`, `undo` | 완료 | `src/tools/defs`, `src/tools/registry.ts` |
| 팀원 관리 도구, Slack 신원 서비스 (자동 등록, 연결, 비활성, 채널 연결) | 완료, 통합 테스트 | `src/tools/defs/members.ts`, `src/services/members.ts` |
| Slack 어댑터 (카드, 버튼, 스레드 답장, 멘션, DM, 피드백 DM, `/jmc`, 확인·되돌리기 버튼) | 완료, 가짜 Slack 클라이언트로 통합 테스트. **실제 Slack 워크스페이스에서는 미검증** | `src/adapters/slack` |
| 스케줄러 (1분 간격, 근무일·한국 공휴일, 늦은 시작 시 피드백 시각 전까지 카드 발송) | 완료, 단위 테스트 | `src/scheduler` |
| 답장 규칙 파서, LLM 도구 호출 파싱 (Anthropic, OpenAI, Ollama 자동 감지) | 완료. LLM은 가짜 모델로만 테스트, **실제 모델 미검증** | `src/llm` |
| `jmc serve`, `jmc doctor`의 Slack·LLM 점검 | 완료 | `src/adapters/cli` |
| 2단계 LLM 파싱, Ollama 네이티브 연동 (`num_ctx`, `keep_alive`, `format`), `jmc llm test` | 완료, 가짜 백엔드로 테스트. **실제 모델 미검증** | `src/llm` |
| 키 관리 (OS 키체인, `secrets.json` 대체, `jmc config`) | 완료, 단위 테스트. Windows 키체인 동작 확인 | `src/keys.ts` |
| 개인 토큰 (`jmc token`, Slack `/jmc token`) | 완료, 통합 테스트 | `src/services/tokens.ts` |
| MCP (stdio 로컬, stdio 원격 프록시, Streamable HTTP + Bearer 토큰) | 완료. 테스트와 빌드한 CLI로 세 방식 모두 확인. **Claude/Codex 클라이언트에서는 미검증** | `src/adapters/mcp` |
| 원격 프록시 지연 연결·재시도, 서버 꺼짐 안내 | 완료. 테스트와 Docker 컨테이너 중지·재시작·자동 재시작으로 확인 | `src/adapters/mcp` |
| 팀원별 피드백 요청 (`get_pending_feedback`, `decline_feedback`, Slack 카드 요약·DM 대상 필터) | 완료, 통합 테스트 | `src/services/feedback.ts` |
| 알림 시각 설정(점심 + 90분 기본, `/jmc time`), 후기 답장 → 피드백, 하루 한 번 발송 | 완료, 단위·통합 테스트(LLM은 가짜 모델) | `src/domain/settings.ts`, `src/adapters/slack` |
| CLI 원격 모드, CLI 옵션 한국어 설명 | 완료, 통합 테스트 + 로컬 서버로 수동 확인 | `src/adapters/cli/remote.ts`, `options.ts` |
| 'Slack으로 로그인', OAuth 앱 허용 목록 | 완료, 통합 테스트(Slack은 가짜 응답. 실제 Slack 앱으로는 미확인) | `src/adapters/mcp/oauth.ts` |
| OAuth 인가 서버 (메타데이터, 동적 등록, 로그인 화면, PKCE, 갱신·폐기), `/jmc login`, `jmc token login-code` | 완료. HTTP 흐름 전체를 테스트하고 빌드한 CLI와 브라우저로 로그인 화면 확인. **claude.ai·ChatGPT 실제 연결은 미검증**(공개 https 주소 필요) | `src/adapters/mcp` |
| Docker 배포 (`Dockerfile`, `compose.yaml`, `.env.example`) | 완료. 로컬 Docker에서 빌드·init·토큰·헬스체크·자동 재시작 확인. arm64(라즈베리 파이)는 미검증 | 저장소 루트 |
| 문구 모음 (`src/messages/`) | 완료. Slack, CLI(`--help` 포함), 도구 결과, 오류, MCP·OAuth 페이지. 기존 테스트가 같은 문구로 통과 | `src/messages/` |
| Slack 앱 만들기 링크 (`jmc slack app-link`, `jmc init` 안내, README 버튼) | 완료. 링크가 매니페스트로 되돌아오는지, YAML·README와 같은지 테스트. Slack에 로그인한 상태에서 미리 채워진 화면이 뜨는지는 미확인 | `src/adapters/slack/manifest.ts`, `src/adapters/cli/open.ts` |
| Docker 없이 터미널 실행 (`--env`, OS별 상시 실행 예시) | 완료. `--env` 읽기·우선순위·없는 파일 오류 확인. Windows 작업 스케줄러 등록·재시작·중지 확인. macOS·Linux 예시는 미검증 | `src/adapters/cli/main.ts`, README |
| 카카오 지도 (주변 일괄 수집, 키워드 검색, 주소 변환) | 작성, **실제 API 미검증** (키 필요). 단계별 확인 스크립트 `npx tsx scripts/kakao-check.ts`(키 연결 → 주소 → 주변 조회 → 목록 출력, 임시 `JMC_HOME`에서 실행) | `src/providers/map`, `scripts/kakao-check.ts` |
| CLI (9장 대부분) | 완료 | `src/adapters/cli` |
| 개인별 쿨타임, 불참·따로 먹은 곳 보고, "아직 안 가 봤어요" 근거 | 완료, 단위·통합 테스트 | `src/core/score.ts`, `src/services/recommendation.ts` |
| 대화형 첫 설정 (`jmc`, `jmc init`) | 완료, 대본 프롬프터로 흐름 테스트. **실제 터미널 입력은 미확인** | `src/adapters/cli/setup.ts` |
| `jmc simulate` | 완료, 단위 테스트. 기본값 조정은 안 함(4.10절) | `src/sim` |
| `backup`/`restore`, `place export`/`load`/`purge` | 완료, 빌드한 CLI로 수동 확인 | `src/services/transfer.ts` |
| 대화형 설정 프롬프트를 `@clack/prompts`로 교체(선택은 화살표, 비밀 값은 가림, Esc·Ctrl+C로 취소) | 완료. 흐름 테스트는 대본 프롬프터 그대로. **실제 터미널 입력은 미확인** | `src/adapters/cli/prompter.ts` |
| 서버 로그 pino (수준: info/warn/error) | 완료. 빌드한 CLI로 JSON 출력과 터미널 출력 확인 | `src/logger.ts` |

### 14.2 아직 없는 것

- 없음. 남은 확인 항목은 14.1 표의 "미검증" 표시를 본다.

### 14.3 구현하며 정한 세부 사항

- 방문 빈도와 탐험 풀은 팀 방문(하루 하나)만 쓴다. 쿨타임은 참여자별 기록의 기하평균이다(4.8절).
- 피드백 태그 중 `price`, `wait`만 지점 공유 신호(`aspectSignal`, 반감기 90일)로 점수에 반영한다. 맛은 평점으로만 반영해 이중 계산을 피한다.
- 평점 근거("평점 4.0")는 실제 평가가 있는 지점에만 표시한다.
- 팀 온도는 온도를 설정한 참여자들의 평균, 없으면 팀 `algo.temperature`.
- 밴 `until`은 그날을 포함하지 않는 종료일이다 (`ban add --days 3`이면 3일 동안).
- 멤버의 "기록"은 피드백, 방문, 밴, 확정, 이벤트 로그 중 하나라도 있는 경우다. 기록이 있는 멤버는 삭제하지 않고 비활성으로 둔다.
- 비활성 멤버도 CLI의 `--as`로는 실행할 수 있다(로컬 관리용).
- 스케줄러가 만드는 카드와 DM은 멤버가 아닌 `system` 행위자로 실행한다. 이벤트 로그에 `system`으로 남는다.
- 점심 카드는 한 번만 올리고 이후에는 같은 메시지를 고친다. 추천할 지점이 없어도 안내 메시지를 올려 같은 날 다시 시도하지 않는다.
- 피드백 DM은 Slack 계정이 연결된 활성 멤버 중 오늘 패스하지 않고 DM 수신을 끄지 않은 사람에게 하루 한 번 보낸다.
- 공휴일은 한국 공휴일(`date-holidays`의 public 유형)만 본다. 다른 나라는 아직 설정할 수 없다.
- Slack 표시 이름은 1시간 캐시한다. 본인 확인을 기다리는 동작은 프로세스 메모리에 10분 보관한다(재시작하면 사라짐).
- 확정 없이 피드백이 먼저 오면 그 지점을 방문으로 기록하고, 이미 방문이 있으면 바꾸지 않는다 (정정은 `report_visit`).
