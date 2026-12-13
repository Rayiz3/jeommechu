# JMC 설계 문서

> 상태: 초안 (마지막 갱신 2026-12-13: 2단계 LLM 파싱, Ollama 네이티브 연동, 키 관리(`jmc config`), 개인 토큰, MCP(stdio·원격) 구현)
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
- 쿼리당 결과 수 상한이 있으므로 넓은 반경은 격자로 나눠 여러 번 조회한다.
- 네이버 지역 검색은 한 번에 받는 결과가 매우 적어 대량 수집에 불리하다.
- 두 API 모두 가격과 평점은 제공하지 않는다. 가격대는 사용자 입력과 피드백으로 채운다.
- 지도 공급자는 플러그인으로 교체할 수 있게 한다.

---

## 3. 데이터 모델 (제안)

| 엔티티             | 주요 필드                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| `team`             | 이름, Slack 채널, 위치(lat/lng), 설정                                                                         |
| `member`           | 팀, Slack user ID(팀 안에서 유일), 역할(admin/member), 개인 설정, `deactivated_at`(팀에서 빠짐)                |
| `place`            | 이름, 장르, 위치, 거리, 가격대(manual/estimated), 영업시간, 대기(estimated), 지도 출처 ID, 메모, `removed_at` |
| `daily_session`    | 팀, 날짜, 제시된 후보(노출 이력), 확정 지점, 확정한 멤버, 상태                                                |
| `visit`            | 팀, 지점, 날짜, 근거(점심 확정/피드백/정정), 출처                                                             |
| `feedback`         | 멤버, 지점, 날짜, 평점, aspects[], 메모, 출처                                                                 |
| `ban`              | 팀 또는 멤버, 지점, `ban_until`                                                                               |
| `pending_feedback` | 멤버, 날짜, 상태(open/closed/expired)                                                                         |
| `event`            | 모든 변경의 이벤트 로그: actor, 도구 이름, 입력, 결과, 출처(slack/mcp/cli), 원문 메시지, 파싱 결과            |
| `api_token`        | 멤버, 해시, 만료                                                                                              |
| `confirm_token`    | actor, 대기 중인 작업, 만료                                                                                   |

- 지점 속성 중 사용자가 직접 넣은 값(`manual`)과 피드백에서 추정한 값(`estimated`)은 필드마다 따로 저장한다. manual이 있으면 manual을 우선한다.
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
- 영업시간 외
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
- 쿨타임은 팀 방문 기록 기준으로 적용한다. 개인이 따로 다녀온 곳은 그 사람 점수에만 약하게 반영한다.

### 4.9 신호의 해석

| 신호                             | 반영                                                     |
| -------------------------------- | -------------------------------------------------------- |
| 방문                             | last_visit, 감쇠 방문수, 장르 누적 g                     |
| 평점                             | 그 멤버의 개인 선호, 지점의 베이지안 평점                |
| 지점 속성 태그 (비쌈, 웨이팅 등) | 지점의 estimated 속성 (공유 사실)                        |
| 추천했지만 선택되지 않음         | 노출 이력만 기록. 가중치에는 반영하지 않거나 아주 약하게 |
| 피드백 무응답                    | 정보 없음. 중립 점수로 채우지 않는다                     |
| 밴                               | 하드 필터                                                |

### 4.10 파라미터 튜닝

τ, α, ε, T 등은 시뮬레이터(`jmc simulate`)로 가상 사용자 60일을 돌려 튜닝한다. 볼 지표는 다음과 같다.

- 같은 지점 재방문 간격 분포
- 장르 연속 횟수
- 커버리지 (풀 중 한 번이라도 추천된 비율)
- 상위 5곳 점유율

시뮬레이션 결과는 기본값의 근거로 문서화한다.

---

## 5. Slack 흐름

알림은 두 가지다.

### 5.1 점심 알림과 추천

팀 채널에 카드를 올린다.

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
| "오늘 도시락"                       | 개인 패스                                                   |
| "그냥 김밥천국 가자"                | 목록 밖 지점: 검색해서 매칭하고 확정, 없으면 지점 등록 제안 |

### 5.2 점심 후 피드백

