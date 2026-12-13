# JMC

**JMC**는 "점심 메뉴 추천" 또는 "저녁 메뉴 추천"이에요. 팀이 직접 호스팅하는 오픈소스 메뉴 추천 도구예요.

- 회사 주변 지점을 지도 API(카카오)로 가져오거나 직접 입력해요.
- 거리, 가격, 평점, 방문 빈도를 종합하고, 최근 간 곳과 같은 장르는 쿨타임을 걸어서 매번 다른 곳을 확률적으로 추천해요.
- 자주 가는 곳을 선호하면서도, 탐험 쿼터로 덜 가본 곳을 꾸준히 섞어요.
- 팀원 각자의 피드백을 다음 추천에 반영해요.

> 현재 1차 구현 단계예요. CLI로 모든 기능을 쓸 수 있고, Slack·MCP 연동은 아직 없어요.
> 설계와 구현 현황은 [docs/DESIGN.md](docs/DESIGN.md)에 있어요.

## 요구 사항

- Node.js 24 이상
- pnpm (`corepack pnpm`으로도 실행 가능)
- 카카오 지도 연동을 쓰려면 카카오 REST API 키 (`KAKAO_REST_API_KEY`)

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
src/adapters   CLI (이후 Slack, MCP)
```
