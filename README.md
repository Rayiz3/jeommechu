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

node dist/cli.mjs init        # 처음이면 어떻게 쓸지 물어봐요 (팀 서버에 연결 / 이 PC를 서버로 / 혼자 써 보기)
# 묻지 않고 하려면: node dist/cli.mjs init --team 우리팀 --user 홍길동
node dist/cli.mjs location set --lat 37.5 --lng 127.03   # 또는 location set "주소" (카카오 키 필요)
node dist/cli.mjs place add --name 할매국밥 --genre korean --distance-m 150 --price-max 10000
node dist/cli.mjs place import --radius 700 --dry-run     # 카카오 키 필요
node dist/cli.mjs today open
node dist/cli.mjs pick 국밥
node dist/cli.mjs feedback 국밥 --rating 4 --tag salty
```

설정이 없는 PC에서 `jmc`만 쳐도 같은 질문이 시작돼요. 팀원 PC라면 "팀 서버에 연결"을 고르고 서버 주소와 Slack `/jmc token`으로 받은 토큰을 넣으면 끝이에요.

**누가 빠지거나 따로 먹을 때**: 카드 스레드에 "지수님은 오늘 같이 안 먹어요"라고 쓰면(`jmc skip --member 지수`) 오늘 추천과 방문 기록에서 빠져요. "지수님은 따로 마라탕 먹었대"(`jmc visit 마라탕 --member 지수`)는 그 사람 기록에만 남아요. 추천은 오늘 모인 사람 각자가 최근에 먹은 곳을 피하고, 팀은 가 봤지만 안 가 본 사람이 있으면 "지수님은 아직 안 가 봤어요"라고 알려 줘요.

데이터는 기본적으로 `~/.jmc/`에 저장돼요. `JMC_HOME` 환경변수로 바꿀 수 있어요.

## 주요 명령

| 명령 | 설명 |
|---|---|
| `jmc today` / `today open` / `today reroll` | 오늘 상태, 추천 카드 만들기, 다시 뽑기 |
| `jmc pick <지점>` | 오늘 갈 곳 확정 (팀원 누구나) |
| `jmc feedback <지점> --rating 4 --tag salty` | 피드백 (`feedback pending`으로 밀린 피드백 보기) |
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

1. **[Slack 앱 만들기](https://api.slack.com/apps?new_app=1&manifest_json=%7B%22display_information%22%3A%7B%22name%22%3A%22JMC%22%2C%22description%22%3A%22%ED%8C%80%20%EC%A0%90%EC%8B%AC%20%EB%A9%94%EB%89%B4%20%EC%B6%94%EC%B2%9C%22%2C%22background_color%22%3A%22%232f6f4f%22%7D%2C%22features%22%3A%7B%22bot_user%22%3A%7B%22display_name%22%3A%22JMC%22%2C%22always_online%22%3Atrue%7D%2C%22app_home%22%3A%7B%22messages_tab_enabled%22%3Atrue%2C%22messages_tab_read_only_enabled%22%3Afalse%7D%2C%22slash_commands%22%3A%5B%7B%22command%22%3A%22%2Fjmc%22%2C%22description%22%3A%22%EC%B1%84%EB%84%90%20%EC%97%B0%EA%B2%B0%2C%20%EC%98%A4%EB%8A%98%20%EC%B9%B4%EB%93%9C%2C%20%EB%8F%84%EC%9B%80%EB%A7%90%22%2C%22usage_hint%22%3A%22connect%20%3C%ED%8C%80%20%EC%9D%B4%EB%A6%84%3E%20%7C%20time%20%7C%20today%20%7C%20feedback%20%7C%20token%20%7C%20login%20%7C%20help%22%2C%22should_escape%22%3Afalse%7D%5D%7D%2C%22oauth_config%22%3A%7B%22scopes%22%3A%7B%22bot%22%3A%5B%22app_mentions%3Aread%22%2C%22channels%3Aread%22%2C%22groups%3Aread%22%2C%22channels%3Ahistory%22%2C%22groups%3Ahistory%22%2C%22im%3Ahistory%22%2C%22im%3Awrite%22%2C%22chat%3Awrite%22%2C%22commands%22%2C%22users%3Aread%22%5D%7D%7D%2C%22settings%22%3A%7B%22event_subscriptions%22%3A%7B%22bot_events%22%3A%5B%22app_mention%22%2C%22message.channels%22%2C%22message.groups%22%2C%22message.im%22%2C%22member_left_channel%22%5D%7D%2C%22interactivity%22%3A%7B%22is_enabled%22%3Atrue%7D%2C%22socket_mode_enabled%22%3Atrue%2C%22org_deploy_enabled%22%3Afalse%2C%22token_rotation_enabled%22%3Afalse%7D%7D)**를 눌러요. 설정이 미리 채워져 있어서 워크스페이스만 고르고 **Create**를 누르면 돼요.
   - 링크가 안 열리면 https://api.slack.com/apps 에서 **Create New App → From an app manifest**를 고르고 [docs/slack-app-manifest.yaml](docs/slack-app-manifest.yaml)을 붙여 넣어요.
   - 같은 링크는 `jmc slack app-link`(브라우저로 열기: `--open`)로도 볼 수 있고, `jmc init`에서 "이 PC를 팀 서버로"를 고르면 안내해요.
2. **Basic Information → App-Level Tokens**에서 `connections:write` 범위로 앱 토큰(`xapp-…`)을 만들어요.
3. **Install App**으로 워크스페이스에 설치하고 봇 토큰(`xoxb-…`)을 복사해요.
4. 토큰을 저장하고 실행해요. 값을 비워 두면 입력을 숨겨서 물어보고 OS 키체인에 저장해요. 환경변수(`SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `ANTHROPIC_API_KEY`)로 둬도 돼요. 토큰은 저장소나 설정 예시에 넣지 마세요.

