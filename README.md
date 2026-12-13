# JMC

**JMC**는 "점심 메뉴 추천" 또는 "저녁 메뉴 추천"이에요. 팀이 직접 호스팅하는 오픈소스 메뉴 추천 도구예요.

- 회사 주변 지점을 지도 API(카카오)로 가져오거나 직접 입력해요.
- 거리, 가격, 평점, 방문 빈도를 종합하고, 최근 간 곳과 같은 장르는 쿨타임을 걸어서 매번 다른 곳을 확률적으로 추천해요.
- 자주 가는 곳을 선호하면서도, 탐험 쿼터로 덜 가본 곳을 꾸준히 섞어요.
- 팀원 각자의 피드백을 다음 추천에 반영해요.

> CLI, Slack 봇, MCP(Claude·Codex)로 쓸 수 있어요.
> 설계와 구현 현황은 [docs/DESIGN.md](docs/DESIGN.md)에 있어요.

## 요구 사항

- Node.js 24 이상
- pnpm (`corepack pnpm`으로도 실행 가능)
- 카카오 지도 연동을 쓰려면 카카오 REST API 키 (`KAKAO_REST_API_KEY`)
- Slack 봇을 쓰려면 봇 토큰과 앱 토큰 (아래 Slack 절)

## 시작하기

```bash
corepack pnpm install
corepack pnpm build

node dist/cli.mjs init --team 우리팀 --user 홍길동
node dist/cli.mjs location set --lat 37.5 --lng 127.03   # 또는 location set "주소" (카카오 키 필요)
node dist/cli.mjs place add --name 할매국밥 --genre korean --distance-m 150 --price-max 10000
node dist/cli.mjs place import --radius 700 --dry-run     # 카카오 키 필요
node dist/cli.mjs today open
node dist/cli.mjs pick 국밥
node dist/cli.mjs feedback 국밥 --rating 4 --tag salty
```

데이터는 기본적으로 `~/.jmc/`에 저장돼요. `JMC_HOME` 환경변수로 바꿀 수 있어요.

## 주요 명령

| 명령 | 설명 |
|---|---|
| `jmc today` / `today open` / `today reroll` | 오늘 상태, 추천 카드 만들기, 다시 뽑기 |
| `jmc pick <지점>` | 오늘 갈 곳 확정 (팀원 누구나) |
| `jmc feedback <지점> --rating 4 --tag salty` | 피드백 |
| `jmc rec --exclude-genres chinese` | 즉석 추천 |
| `jmc explain <지점>` | 추천 확률과 점수 요소 |
| `jmc place add/list/show/edit/remove/import` | 지점 관리 |
| `jmc ban add <지점> --days 14` | 기간 한정 숨김 |
| `jmc member add/list/role/remove`, `jmc team create/list` | 팀원과 팀 관리 |
| `jmc stats`, `jmc history` | 통계와 기록 |
| `jmc undo` | 직전 변경 되돌리기 |
| `jmc tools --json` | 도구 목록과 입력 스키마 (Slack·MCP와 공유) |

지점 이름은 오타나 초성으로 입력해도 돼요 (`jmc pick ㅎㅁㄱㅂ`).

## Slack