- 팀원별 **DM**으로 보낸다. 채널보다 솔직한 평가를 얻기 쉽다.
- 확정 결과로 미리 채운 질문을 보낸다.

  ```
  오늘 OO국밥 가셨나요?
  [네]  [다른 곳]  [안 먹음/따로]
  → (네) ★1~5   태그: [맛있음] [짰음] [비쌈] [양 많음] [웨이팅]
  ```
- 버튼만으로 끝나게 하고, 자연어 답장도 받는다.
- **독촉하지 않는다.** 피드백은 필수가 아니다. pending은 다음 날 점심 알림 때 조용히 만료된다.
- 늦게 온 피드백("어제 거 별로였어")도 날짜를 해석해서 받는다.
- 개인별로 피드백 DM 수신을 끌 수 있다.

### 5.3 방문과 평가의 분리

피드백이 필수가 아니므로, 방문 기록을 피드백에만 의존하면 쿨타임이 동작하지 않는다.

| 구분                  | 출처                                                                                                                                | 반영 대상           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 방문 (팀 사실)        | 점심 확정이 방문이 됨. 확정이 없어도 피드백에서 간 곳을 밝히면 방문으로 기록. 피드백에서 누구 한 명이라도 "다른 곳"이라고 하면 정정 | 쿨타임, 방문 빈도   |
| 평가 (개인)           | 피드백                                                                                                                              | 개인 선호 → 팀 합산 |
| 지점 속성 (공유 사실) | 피드백 태그                                                                                                                         | 지점 estimated 속성 |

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
- 앱은 [docs/slack-app-manifest.yaml](slack-app-manifest.yaml)로 만든다.
- `/jmc connect <팀 이름>`으로 채널을 팀에 연결한다. 새 팀이면 실행한 사람이 관리자, 기존 팀이면 그 팀 관리자만 연결할 수 있다(이름만 있는 관리자는 본인 확인 후 연결).
- `/jmc today`(카드 지금 올리기), `/jmc feedback`(피드백 DM 지금 보내기, 관리자), `/jmc help`. 그 밖의 텍스트는 멘션처럼 처리한다.
- 답장 처리 순서: 짧은 답장 규칙(`2번`, 지점 이름, `다시`, `중식 말고 다시`, `패스`) → LLM(설정된 경우) → 안내. 규칙만으로도 점심 흐름은 동작한다.
- 피드백 DM은 별점(라디오)과 태그(체크박스, 최대 10개)를 고른 뒤 *보내기*로 한 번에 저장한다. 확정 지점이 없으면 후보 버튼과 "다른 곳"으로 어디 갔는지 먼저 묻는다. DM에 지점 이름만 보내면 방문으로 기록하고 별점 양식을 다시 보낸다.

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
| 점심 카드 스레드  | confirm_choice, reroll_today, skip_today, search_places, add_place |
| 피드백 DM         | report_visit, submit_feedback, search_places, undo                 |
| 봇 멘션 / 일반 DM | 권한 내 전체                                                       |

### 6.5 안전장치

- 원문과 파싱 결과를 이벤트 로그에 함께 저장한다.
- 가벼운 변경(평점 등)은 즉시 반영하고 "반영했어요 (되돌리기)" 버튼을 단다.
- 영향이 큰 변경(밴, 제거, 팀 설정)은 2단계 확인을 거친다.
- "아니 그거 말고 순대국집" 같은 정정은 undo 후 재적용으로 처리한다.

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
| `get_today`                           | 오늘 추천, 확정 지점과 확정한 멤버, 내 피드백 대기, 팀 피드백 응답 수                              |
| `search_places(query, filters?)`      | 이름·장르·표현으로 지점 찾기                                                                       |
| `list_places(filters?, sort?, page?)` | 풀 목록                                                                                            |
| `get_place(place_id)`                 | 속성(manual/estimated), 평점, 방문 이력, 쿨타임 상태                                               |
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
| `skip_today`                      | 개인 패스                                                               |

**방문과 피드백 (write)**

| 도구                                                          | 설명                        |
| ------------------------------------------------------------- | --------------------------- |
| `report_visit(place_id, date?)`                               | 방문 기록, 확정된 방문 정정 |
| `submit_feedback(place_id, date?, rating?, aspects[], note?)` | 개인 평가와 지점 속성 신호  |