```bash
jmc config set slack.bot_token
jmc config set slack.app_token
jmc config set anthropic.api_key   # 선택. 없으면 버튼과 짧은 답장만 이해해요
jmc serve
```

5. 점심 채널에 봇을 초대하고 `/jmc connect 우리팀`을 실행해요. 근무일 점심 시각(기본 12:00)에 추천 카드가, 그 1시간 30분 뒤에 후기 질문 DM이 가요.

- 봇과 CLI가 보여 주는 문구는 [src/messages/](src/messages/index.ts)에 모여 있어요. Slack은 `slack.ts`, 터미널은 `cli.ts`, 공통 결과와 오류는 `tools.ts`·`errors.ts`예요. 고친 뒤 다시 빌드하면 반영돼요.
- 시각 바꾸기(관리자): `/jmc time 11:30`, `/jmc time 후기 2시간 뒤`, `/jmc time 후기 13:30`. `/jmc time`만 치면 지금 시각을 보여줘요.
- 후기 질문에는 버튼으로 답해도 되고, 그냥 DM으로 "4점, 좀 짰어요"처럼 답장해도 피드백으로 저장돼요. "안 먹었어요"는 건너뛰기예요.
- 답하지 않아도 다시 묻지 않아요. 후기 질문은 하루에 한 번만 가요.

- 카드의 버튼을 누르거나 스레드에 `2번`, `오늘은 국밥 감`, `중식 말고 다시`, `패스`라고 답장해요.
- 처음 반응한 사람은 자동으로 팀원이 돼요. CLI에서 이름만 등록해 둔 팀원과 이름이 같으면 본인인지 물어보고 연결해요.
- LLM은 `ANTHROPIC_API_KEY` → `OPENAI_API_KEY` → 로컬 Ollama 순으로 자동 감지해요. `JMC_LLM_PROVIDER`, `JMC_LLM_MODEL`로 바꿀 수 있어요. `jmc doctor`로 확인해요.

## 서버로 돌리기

JMC는 **항상 켜져 있는 팀 기기 한 대**(사무실 미니 PC, NAS, 라즈베리 파이, 작은 VPS 등)에서 서버로 돌리고, 팀원은 Slack과 원격 MCP로 쓰는 것을 전제로 해요. 개인 노트북에서 돌리면 그 노트북이 꺼질 때마다 모두가 못 써요.

**Docker (권장)**: 재부팅이나 오류 뒤에도 자동으로 다시 실행돼요.

```bash
docker compose run --rm jmc init --team 우리팀 --user 홍길동
docker compose run --rm jmc config set slack.bot_token    # 입력을 숨겨서 물어봐요. .env로 넣어도 돼요 (.env.example 참고)
docker compose run --rm jmc config set slack.app_token
docker compose run --rm jmc token issue                    # 내 MCP 토큰
docker compose up -d
docker compose logs -f
```

- 데이터(DB, 설정, 저장한 키)는 Docker 볼륨 `jmc-data`에 있어요.
- MCP 포트는 기본으로 이 기기(`127.0.0.1:8787`)에만 열려요. 사내망에서 바로 붙으려면 `compose.yaml`의 포트를 `"8787:8787"`로 바꾸고, 사무실 밖에서 쓰려면 HTTPS 터널이나 리버스 프록시 뒤에 두세요.
- 호스트에서 도는 Ollama를 쓰려면 `OLLAMA_HOST=http://host.docker.internal:11434`로 두세요.
- Windows·macOS에서는 Docker Desktop을 로그인할 때 시작하도록 설정해 두세요. Docker Desktop 없이 돌리려면 아래 "Docker 없이"를 보세요.