1. https://api.slack.com/apps 에서 **Create New App → From an app manifest**를 고르고 [docs/slack-app-manifest.yaml](docs/slack-app-manifest.yaml)을 붙여 넣어요.
2. **Basic Information → App-Level Tokens**에서 `connections:write` 범위로 앱 토큰(`xapp-…`)을 만들어요.
3. **Install App**으로 워크스페이스에 설치하고 봇 토큰(`xoxb-…`)을 복사해요.
4. 토큰을 저장하고 실행해요. 값을 비워 두면 입력을 숨겨서 물어보고 OS 키체인에 저장해요. 환경변수(`SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `ANTHROPIC_API_KEY`)로 둬도 돼요. 토큰은 저장소나 설정 예시에 넣지 마세요.

```bash
jmc config set slack.bot_token
jmc config set slack.app_token
jmc config set anthropic.api_key   # 선택. 없으면 버튼과 짧은 답장만 이해해요
jmc serve
```

5. 점심 채널에 봇을 초대하고 `/jmc connect 우리팀`을 실행해요. 근무일 점심 시각(기본 12:00)에 카드가, 피드백 시각(기본 13:30)에 DM이 가요.

- 카드의 버튼을 누르거나 스레드에 `2번`, `오늘은 국밥 감`, `중식 말고 다시`, `패스`라고 답장해요.
- 처음 반응한 사람은 자동으로 팀원이 돼요. CLI에서 이름만 등록해 둔 팀원과 이름이 같으면 본인인지 물어보고 연결해요.
- LLM은 `ANTHROPIC_API_KEY` → `OPENAI_API_KEY` → 로컬 Ollama 순으로 자동 감지해요. `JMC_LLM_PROVIDER`, `JMC_LLM_MODEL`로 바꿀 수 있어요. `jmc doctor`로 확인해요.

## 키와 설정

`jmc config list`로 모든 키와 값의 출처를 볼 수 있어요. 우선순위는 명령 옵션 > 환경변수 > 저장한 값이에요.

- 비밀 값(API 키, 토큰)은 OS 키체인에 저장해요. 키체인이 없는 서버나 Docker에서는 `$JMC_HOME/secrets.json`(권한 600)에 저장하고, `JMC_SECRET_STORE=file`로 강제할 수도 있어요.
- LLM: `llm.provider`(anthropic, openai, ollama, none), `llm.model`, `llm.two_stage`(auto, on, off).
- Ollama: `ollama.host`, `ollama.num_ctx`(기본 8192), `ollama.keep_alive`(기본 5m). 작은 로컬 모델은 자동으로 2단계 파싱(도구 고르기 → 입력 채우기)을 써요.
- `jmc llm test "오늘은 국밥 감"`으로 메시지가 어떤 도구 호출이 되는지 실행 없이 확인할 수 있어요.

## MCP (Claude, Codex)

**같은 PC에서** (DB가 이 PC에 있을 때): 설정의 멤버로 실행돼요.

```json
{ "mcpServers": { "jmc": { "command": "jmc", "args": ["mcp"] } } }
```

**원격 서버에 붙기**: 서버에서 `jmc serve --mcp-http`를 켜고(기본 127.0.0.1:8787, 외부에 열려면 `--host 0.0.0.0`과 HTTPS 프록시), 각자 토큰을 받아요. 토큰은 Slack `/jmc token` 또는 `jmc token issue`로 발급하고, 발급할 때 한 번만 보여요.

```json
{
  "mcpServers": {
    "jmc": {
      "command": "jmc",
      "args": ["mcp", "--server", "https://<서버 주소>/mcp"],
      "env": { "JMC_TOKEN": "<토큰>" }
    }
  }
}
```

원격 MCP를 직접 지원하는 클라이언트는 `https://<서버 주소>/mcp`에 `Authorization: Bearer <토큰>` 헤더로 연결해요. 토큰 관리는 `jmc token list`, `jmc token revoke <ID>`로 해요.

## 개발

```bash
corepack pnpm dev -- today          # tsx로 소스에서 바로 실행
corepack pnpm test                  # vitest
corepack pnpm typecheck             # tsc
corepack pnpm lint                  # biome
corepack pnpm db:generate           # 스키마 변경 후 마이그레이션 생성
```

구조:

```
src/core       추천 알고리즘 (순수 함수)
src/domain     장르, 피드백 측면, 설정 스키마
src/store      DB 스키마와 연결
src/services   DB에서 추천 입력 조립, 검색, 방문 처리
src/tools      도구 레지스트리와 도구 정의 (Slack·MCP·CLI 공통)
src/providers  지도 공급자 (카카오)
src/adapters   CLI, Slack, MCP
src/llm        답장 규칙 파서, LLM 파싱 (1단계·2단계, Anthropic·OpenAI·Ollama)
src/keys.ts    설정과 비밀 값 (OS 키체인)
src/scheduler  팀별 점심 카드·피드백 DM 시각
```