**지점 관리**

| 도구                                          | 효과         | 설명                                       |
| --------------------------------------------- | ------------ | ------------------------------------------ |
| `add_place(manual \| map_ref)`                | write        | 직접 입력 또는 지도 결과로 추가, 중복 검사 |
| `import_places(center?, radius, categories?)` | write (확인) | 지도 API로 일괄 수집, 미리보기 후 확정     |
| `update_place(place_id, patch)`               | write        | 속성 수정 (manual 값)                      |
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

1. 스케줄러가 팀원별 `pending_feedback`을 만든다.
2. 어느 채널로 응답하든 같은 도구가 실행되고 그 멤버의 pending이 닫힌다.
3. 같은 날 다른 채널로 다시 응답하면 수정으로 처리한다(같은 멤버, 지점, 날짜면 덮어쓰기).
4. Slack 카드를 갱신해 **요약만** 보여준다. 예: "피드백 3명 · 평균 ★3.7 · 짰음 1". 누가 어떤 평가를 했는지, 어느 채널로 답했는지는 표시하지 않는다.
5. 이벤트에 `source`를 기록한다.

### 8.3 사용자 식별

- **개인 토큰** (기본): Slack `/jmc token` 또는 `jmc token issue`로 발급하고 MCP 설정에 넣는다.
  - 형식 `jmc_…`, 발급할 때 한 번만 보여 주고 DB에는 SHA-256 해시만 저장한다. 기본 유효 기간 90일(`--days 0`이면 무기한).
  - `jmc token list`, `jmc token revoke <ID 또는 앞부분>`. 본인 토큰은 본인이, 팀의 모든 토큰은 관리자가 폐기할 수 있다.
  - 멤버가 비활성이 되면 그 멤버의 토큰은 바로 쓸 수 없다. 멤버를 삭제하면 토큰도 지운다.
- **OAuth**: claude.ai나 ChatGPT 커넥터에 원격 MCP로 붙일 때의 정석. 구현량이 늘어 선택 기능으로 둔다.
- MCP로만 쓰는 팀원은 관리자가 `add_member`로 추가하고 `jmc token issue --user <이름>`으로 토큰을 만들어 준다. 토큰이 그 멤버에 묶인다.
- Slack 계정과 멤버의 연결은 5.4절.

### 8.4 연결 방식

구현 (2026-12-13):

- `jmc mcp`: stdio MCP. `--server` 없이 실행하면 이 PC의 DB에 설정의 멤버(`--as`로 변경)로 붙는다. 개인용이나 서버 PC에서 쓴다.
- `jmc mcp --server <원격 /mcp 주소> --token <토큰>`(또는 `JMC_TOKEN`): stdio 프록시. 별도 HTTP API를 두지 않고 원격 서버의 MCP 엔드포인트로 도구 목록과 호출을 그대로 전달한다.
- `jmc serve --mcp-http [--port 8787] [--host 127.0.0.1]`: 원격 MCP(Streamable HTTP, `/mcp`). 상태 없는(stateless) 모드로 요청마다 `Authorization: Bearer <토큰>`을 확인하고 그 멤버로 실행한다. `/healthz`는 상태 확인용이다. 기본은 127.0.0.1에만 열고, 외부에 열 때는 HTTPS 프록시 뒤에 둔다.
- 도구는 레지스트리 전체를 그대로 노출한다. `readOnlyHint`, `destructiveHint`를 붙이고, 결과는 한국어 요약과 JSON을 함께 준다. 2단계 확인이 필요하면 `structuredContent`에 `requires_confirmation`, `token`, `summary`를 담아 돌려준다.

| 방식                                                                     | 클라이언트                               | 노출 범위                                                                              |
| ------------------------------------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------------- |
| **로컬 stdio 프록시** (기본): 사용자 PC의 `jmc mcp`가 서버 HTTP API 호출 | Claude Desktop, Claude Code, Codex CLI   | 사내망·VPN(Tailscale 등) 접근이면 충분                                                 |
| **원격 MCP** (선택): 서버가 Streamable HTTP 제공                         | 위 + claude.ai 웹·모바일, ChatGPT 커넥터 | 공급자 서버가 접속하므로 인터넷에 노출된 HTTPS 필요 (Cloudflare Tunnel 등) + 인증 필수 |