**Docker 없이 (터미널)**: Node.js만 있으면 돼요.

```bash
corepack pnpm install
corepack pnpm build
node dist/cli.mjs init --team 우리팀 --user 홍길동
node dist/cli.mjs config set slack.bot_token    # OS 키체인에 저장돼요
node dist/cli.mjs config set slack.app_token
node dist/cli.mjs serve --mcp-http
```

- 키를 Docker용 `.env`에 이미 적어 두었다면 `--env`로 그 파일을 읽어요: `node dist/cli.mjs --env .env serve --mcp-http`. 같은 이름의 환경변수가 이미 있으면 그쪽이 우선해요.
- 이렇게 띄우면 터미널을 닫거나 PC를 재시작할 때 서버도 꺼져요. 항상 켜 두려면 아래처럼 OS에 등록하세요. 경로는 저장소를 받은 위치로 바꿔 쓰세요.
- 데이터는 `~/.jmc/`(`JMC_HOME`)에 있어요.

*Windows (작업 스케줄러)*: 로그온하면 시작하고, 꺼져 있으면 5분 안에 다시 띄워요. 관리자 권한은 필요 없어요. PowerShell에서 실행하세요.

```powershell
$dir = "C:\jmc"   # 저장소 경로
$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$dir\dist\cli.mjs`" --env `"$dir\.env`" serve --mcp-http" -WorkingDirectory $dir
$triggers = @(
  (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME),   # 로그온하면 바로 시작
  (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5))   # 꺼져 있으면 다시 시작
)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName JMC -Action $action -Trigger $triggers -Settings $settings
Start-ScheduledTask -TaskName JMC
```

- 로그가 보이는 콘솔 창이 하나 떠요. 창을 닫으면 서버가 꺼지고, 5분 안에 다시 떠요.
- 멈추기: `Stop-ScheduledTask -TaskName JMC`, 등록 해제: `Unregister-ScheduledTask -TaskName JMC`.
- `.env`를 쓰지 않으면 `--env …` 부분을 빼세요(키는 `config set`으로 저장).
- PC에 로그온해 있어야 돌아가요. 로그온 없이 돌리려면 작업 스케줄러에서 "사용자의 로그온 여부에 관계없이 실행"을 고르세요(관리자 권한과 Windows 암호 필요). 이때는 OS 키체인을 못 쓸 수 있으니 `.env`에 키를 두고 `JMC_SECRET_STORE=file`도 함께 넣으세요.

*macOS (launchd)*: 예시예요(미검증). `~/Library/LaunchAgents/com.jmc.serve.plist`로 저장하고 `launchctl load ~/Library/LaunchAgents/com.jmc.serve.plist`.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.jmc.serve</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>/Users/me/jmc/dist/cli.mjs</string>
    <string>--env</string><string>/Users/me/jmc/.env</string>
    <string>serve</string><string>--mcp-http</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/me/.jmc/serve.log</string>
  <key>StandardErrorPath</key><string>/Users/me/.jmc/serve.log</string>
</dict>
</plist>
```

*Linux (systemd)*: 예시예요(미검증). 경로와 사용자는 바꿔 쓰세요.

```ini
# /etc/systemd/system/jmc.service
[Unit]
Description=JMC
After=network-online.target

[Service]
User=jmc
Environment=JMC_SECRET_STORE=file
ExecStart=/usr/bin/node /opt/jmc/dist/cli.mjs --env /opt/jmc/.env serve --mcp-http
Restart=always

[Install]
WantedBy=multi-user.target
```

`systemctl enable --now jmc`로 켜고 `journalctl -u jmc -f`로 로그를 봐요.

**권한과 보안**: 관리자 여부는 DB에 저장된 역할로 판단해요.
- Slack은 Slack 계정, 원격 MCP는 토큰으로 누구인지 확인해요. 팀원은 이 두 경로로만 쓰게 해 주세요.
- 서버 기기의 CLI는 인증이 없어요. `jmc init --user`로 등록한 사람(첫 관리자)으로 실행되고, `--as <이름>`으로 다른 멤버로도 실행할 수 있어요. 즉 **서버 기기에 접근할 수 있는 사람이 서버 관리자**예요.
- 서버 기기의 계정과 데이터 폴더(`$JMC_HOME`, Docker는 `jmc-data` 볼륨)는 운영자만 접근하게 두세요.

원격 프록시(`jmc mcp --server`)는 서버가 꺼져 있으면 "JMC 서버에 연결할 수 없어요"라고 알려 주고, 서버가 다시 켜지면 Claude를 재시작하지 않아도 이어서 쓸 수 있어요.

## 팀원 PC에서 CLI 쓰기 (원격 모드)

팀원 PC에는 DB가 없어도 돼요. 서버 주소와 개인 토큰(Slack `/jmc token`)만 저장하면 `jmc today`, `jmc pick 국밥`, `jmc feedback add …` 같은 명령이 서버로 가요.

```bash
jmc config set remote.server https://<서버 주소>
jmc config set remote.token      # 토큰은 숨겨서 물어봐요
jmc doctor                       # 연결 확인
jmc today
```

- 한 번만 쓰려면 `jmc --server https://<서버 주소> --token <토큰> today`처럼 붙여도 돼요(`JMC_SERVER`, `JMC_TOKEN` 환경변수도 돼요).
- 토큰 주인으로 실행돼요. `--as`, `--team`은 쓸 수 없어요.
- `init`, `serve`, `token`, `team`, `location`, `log`처럼 DB를 직접 다루는 명령은 서버 기기에서만 돼요.
- 원격 설정이 있으면 `jmc mcp`도 자동으로 서버에 붙어요.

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