두 방식은 같은 도메인 API를 호출하며 전송 계층만 다르다.

---

## 9. CLI

### 9.1 공통 규칙

```
jmc <그룹> <동작> [인자] [옵션]

  --team <name>   대상 팀 (init에서는 만들 팀 이름)
  --as <member>   다른 멤버로 실행 (로컬 테스트용)
  --json          JSON 출력
  --yes, -y       2단계 확인 건너뛰기
  --config <path> 설정 파일 (기본: $JMC_HOME/config.json, JMC_HOME 기본값 ~/.jmc)
  --server <url>  원격 서버 모드 (미구현)
  --token <t>     원격 인증 (미구현)
```

- `<place>`는 ID 또는 이름. 모호하면 터미널에서는 선택, 비대화형에서는 후보와 함께 에러.
- 파괴적 명령은 `[y/N]` 프롬프트. 비대화형에서는 `--yes` 없으면 거부.
- 도구와 1:1인 명령의 옵션은 도구 스키마에서 자동 생성한다. 필드 `price_min`은 `--price-min`이 된다.
- 범위(scope)는 전역 `--team`과 겹치지 않도록 `--scope team|me`로 지정한다.

### 9.2 명령 목록

**운영 (CLI 전용)**

```bash
jmc init --team <팀> --user <이름> [--db <경로>] [--timezone Asia/Seoul]
jmc doctor                                 # 키, DB, Slack, 스케줄러 점검
jmc serve [--no-slack] [--no-scheduler] [--mcp-http --port 8787 --host 127.0.0.1]
          [--llm-provider <p>] [--llm-model <m>] [--two-stage auto|on|off]
jmc mcp [--server <url> --token <t>]       # stdio MCP (로컬 DB 또는 원격 프록시)
jmc llm test [메시지] [--context card|dm|mention] [--two-stage on]   # 파싱만, 실행 안 함
jmc config list | get <key> [--show] | set <key> [value] [--stdin] | unset <key>
jmc migrate
jmc backup [file] | jmc restore <file>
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
jmc token list [--all] | jmc token revoke <id>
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
jmc place remove <place> [--reason]
jmc place restore <place>
jmc place purge <place>                    # CLI 전용, admin
jmc place export [--format csv|json]
jmc place load <file> [--dry-run]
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
jmc history [--scope team|me] [--period 7d|30d|90d|365d|all]
```

**통계와 설정**

```bash
jmc stats [--scope team|me] [--place <place>] [--period …] [--metrics …]
jmc settings show [--scope team|me]
jmc settings set <key> <value> [--scope team|me]
#   me: temperature, max_distance, budget, feedback_dm
#   team: lunch_time, feedback_time, workdays(mon-fri), recommend_count, max_distance, algo.<파라미터>
```

**기록과 되돌리기**

```bash
jmc log [--limit 20]
jmc undo [event_id]
```

**개발과 튜닝 (CLI 전용)**

```bash
jmc simulate --days 60 [--users 4] [--seed 1] [--params params.yaml] [--report out.html]
jmc notify test lunch|feedback [--to me]
jmc tools [--json]                         # 도구 목록과 스키마
jmc tool <name> [json]                     # 도구를 JSON 입력으로 직접 호출
jmc llm eval [--model <모델>] [--set <평가세트>]   # 파싱 정확도 평가 (12.6절)
```

### 9.3 사용 예