**claude.ai·ChatGPT 커넥터 (OAuth)**: 서버가 https 주소로 외부에서 접속돼야 해요(Cloudflare Tunnel 같은 HTTPS 터널이나 리버스 프록시).

1. 서버에 공개 주소를 설정해요: `jmc config set server.public_url https://<서버 주소>` (또는 `jmc serve --mcp-http --public-url …`, Docker는 `.env`의 `JMC_PUBLIC_URL`).
2. claude.ai(설정 → 커넥터 → 사용자 지정 커넥터 추가)나 ChatGPT(커넥터·앱 설정)에 `https://<서버 주소>/mcp`를 넣어요.
3. JMC 연결 화면이 열리면 **Slack으로 로그인**을 누르거나(설정했을 때), Slack에서 `/jmc login`으로 받은 코드(10분, 한 번만)를 넣어요. Slack이 없으면 `jmc token login-code`로 받아요.

연결은 `jmc token list`에 앱 이름으로 보이고, `jmc token revoke <ID>`로 끊을 수 있어요.

- **Slack으로 로그인 켜기**: Slack 앱 설정의 OAuth & Permissions → Redirect URLs에 `https://<서버 주소>/oauth/slack/callback`을 넣고, Basic Information의 Client ID와 Client Secret을 저장해요: `jmc config set slack.client_id <Client ID>`, `jmc config set slack.client_secret`(값은 숨겨서 물어봐요). Slack 계정이 JMC 멤버와 연결된 사람만 로그인돼요(채널에서 `/jmc`나 카드 버튼을 한 번 쓰면 연결돼요).
- **연결할 수 있는 앱**: 기본으로 claude.ai, ChatGPT, 이 PC의 앱(Claude Code·Desktop 등 localhost)만 등록할 수 있어요. 다른 앱을 허용하려면 `jmc config set server.oauth_redirect_hosts "claude.ai,chatgpt.com,example.com"` (`*`면 모두 허용).

**밀린 피드백**: Claude에게 "오늘 점심 어땠는지 남길게"라고 하면 아직 평가하지 않은 점심(최근 3일)을 찾아서 남겨 줘요. Claude가 먼저 묻거나 재촉하지는 않아요. Slack DM으로 답했든 Claude로 답했든 한 번 답하면 다른 곳에서는 다시 묻지 않아요.

## 백업과 지점 옮기기 (서버 기기)

```bash
jmc backup                          # ~/.jmc/backups/jmc-날짜-시각.db (서버가 켜져 있어도 돼요)
jmc restore <백업 파일>             # 서버를 먼저 멈추세요. 지금 DB는 자동으로 백업해 둬요
jmc place export --output places.csv   # 엑셀에서 열 수 있는 CSV (--format json도 가능)
jmc place load places.csv --dry-run    # 다른 팀이나 새 서버로 옮길 때. 같은 이름은 건너뛰어요
jmc place purge <지점>              # 기록까지 영구 삭제 (관리자). 보통은 place remove를 쓰세요
```

Docker에서는 `docker compose exec jmc jmc backup`으로 백업하면 `jmc-data` 볼륨의 `/data/backups/`에 남아요.

## 개발

```bash
corepack pnpm dev -- today          # tsx로 소스에서 바로 실행
corepack pnpm test                  # vitest
corepack pnpm typecheck             # tsc
corepack pnpm lint                  # biome
corepack pnpm db:generate           # 스키마 변경 후 마이그레이션 생성
```

**알고리즘 튜닝**: `jmc simulate`는 가상 팀원과 지점으로 실제 추천 엔진을 60 근무일 돌려 재방문 간격, 장르 연속, 커버리지, 상위 5곳 점유율 같은 지표를 보여 줘요.

```bash
jmc simulate --vary temperature=0.5,1,2 --runs 5 --report sim.html
jmc simulate --real-places          # 우리 팀 지점과 설정으로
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