```bash
jmc init --team 우리팀 --user 홍길동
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

- **팀별**: 점심 시각, 피드백 시각, 근무 요일, 공휴일 건너뛰기, 시간대.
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
| HTTP        | Hono                                       | 내부 API(stdio 프록시용)와 원격 MCP 엔드포인트                                |
| 스케줄러    | croner                                     | 시간대 지원 cron, 프로세스 내장                                               |
| 날짜·시간대 | date-fns + @date-fns/tz                    |                                                                               |
| 공휴일      | date-holidays                              | 한국 공휴일 건너뛰기                                                          |
| 한글 검색   | es-hangul                                  | 초성 검색, 자모 분해로 지점 매칭                                              |
| 난수        | 시드 고정 PRNG (pure-rand 또는 mulberry32) | 추천 재현, 테스트, `--seed`                                                   |
| 지도        | 카카오 로컬 REST API (fetch 직접 호출)     | 장소 검색, 주소→좌표 변환                                                     |
| CLI         | commander + @clack/prompts                 | 도구 스키마에서 옵션 자동 생성, `jmc init` 대화형 설정                        |
| 키 저장     | @napi-rs/keyring                           | OS 키체인                                                                     |
| 로깅        | pino                                       |                                                                               |
| 테스트      | vitest                                     |                                                                               |
| 린트·포맷   | Biome                                      |                                                                               |
| 빌드        | tsdown (또는 tsup)                         |                                                                               |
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
│  │  ├─ mcp/        # stdio와 HTTP 전송
│  │  ├─ http/       # Hono 내부 API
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
- Docker로 실행하면 호스트 환경변수가 전달되지 않는다. `compose.yaml`의 `environment`나 `.env`로 넘긴다.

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

```bash
jmc config set anthropic.api_key  # 값을 비우면 입력을 숨겨서 물어봄
jmc config set llm.model claude-haiku-5-5
jmc config list                   # 값(비밀은 가림)과 출처
jmc config unset anthropic.api_key
```

- 비밀 값은 OS 키체인(`@napi-rs/keyring`, 서비스 이름 `jmc`)에 저장한다. `JMC_HOME`을 바꾸면 서비스 이름에 해시를 붙여 기본 항목과 섞이지 않게 한다.
- 키체인을 쓸 수 없거나 `JMC_SECRET_STORE=file`이면 `$JMC_HOME/secrets.json`(권한 600)에 저장한다. 비밀이 아닌 값은 `config.json`의 `settings`에 둔다.
- 명령줄 인자로 비밀 값을 주면 셸 기록에 남는다고 경고한다. `--stdin`도 지원한다.
- 대화형 `jmc init`의 LLM 설정 단계는 아직 없다.

- 키는 OS 키체인(Windows 자격 증명 관리자, macOS 키체인, Linux Secret Service)에 저장하는 것을 기본으로 한다.
- 키체인을 쓸 수 없는 서버나 Docker 환경에서는 권한을 제한한 설정 파일이나 `.env`에 저장한다.
- 프로그램이 시스템 환경변수를 직접 바꾸지 않는다(예: `setx`). 필요하면 사용자가 설정하도록 안내만 한다.

### 12.4 기본 모델

- 파싱용 기본 모델은 Claude Haiku 5.5(`claude-haiku-5-5`). 구조화 추출에는 작은 모델로 충분하고 호출 빈도가 낮아 비용이 작다.
- `llm.provider`, `llm.model`로 OpenAI나 로컬 Ollama로 교체할 수 있다.
- 작은 로컬 모델을 위해 "라우팅 → 의도별 스키마" 2단계 파싱을 둔다 (6.1절). Ollama는 기본으로 켜진다.
- OpenAI 기본 모델 `gpt-5-mini`와 Ollama 기본 모델 `qwen3:8b`는 실제로 검증하지 않은 값이다. `llm.model`로 바꾼다.

### 12.5 로컬 모델 (Ollama)

JMC의 LLM 작업은 범위가 좁다(짧은 한국어 메시지, 맥락별 도구 4~6개, 코드가 좁힌 지점 후보). 그래서 범용으로 Haiku급인 30B급까지 갈 필요 없이, 도구 호출을 잘하는 8~14B급으로 충분할 것으로 본다. 실제 적합성은 12.6절 평가 세트로 확인한다.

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

- 실제 Slack 메시지 같은 예시(약 100개)와 기대하는 도구 호출을 정답으로 둔다.
- `jmc llm eval --model <모델>`로 모델별 정확도를 비교한다.
- 프롬프트나 도구 설명을 바꿀 때 회귀 테스트로도 쓴다.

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

### 13.2 데이터로 정할 항목

결정 방법은 정해졌고, 구현 후 결과로 값을 정한다.

| 항목                                     | 결정 방법               |
| ---------------------------------------- | ----------------------- |
| 알고리즘 파라미터 기본값 (τ, α, ε, T 등) | 시뮬레이터 (4.10절)     |
| 로컬 모델 권장 목록                      | 파싱 평가 세트 (12.6절) |

---

## 14. 구현 현황

> 이 장은 구현이 진행될 때마다 갱신한다.

### 14.1 1차 구현 (2026-12-13)

| 영역 | 상태 | 위치 |
|---|---|---|
| core 추천 엔진 (필터, 점수, 쿨타임, softmax, 탐험 크레딧, 다양성, 팀 합산) | 완료, 단위 테스트 | `src/core` |
| 저장소 (SQLite + Drizzle, 마이그레이션) | 완료 | `src/store`, `drizzle/` |
| 도구 레지스트리 (검증, 권한, 2단계 확인, 이벤트 로그, undo) | 완료, 통합 테스트 | `src/tools` |
| 도구 30개 (7.2절 전체 + `search_map`, `open_today`) | 완료 | `src/tools/defs` |
| 팀원 관리 도구, Slack 신원 서비스 (자동 등록, 연결, 비활성, 채널 연결) | 완료, 통합 테스트 | `src/tools/defs/members.ts`, `src/services/members.ts` |
| Slack 어댑터 (카드, 버튼, 스레드 답장, 멘션, DM, 피드백 DM, `/jmc`, 확인·되돌리기 버튼) | 완료, 가짜 Slack 클라이언트로 통합 테스트. **실제 Slack 워크스페이스에서는 미검증** | `src/adapters/slack` |
| 스케줄러 (1분 간격, 근무일·한국 공휴일, 늦은 시작 시 피드백 시각 전까지 카드 발송) | 완료, 단위 테스트 | `src/scheduler` |
| 답장 규칙 파서, LLM 도구 호출 파싱 (Anthropic, OpenAI, Ollama 자동 감지) | 완료. LLM은 가짜 모델로만 테스트, **실제 모델 미검증** | `src/llm` |
| `jmc serve`, `jmc doctor`의 Slack·LLM 점검 | 완료 | `src/adapters/cli` |
| 2단계 LLM 파싱, Ollama 네이티브 연동 (`num_ctx`, `keep_alive`, `format`), `jmc llm test` | 완료, 가짜 백엔드로 테스트. **실제 모델 미검증** | `src/llm` |
| 키 관리 (OS 키체인, `secrets.json` 대체, `jmc config`) | 완료, 단위 테스트. Windows 키체인 동작 확인 | `src/keys.ts` |
| 개인 토큰 (`jmc token`, Slack `/jmc token`) | 완료, 통합 테스트 | `src/services/tokens.ts` |
| MCP (stdio 로컬, stdio 원격 프록시, Streamable HTTP + Bearer 토큰) | 완료. 테스트와 빌드한 CLI로 세 방식 모두 확인. **Claude/Codex 클라이언트에서는 미검증** | `src/adapters/mcp` |
| 카카오 지도 (주변 일괄 수집, 키워드 검색, 주소 변환) | 작성, **실제 API 미검증** (키 필요) | `src/providers/map` |
| CLI (9장 대부분) | 완료 | `src/adapters/cli` |

### 14.2 아직 없는 것

- 피드백 DM 수신 거부 버튼 (지금은 `jmc settings set feedback_dm false`)
- CLI 전역 원격 모드 (`--server`, `--token`: 일반 명령을 원격 서버로 보내기). MCP만 원격 프록시가 된다
- OAuth (claude.ai·ChatGPT 커넥터용), 대화형 `jmc init` LLM 설정 단계
- 팀원별 `pending_feedback` (8.2절). 지금은 DM 발송 여부만 세션에 남긴다
- `jmc llm eval` (파싱 평가 세트)
- 시뮬레이터 (`jmc simulate`)
- `migrate`(열 때 자동 적용됨), `backup/restore`, `team show`, `place purge/export/load`, `notify test`
- 영업시간 필터 (`hours`는 자유 텍스트로만 저장)
- 개인 방문(팀과 따로 간 곳)의 개인 쿨타임 반영
- CLI 옵션 설명 일부가 도구 스키마의 영어 설명을 그대로 씀

### 14.3 구현하며 정한 세부 사항

- 지점 쿨타임과 방문 빈도는 팀 방문(하루 하나)만 쓴다.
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
