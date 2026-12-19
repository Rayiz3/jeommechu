<p align="center">
  <img src="docs/images/logo.svg" width="120" alt="JMC 로고">
</p>

<h1 align="center">JMC - 점심 메뉴 추천</h1>

<p align="center">
  <b>"오늘 점심 뭐 먹을까요?", 제가 정해드리겠습니다.</b>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.1.0-DDB040" alt="버전 0.1.0">
  <img src="https://img.shields.io/badge/Node.js-24%2B-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 24 이상">
  <img src="https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white" alt="Docker Compose">
</p>

<table align="center">
  <tr>
    <td><a href="#설치"><b>설치</b></a></td>
    <td>요구 사항, Docker·터미널 방식</td>
    <td><a href="#첫-설정"><b>첫 설정</b></a></td>
    <td>팀, 지점, 점심 시각 정하기</td>
  </tr>
  <tr>
    <td><a href="#운영"><b>운영</b></a></td>
    <td>백업과 복원</td>
    <td><a href="#slack"><b>Slack</b></a></td>
    <td>연동과 사용 방법</td>
  </tr>
  <tr>
    <td><a href="#mcp"><b>MCP</b></a></td>
    <td>Claude·ChatGPT 등과 연동</td>
    <td><a href="#권한과-보안"><b>권한과 보안</b></a></td>
    <td>사용자 확인과 서버 접근</td>
  </tr>
  <tr>
    <td><a href="#기능-상세"><b>기능 상세</b></a></td>
    <td>도구와 CLI 명령어 목록</td>
    <td><a href="#개발"><b>개발</b></a></td>
    <td>개발 명령과 폴더 구조</td>
  </tr>
</table>

---

JMC는 팀의 점심 메뉴를 골라 주는 셀프 호스팅 오픈소스 도구입니다. 팀 기기 한 대에서 서버로 돌리고, 팀원은 Slack, Claude·ChatGPT 같은 MCP 클라이언트, 터미널(CLI)로 씁니다. 매일 점심 시각에 Slack 채널로 추천 카드를 보내고, 점심 뒤에는 각자에게 후기를 묻습니다. 그렇게 모인 방문 기록과 평가가 다음 추천에 반영됩니다.

<p align="center">
  <img src="docs/images/slack-lunch-card.png" width="680" alt="Slack 점심 카드: 후보 세 곳 중 하나가 결정된 모습과 다시 뽑기, 오늘 패스 버튼">
</p>

## 할 수 있는 일

- **지점 관리**: 회사 주변 음식점을 카카오 지도에서 한 번에 가져오거나 직접 등록합니다. 이름은 오타나 초성(`ㄱㅂ`)으로 찾아도 됩니다.
- **추천**: 거리, 가격, 평점, 방문 빈도를 종합해 확률적으로 고릅니다.
  - 최근에 간 곳과 같은 장르에는 쿨타임을 걸어 매번 다른 곳이 나옵니다.
  - 자주 가는 곳을 선호하면서도 덜 가 본 곳을 꾸준히 섞습니다.
- **매일 점심 카드**: 근무일 점심 시각에 Slack 채널로 후보를 보냅니다. 버튼이나 답장으로 확정하고, 다시 뽑고, 빠질 수 있습니다.
- **후기**: 점심 뒤 DM으로 별점과 태그(짜다, 비싸다 등)를 받습니다. 평가는 다음 추천에 반영됩니다.
- **자연어**: "중식 말고 다시", "김밥천국 2주 동안 빼줘"처럼 말로 부탁할 수 있습니다(LLM 연결 시).
- **어디서나 같은 기능**: Slack, MCP, CLI가 같은 도구를 씁니다.

## 버전

- 현재 버전은 **0.1.0**입니다. 개발 중인 초기 버전이라 설정과 DB 형식이 바뀔 수 있습니다. DB는 실행할 때 자동으로 새 형식으로 옮겨집니다.
- npm에 배포하지 않습니다. 저장소를 받아 직접 빌드합니다.

## 설치

JMC는 **항상 켜져 있는 팀 기기 한 대**(사무실 PC, NAS, 라즈베리 파이, 작은 VPS 등)에서 서버로 돌리는 것을 전제로 합니다. 개인 노트북에서도 실행할 수 있지만, 돌리면 노트북이 꺼질 때마다 모두가 쓸 수 없습니다. Slack이 연결되어 있다면, 노트북에서 서버를 다시 실행할 때 곧바로 연결됩니다.

### 요구 사항

| 항목 | 필요한 경우 |
| --- | --- |
| Docker (Docker 방식) 또는 Node.js 24 이상과 pnpm (터미널 방식) | 항상. pnpm은 `corepack pnpm`으로 실행할 수 있습니다 |
| Slack 봇 토큰과 앱 토큰 | Slack을 쓸 때 ([Slack](#slack) 참고) |
| 카카오 REST API 키 (`KAKAO_REST_API_KEY`) | 주소로 위치 찾기, 지도에서 지점 가져오기 |
| LLM: Anthropic 또는 OpenAI API 키, 또는 로컬 Ollama | Slack에서 자연어를 이해하게 할 때. 없으면 버튼과 짧은 답장만 이해합니다 |
| HTTPS로 외부에서 접속되는 주소 | claude.ai·ChatGPT 커넥터를 쓸 때 |

API 키와 토큰은 저장소나 설정 예시에 넣지 않습니다. `jmc config set`으로 저장하면 OS 키체인(없으면 권한 600 파일)에 들어갑니다.

### Docker 방식 (권장)

재부팅이나 오류 뒤에도 자동으로 다시 실행됩니다.

```bash
git clone <저장소 주소> jmc && cd jmc
cp .env.example .env                                        # 키를 파일로 넣을 때만. 아래 config set으로 저장해도 됩니다
docker compose run --rm jmc init                            # 첫 설정 (아래 '첫 설정' 참고)
docker compose up -d --build
docker compose logs -f
```

- 데이터(DB, 설정, 저장한 키)는 Docker 볼륨 `jmc-data`에 있습니다.
- 컨테이너를 내릴 때는 `docker compose down`을 씁니다. **`-v`를 붙이면 볼륨까지 지워져 팀 데이터가 모두 사라집니다.**
- 서버가 떠 있을 때 명령은 `docker compose exec jmc jmc <명령>`으로 실행합니다.
- MCP 포트는 기본으로 이 기기(`127.0.0.1:8787`)에만 열립니다. 사내망에서 바로 붙으려면 [compose.yaml](compose.yaml)의 포트를 `"8787:8787"`로 바꾸고, 사무실 밖에서 쓰려면 HTTPS 터널이나 리버스 프록시 뒤에 둡니다.
- 호스트에서 도는 Ollama를 쓰려면 `.env`에 `OLLAMA_HOST=http://host.docker.internal:11434`를 넣습니다.
- 코드를 고치거나 새 버전을 받은 뒤에는 `docker compose up -d --build`로 다시 빌드합니다.
- Windows·macOS에서는 Docker Desktop이 로그인할 때 시작되도록 설정합니다. Docker Desktop 없이 돌리려면 아래 터미널 방식을 씁니다.

### 터미널 방식 (Linux, macOS)

Node.js만 있으면 됩니다.

```bash
git clone <저장소 주소> jmc && cd jmc
corepack pnpm install
corepack pnpm build
node dist/cli.mjs init        # 첫 설정 (아래 '첫 설정' 참고)
node dist/cli.mjs serve --mcp-http
```

- 데이터는 `~/.jmc/`에 저장됩니다. `JMC_HOME` 환경변수로 바꿀 수 있습니다.
- 키를 `.env` 파일에 적어 두었다면 `--env`로 읽습니다: `node dist/cli.mjs --env .env serve --mcp-http`. 같은 이름의 환경변수가 이미 있으면 그쪽이 우선합니다.
- 이렇게 띄우면 터미널을 닫을 때 서버도 꺼집니다. 항상 켜 두려면 systemd에 등록합니다. 아래는 검증하지 않은 예시이며, 경로와 사용자는 바꿔 씁니다.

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

`systemctl enable --now jmc`로 켜고 `journalctl -u jmc -f`로 로그를 봅니다.

macOS는 launchd로 등록합니다(검증하지 않은 예시). `~/Library/LaunchAgents/com.jmc.serve.plist`로 저장하고 `launchctl load ~/Library/LaunchAgents/com.jmc.serve.plist`를 실행합니다.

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

### 터미널 방식 (Windows)

PowerShell에서 실행합니다.

```powershell
git clone <저장소 주소> C:\jmc; cd C:\jmc
corepack pnpm install
corepack pnpm build
node dist/cli.mjs init        # 첫 설정 (아래 '첫 설정' 참고)
node dist/cli.mjs serve --mcp-http
```

항상 켜 두려면 작업 스케줄러에 등록합니다. 로그온하면 시작하고, 꺼져 있으면 5분 안에 다시 띄웁니다. 관리자 권한은 필요 없습니다.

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

- 로그가 보이는 콘솔 창이 하나 뜹니다. 창을 닫으면 서버가 꺼지고, 5분 안에 다시 뜹니다.
- 멈추기는 `Stop-ScheduledTask -TaskName JMC`, 등록 해제는 `Unregister-ScheduledTask -TaskName JMC`입니다.
- `.env`를 쓰지 않으면 `--env …` 부분을 뺍니다(키는 `config set`으로 저장).
- PC에 로그온해 있어야 돌아갑니다. 로그온 없이 돌리려면 작업 스케줄러에서 "사용자의 로그온 여부에 관계없이 실행"을 고릅니다(관리자 권한과 Windows 암호 필요). 이때는 OS 키체인을 쓰지 못할 수 있으므로 `.env`에 키를 두고 `JMC_SECRET_STORE=file`도 함께 넣습니다.

## 첫 설정

설치한 뒤에는 `jmc init`으로 팀과 키를 정하고, 팀 위치와 지점을 넣으면 추천을 받을 수 있습니다.

이 문서의 `jmc`는 설치 방식에 따라 바꿔 읽습니다.

| 설치 방식 | 서버를 켜기 전 | 서버가 떠 있을 때 |
| --- | --- | --- |
| Docker | `docker compose run --rm jmc <명령>` | `docker compose exec jmc jmc <명령>` |
| 터미널 | `node dist/cli.mjs <명령>` | `node dist/cli.mjs <명령>` |

### jmc init

`jmc init`을 옵션 없이 실행하면 필요한 것을 차례로 묻습니다. 설정이 없는 PC에서 `jmc`만 실행해도 같은 질문이 시작됩니다. 언제든 Ctrl+C로 멈출 수 있습니다.

```bash
jmc init
```

먼저 JMC를 어떻게 쓸지 고릅니다.

| 선택 | 언제 고르나 | 하는 일 |
| --- | --- | --- |
| 팀 서버에 연결 | 서버는 이미 있고, 팀원 PC에서 쓸 때 | 서버 주소와 개인 토큰을 받아 연결을 확인하고 저장합니다. 토큰은 Slack `/jmc token`으로 받습니다 ([원격 모드](#팀원-pc에서-cli-쓰기-원격-모드) 참고) |
| 이 PC를 팀 서버로 | 서버 기기를 처음 설정할 때 | 팀 DB를 이 PC에 만들고 Slack 봇과 원격 MCP까지 설정합니다 |
| 혼자 써 보기 | 시험 삼아 써 볼 때 | 이 PC에 DB를 만들고 CLI와 MCP로만 씁니다 |

"이 PC를 팀 서버로"와 "혼자 써 보기"는 아래 순서로 묻습니다. 비워 둔 항목은 나중에 `jmc config set`이나 해당 명령으로 정할 수 있습니다.

1. **팀 이름**(기본 `우리팀`)과 **내 이름**: 새 팀이면 내가 첫 관리자가 됩니다. 이미 있는 팀 이름을 넣으면 그 팀에 일반 멤버로 들어갑니다.
2. **팀 시간대**(기본 `Asia/Seoul`): 점심 카드와 후기 질문 시각의 기준입니다.
3. **LLM**: 쓰지 않음, Anthropic, OpenAI, Ollama 중에서 고릅니다. Anthropic·OpenAI는 API 키를, Ollama는 주소를 묻고, 이어서 모델 이름을 묻습니다(기본값 그대로 써도 됩니다). 쓰지 않으면 Slack에서 버튼과 짧은 답장만 이해합니다.
4. **카카오 REST API 키**: 주소로 팀 위치를 찾고 지도에서 지점을 가져올 때 씁니다.
5. **팀 위치 주소**: 카카오 키가 있으면 주소를 좌표로 바꿔 저장합니다.
6. **Slack 봇 연결** ("이 PC를 팀 서버로"만): 설정이 채워진 Slack 앱 만들기 링크를 보여 주고 브라우저로 열지 묻습니다. 앱을 만든 뒤 봇 토큰(`xoxb-…`)과 앱 토큰(`xapp-…`)을 넣습니다. 자세한 순서는 [Slack 연동 방법](#연동-방법)에 있습니다.
7. **외부 접속 주소** ("이 PC를 팀 서버로"만): claude.ai·ChatGPT 커넥터를 쓸 때의 https 주소입니다. 쓰지 않으면 비워 둡니다.

- API 키와 토큰은 입력이 화면에 보이지 않고, OS 키체인(Docker에서는 `/data/secrets.json`)에 저장됩니다.
- `.env`나 환경변수에 같은 키가 있으면 그 값이 우선합니다. 마법사에서 넣은 값이 적용되지 않으면 `.env`를 확인합니다.
- Docker에서는 브라우저를 열 수 없으므로 화면의 링크를 복사해 엽니다.

**묻지 않고 설정하기**: 스크립트나 터미널이 없는 환경에서는 옵션으로 팀과 첫 관리자만 만들고, 키는 따로 저장합니다.

```bash
jmc init --team 우리팀 --user 홍길동          # --timezone, --db로 시간대와 DB 경로도 정할 수 있습니다
jmc config set slack.bot_token               # 값을 비워 두면 숨겨서 묻습니다
jmc config set slack.app_token
jmc config set kakao.api_key
```

### 설정 확인

```bash
jmc doctor
```

설정 파일, DB, 팀과 멤버 수, 팀 위치, 지점 수, 카카오 키, Slack 토큰, LLM, 외부 접속 주소, 비밀 값 저장소를 차례로 점검합니다. 문제가 있는 항목은 ⚠️로 표시하고, Slack 토큰이나 외부 접속 주소처럼 설정 방법이 정해진 항목은 해야 할 명령도 함께 보여 줍니다.

### 팀 위치

팀 위치는 지점까지의 거리를 재는 기준이자, 주변 음식점을 가져올 때의 중심입니다. `jmc init`에서 정하지 않았다면 여기서 정합니다(관리자).

```bash
jmc location set "서울 강남구 테헤란로 123"     # 카카오 키 필요
jmc location set --lat 37.5 --lng 127.03       # 좌표로 직접 (카카오 키 없이)
jmc location show
```

### 지점 등록

추천은 팀의 지점 풀에서 고릅니다. 아래 방법을 섞어 써도 됩니다. 같은 지점이 두 번 들어가지 않도록 이름이 비슷하면 알려 줍니다.

**주변 음식점 한 번에 가져오기** (카카오 키와 팀 위치 필요)

```bash
jmc place import --radius 500 --dry-run    # 미리 보기: 몇 곳인지와 앞쪽 30곳
jmc place import --radius 500              # 실제로 가져오기 (확인을 묻습니다. --yes로 생략)
```

- 반경은 100~3000m이고, 생략하면 700m입니다.
- 이미 가져온 지점은 건너뛰므로 반경을 넓혀 다시 실행해도 됩니다.
- 반경을 줄여 다시 실행해도 이미 있는 먼 지점은 지워지지 않습니다. 추천에서만 빼려면 아래 `max_distance`를 정합니다.
- 잘못 가져왔다면 `jmc undo`로 한 번에 되돌립니다.

**지도에서 한 곳 골라 추가하기**

```bash
jmc place add --from-map "할매국밥"        # 검색 결과가 여러 곳이면 번호로 고릅니다
```

**직접 입력하기** (지도에 없는 곳)

```bash
jmc place add --name 할매국밥 --genre korean --distance-m 150 --price-max 10000
```

장르는 `korean`(한식), `chinese`(중식), `japanese`(일식), `western`(양식), `asian`(아시안), `snack`(분식), `fastfood`(패스트푸드), `chicken`(치킨), `meat`(고기), `seafood`(해산물), `buffet`(뷔페), `bar`(술집), `cafe`(카페), `other`(기타) 중 하나입니다.

**파일에서 불러오기**: 다른 서버에서 내보낸 CSV·JSON은 `jmc place load <파일>`로 넣습니다([백업과 복원](#백업과-복원) 참고).

**별칭 붙이기**: 팀에서 부르는 이름이 따로 있으면 별칭으로 등록합니다. 별칭은 CLI, Slack 답장, MCP에서 이름처럼 쓸 수 있습니다.

```bash
jmc place alias add "양궈푸마라탕 가락점" 마라집 양궈    # 여러 개를 한 번에
jmc place show 마라집                                     # 별칭으로 조회
jmc place alias remove 마라집 양궈                        # 별칭 떼기
```

- 별칭은 지점마다 10개까지이고, 다른 지점의 이름이나 별칭과 겹칠 수 없습니다.

**정리하기**

- `jmc place list`로 목록을 보고, `jmc place edit <지점>`으로 가격·거리 등을 고칩니다.
- 가지 않을 곳은 `jmc place remove <지점>`으로 풀에서 뺍니다. 기록은 남고 `jmc place restore`로 되살릴 수 있습니다.
- 가져온 범위와 추천하는 범위는 다릅니다. 멀리까지 가져온 뒤 추천은 가까운 곳만 받으려면 `jmc settings set max_distance 300 --scope team`처럼 최대 거리를 정합니다.

### 점심·후기 시각

서버는 근무일마다 정해진 시각에 Slack 채널로 점심 카드를 보내고, 점심 뒤에는 팀원에게 DM으로 후기를 묻습니다. 팀 설정이라 관리자만 바꿀 수 있습니다.

**점심 카드 시각** (기본 12:00)

```bash
jmc settings set lunch_time 11:30 --scope team
```

**후기 질문 시각**: 둘 중 한 방식을 씁니다.

```bash
jmc settings set feedback_delay_minutes 120 --scope team   # 점심 뒤 몇 분 후 (기본 90분, 10~720분)
jmc settings set feedback_time 13:30 --scope team          # 정해진 시각
```

- 팀 설정을 바꿀 때는 확인을 묻습니다. 바로 바꾸려면 `--yes`를 붙입니다.
- `feedback_time`을 정하면 그 시각이 우선합니다. 다시 "몇 분 후" 방식으로 돌리려면 `jmc settings set feedback_time null --scope team`을 실행합니다.
- 후기 질문 시각은 점심 시각보다 뒤여야 하고 자정을 넘을 수 없습니다. 어긋나면 저장하지 않고 오류를 보여 줍니다.
- 알림이 가는 요일은 `jmc settings set workdays mon-fri --scope team`으로 정합니다(기본 월~금). 한국 공휴일은 건너뜁니다.
- `jmc settings show`로 지금 값을 확인합니다. Slack에서는 `/jmc time 11:30`, `/jmc time 후기 13:30`, `/jmc time 후기 2시간 뒤`로도 바꿀 수 있습니다.

### 추천 받아 보기

```bash
jmc rec                        # 즉석 추천 (오늘 카드는 바꾸지 않습니다)
jmc today open                 # 오늘의 추천 카드 만들기
jmc explain <지점>             # 그 지점이 뽑힐 확률과 점수 요소
```

서버를 켜 두면 근무일 점심 시각에 Slack 채널로 카드가 자동으로 갑니다([점심·후기 시각](#점심후기-시각) 참고).

### 키와 설정

`jmc config list`로 모든 키와 값의 출처를 봅니다. 우선순위는 명령 옵션, 환경변수, 저장한 값 순입니다.

- **비밀 값**(API 키, 토큰): OS 키체인에 저장합니다. 키체인이 없는 서버나 Docker에서는 `$JMC_HOME/secrets.json`(권한 600)에 저장하고, `JMC_SECRET_STORE=file`로 강제할 수 있습니다.
- **LLM**: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, 로컬 Ollama 순으로 자동 감지합니다. `llm.provider`(anthropic, openai, ollama, none), `llm.model`, `llm.two_stage`(auto, on, off)로 바꿉니다.
- **Ollama**: `ollama.host`, `ollama.num_ctx`(기본 8192), `ollama.keep_alive`(기본 5m). 작은 로컬 모델은 자동으로 2단계 파싱(도구 고르기, 입력 채우기)을 씁니다.
- `jmc llm test "오늘은 국밥 감"`으로 메시지가 어떤 도구 호출이 되는지 실행 없이 확인합니다.

### 팀원 PC에서 CLI 쓰기 (원격 모드)

팀원 PC에는 DB가 없어도 됩니다. 서버 주소와 개인 토큰(Slack `/jmc token`)만 저장하면 명령이 서버로 갑니다. 설정이 없는 PC에서 `jmc`나 `jmc init`을 실행하면 같은 내용을 차례로 묻습니다.

```bash
jmc config set remote.server https://<서버 주소>
jmc config set remote.token      # 입력을 숨겨서 묻습니다
jmc doctor                       # 연결 확인
jmc today
```

- 한 번만 쓰려면 `jmc --server https://<서버 주소> --token <토큰> today`처럼 붙입니다. `JMC_SERVER`, `JMC_TOKEN` 환경변수도 됩니다.
- 토큰 주인으로 실행되며 `--as`, `--team`은 쓸 수 없습니다.
- DB를 직접 다루는 명령(아래 목록의 "서버 기기" 표시)은 서버 기기에서만 됩니다.

## 운영

### 백업과 복원

```bash
jmc backup                             # ~/.jmc/backups/jmc-날짜-시각.db (서버가 켜져 있어도 됩니다)
jmc restore <백업 파일>                # 서버를 먼저 멈춥니다. 지금 DB는 자동으로 백업해 둡니다
jmc place export --output places.csv   # 엑셀에서 열 수 있는 CSV (--format json도 가능)
jmc place load places.csv --dry-run    # 다른 팀이나 새 서버로 옮길 때. 같은 이름은 건너뜁니다
```

`jmc place load`는 500곳씩 나눠 넣습니다. `jmc undo` 한 번에 한 묶음씩 되돌아가므로, 500곳이 넘는 파일은 여러 번 실행합니다.

Docker에서는 `docker compose exec jmc jmc backup`으로 백업하면 `jmc-data` 볼륨의 `/data/backups/`에 남습니다.

## Slack

### 연동 방법

1. **[Slack 앱 만들기](https://api.slack.com/apps?new_app=1&manifest_json=%7B%22display_information%22%3A%7B%22name%22%3A%22JMC%22%2C%22description%22%3A%22%ED%8C%80%20%EC%A0%90%EC%8B%AC%20%EB%A9%94%EB%89%B4%20%EC%B6%94%EC%B2%9C%22%2C%22background_color%22%3A%22%232f6f4f%22%7D%2C%22features%22%3A%7B%22bot_user%22%3A%7B%22display_name%22%3A%22JMC%22%2C%22always_online%22%3Atrue%7D%2C%22app_home%22%3A%7B%22messages_tab_enabled%22%3Atrue%2C%22messages_tab_read_only_enabled%22%3Afalse%7D%2C%22slash_commands%22%3A%5B%7B%22command%22%3A%22%2Fjmc%22%2C%22description%22%3A%22%EC%B1%84%EB%84%90%20%EC%97%B0%EA%B2%B0%2C%20%EC%98%A4%EB%8A%98%20%EC%B9%B4%EB%93%9C%2C%20%EB%8F%84%EC%9B%80%EB%A7%90%22%2C%22usage_hint%22%3A%22connect%20%3C%ED%8C%80%20%EC%9D%B4%EB%A6%84%3E%20%7C%20time%20%7C%20today%20%7C%20feedback%20%7C%20token%20%7C%20login%20%7C%20help%22%2C%22should_escape%22%3Afalse%7D%5D%7D%2C%22oauth_config%22%3A%7B%22scopes%22%3A%7B%22bot%22%3A%5B%22app_mentions%3Aread%22%2C%22channels%3Aread%22%2C%22groups%3Aread%22%2C%22channels%3Ahistory%22%2C%22groups%3Ahistory%22%2C%22im%3Ahistory%22%2C%22im%3Awrite%22%2C%22chat%3Awrite%22%2C%22commands%22%2C%22users%3Aread%22%5D%7D%7D%2C%22settings%22%3A%7B%22event_subscriptions%22%3A%7B%22bot_events%22%3A%5B%22app_mention%22%2C%22message.channels%22%2C%22message.groups%22%2C%22message.im%22%2C%22member_left_channel%22%5D%7D%2C%22interactivity%22%3A%7B%22is_enabled%22%3Atrue%7D%2C%22socket_mode_enabled%22%3Atrue%2C%22org_deploy_enabled%22%3Afalse%2C%22token_rotation_enabled%22%3Afalse%7D%7D)**를 누릅니다. 설정이 미리 채워져 있어서 워크스페이스만 고르고 **Create**를 누르면 됩니다.
   - 링크가 열리지 않으면 https://api.slack.com/apps 에서 **Create New App → From an app manifest**를 고르고 [docs/slack-app-manifest.yaml](docs/slack-app-manifest.yaml)을 붙여 넣습니다.
   - 같은 링크는 `jmc slack app-link`(브라우저로 열기: `--open`)로도 볼 수 있고, `jmc init`에서 "이 PC를 팀 서버로"를 고르면 안내합니다.
2. **Basic Information → App-Level Tokens**에서 `connections:write` 범위로 앱 토큰(`xapp-…`)을 만듭니다.
3. **Install App**으로 워크스페이스에 설치하고 봇 토큰(`xoxb-…`)을 복사합니다.
4. 서버에 토큰을 저장하고 서버를 실행합니다(`.env`의 `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`으로 넣어도 됩니다).

   ```bash
   jmc config set slack.bot_token
   jmc config set slack.app_token
   jmc config set anthropic.api_key   # 선택. 자연어를 이해하게 합니다
   jmc serve
   ```

5. 점심 채널에 봇을 초대하고 `/jmc connect 우리팀`을 실행합니다.

Socket Mode를 쓰므로 서버에 외부 주소나 포트를 열 필요가 없습니다.

### 사용 방법

- **점심 카드**: 근무일 점심 시각(기본 12:00)에 채널로 후보 카드가 옵니다. 버튼을 누르거나 카드 스레드에 `2번`, `오늘은 국밥 감`, `중식 말고 다시`, `패스`처럼 답장합니다.
- **빠지거나 따로 먹을 때**: 스레드에 "지수님은 오늘 같이 안 먹어요"라고 쓰면 오늘 추천과 방문 기록에서 빠집니다. "지수님은 따로 마라탕 먹었대"는 그 사람 기록에만 남습니다.
- **후기**: 점심 1시간 30분 뒤 DM으로 후기를 묻습니다. 별점과 태그를 고르고 *보내기*를 누르거나, "4점, 좀 짰어요"처럼 답장해도 됩니다. "안 먹었어요"는 건너뛰기입니다.
- **멘션**: 봇을 멘션하면 무엇이든 부탁할 수 있습니다. 예: `@JMC 김밥천국 2주 동안 빼줘`, `@JMC 지점 목록 보여줘`.
- **`/jmc` 명령**

  | 명령 | 하는 일 |
  | --- | --- |
  | `/jmc connect <팀 이름>` | 이 채널을 팀에 연결 (처음 한 번) |
  | `/jmc today` | 오늘 카드를 지금 보내기 |
  | `/jmc time` | 점심·후기 시각 보기. `/jmc time 11:30`, `/jmc time 후기 13:30`, `/jmc time 후기 2시간 뒤`로 바꾸기 (관리자) |
  | `/jmc feedback` | 후기 질문을 지금 보내기 (관리자) |
  | `/jmc token` | MCP·원격 CLI용 개인 토큰 받기 |
  | `/jmc login` | claude.ai·ChatGPT 커넥터 연결용 일회용 코드 받기 |
  | `/jmc help` | 도움말 |

- 처음 반응한 사람은 자동으로 팀원이 됩니다. CLI에서 이름만 등록해 둔 팀원과 이름이 같으면 본인인지 물어보고 연결합니다.

### 주의사항

- **주말과 공휴일**: 팀의 근무일(기본 월~금)에만, 한국 공휴일을 빼고 카드와 후기 질문을 보냅니다. 근무일은 `jmc settings set workdays mon-fri --scope team`으로 바꿉니다.
- **LLM이 없으면**: 버튼과 짧은 답장(`2번`, `패스` 등)만 이해합니다. 멘션과 자유로운 문장은 LLM이 있어야 합니다.
- **후기는 하루 한 번**: 답하지 않아도 다시 묻지 않습니다. Slack이나 Claude 중 한 곳에서 답하면 다른 곳에서는 다시 묻지 않습니다.
- **관리자 기능**: 시각 변경, 팀 설정, 멤버 관리는 관리자만 할 수 있습니다. 관리자는 `jmc init`으로 만든 첫 사용자이며, `jmc member role <이름> admin`으로 추가합니다.
- **채널 하나에 팀 하나**: 한 채널은 한 팀에만 연결됩니다. 채널을 나간 사람은 비활성 멤버가 됩니다.
- **문구 바꾸기**: 봇과 CLI가 보여 주는 문구는 [src/messages/](src/messages/index.ts)에 모여 있습니다. Slack은 `slack.ts`, 터미널은 `cli.ts`, 공통 결과와 오류는 `tools.ts`·`errors.ts`입니다. 고친 뒤 다시 빌드하면 반영됩니다.

## MCP

Claude Desktop, Claude Code, Codex, claude.ai, ChatGPT에서 JMC 도구를 씁니다.

### 연동 방법

**서버 기기에서** (DB가 이 PC에 있을 때): MCP 설정에 아래를 넣습니다. 설정의 멤버로 실행됩니다.

```json
{ "mcpServers": { "jmc": { "command": "jmc", "args": ["mcp"] } } }
```

**팀원 PC에서** (원격 서버): 서버에서 `jmc serve --mcp-http`를 켜 두고, 각자 Slack `/jmc token`(또는 서버의 `jmc token issue`)으로 토큰을 받습니다.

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

원격 MCP를 직접 지원하는 클라이언트는 `https://<서버 주소>/mcp`에 `Authorization: Bearer <토큰>` 헤더로 연결합니다.

**claude.ai·ChatGPT 커넥터 (OAuth)**: 서버가 https 주소로 외부에서 접속되어야 합니다(Cloudflare Tunnel 같은 HTTPS 터널이나 리버스 프록시).

1. 서버에 공개 주소를 설정합니다: `jmc config set server.public_url https://<서버 주소>` (Docker는 `.env`의 `JMC_PUBLIC_URL`).
2. claude.ai(설정 → 커넥터 → 사용자 지정 커넥터 추가)나 ChatGPT(커넥터 설정)에 `https://<서버 주소>/mcp`를 넣습니다.
3. JMC 연결 화면에서 **Slack으로 로그인**을 누르거나(설정했을 때), Slack `/jmc login`으로 받은 코드(10분, 한 번만)를 넣습니다. Slack이 없으면 `jmc token login-code`로 받습니다.

**Slack으로 로그인 켜기**: Slack 앱 설정의 OAuth & Permissions → Redirect URLs에 `https://<서버 주소>/oauth/slack/callback`을 넣고, Basic Information의 Client ID와 Client Secret을 저장합니다.

```bash
jmc config set slack.client_id <Client ID>
jmc config set slack.client_secret        # 입력을 숨겨서 묻습니다
```

### 사용 방법

연결한 뒤에는 Claude나 ChatGPT에 말로 부탁합니다. 모델이 알맞은 도구를 골라 실행합니다.

- "오늘 점심 추천해 줘", "중식 빼고 다시 뽑아 줘"
- "오늘은 국밥집 가기로 했어", "나는 오늘 빠질게"
- "어제 간 국밥집 너무 짰어, 3점"
- "아직 후기 안 남긴 점심 있어?" (최근 3일 안에 평가하지 않은 점심을 찾아 남깁니다)
- "우리 팀이 이번 달에 제일 많이 간 곳은?"

### 주의사항

- **토큰은 발급할 때 한 번만 보입니다.** 잃어버리면 새로 받고, 쓰지 않는 토큰은 `jmc token revoke <ID>`로 폐기합니다. 커넥터 연결도 `jmc token list`에 앱 이름으로 보이고 같은 방법으로 끊습니다.
- **확인이 필요한 도구**: 지점 제거, 멤버 빼기처럼 되돌리기 어려운 작업은 바로 실행하지 않고 확인을 요청합니다. 모델이 사용자에게 묻고, 동의하면 실행합니다.
- **먼저 묻지 않습니다**: Claude는 후기를 먼저 묻거나 재촉하지 않습니다. 사용자가 꺼낼 때만 남깁니다.
- **연결할 수 있는 앱**: 기본으로 claude.ai, ChatGPT, 이 PC의 앱(localhost)만 OAuth로 연결할 수 있습니다. 다른 앱을 허용하려면 `jmc config set server.oauth_redirect_hosts "claude.ai,chatgpt.com,example.com"`(`*`면 모두)을 씁니다.
- **외부에 열 때는 HTTPS**: `--host 0.0.0.0`으로 열더라도 HTTPS 프록시 뒤에 둡니다. 토큰이 평문으로 오가지 않게 하기 위해서입니다.
- **서버가 꺼졌을 때**: 원격 프록시(`jmc mcp --server`)는 "JMC 서버에 연결할 수 없어요"라고 알리고, 서버가 다시 켜지면 Claude를 재시작하지 않아도 이어서 씁니다.

## 권한과 보안

- 관리자 여부는 DB에 저장된 역할로 판단합니다.
- Slack은 Slack 계정, 원격 MCP와 원격 CLI는 토큰으로 사용자를 확인합니다. 팀원은 이 경로로만 쓰게 합니다.
- **서버 기기의 CLI에는 인증이 없습니다.** `jmc init --user`로 등록한 사람으로 실행되고, `--as <이름>`으로 다른 멤버로도 실행됩니다. 즉 서버 기기에 접근할 수 있는 사람이 서버 관리자입니다.
- 서버 기기의 계정과 데이터 폴더(`$JMC_HOME`, Docker는 `jmc-data` 볼륨)는 운영자만 접근하게 둡니다.

## 기능 상세

### Slack·MCP 도구 목록

Slack(자연어), MCP, CLI가 모두 같은 도구를 씁니다. `jmc tools --json`으로 입력 스키마까지 볼 수 있습니다.

| 도구 | 하는 일 | 비고 |
| --- | --- | --- |
| `get_today` | 오늘 후보, 확정 지점, 빠진 사람 보기 | |
| `open_today` | 오늘의 추천 카드 만들기 | |
| `reroll_today` | 오늘 후보 다시 뽑기 (장르 제외 등 조건 가능) | |
| `confirm_choice` | 오늘 갈 곳 확정, 다시 하면 변경 | 팀원 누구나 |
| `skip_today` | 나 또는 팀원이 오늘 팀 점심에서 빠짐 | |
| `recommend` | 즉석 추천 (오늘 카드는 바꾸지 않음) | |
| `explain_recommendation` | 한 지점의 추천 확률과 점수 요소 | |
| `report_visit` | 어디 갔는지 기록·정정, 따로 먹은 사람 기록 | |
| `submit_feedback` | 별점, 측면 평가(맛, 가격, 양 등), 메모 남기기 | |
| `decline_feedback` | 그날 점심은 후기 건너뛰기 | |
| `get_pending_feedback` | 아직 후기를 남기지 않은 점심 | |
| `get_team_feedback` | 팀 피드백 요약 | |
| `get_history` | 팀 방문 기록 또는 내 피드백 기록 | |
| `get_stats` | 팀·개인·지점 통계 | |
| `search_places` | 풀에서 지점 검색 (오타, 초성 가능) | |
| `list_places` | 지점 목록 (장르, 거리, 가격 필터) | |
| `get_place` | 지점 상세: 속성, 평점, 방문 기록, 쿨타임 | |
| `search_map` | 카카오 지도에서 음식점 검색 | 카카오 키 필요 |
| `add_place` | 지점 추가 (직접 입력 또는 지도 검색 결과) | |
| `add_places` | 지점 여러 곳을 한 번에 추가 (이미 있는 곳은 건너뜀) | |
| `import_places` | 팀 위치 주변 음식점을 지도에서 일괄 추가 | 카카오 키 필요 |
| `update_place` | 지점 속성 수정 | |
| `add_place_alias` | 지점에 별칭 붙이기 | |
| `remove_place_alias` | 지점에서 별칭 떼기 | |
| `remove_place` | 풀에서 제거 (기록은 남고 복원 가능) | 확인 필요 |
| `restore_place` | 제거한 지점 복원 | |
| `ban_place` | 기간을 정해 지점 숨기기 (팀 전체 또는 나만) | |
| `unban_place` | 숨김 해제 | |
| `list_bans` | 숨김 목록과 끝나는 날 | |
| `get_settings` | 팀·개인 설정 보기 | |
| `update_settings` | 설정 바꾸기 (거리, 예산, 점심 시각 등) | 팀 설정은 관리자 |
| `list_members` | 팀원 목록과 역할 | |
| `add_member` | 팀원 추가 | 관리자 |
| `set_member_role` | 역할 바꾸기 (admin, member) | 관리자, 확인 필요 |
| `remove_member` | 팀원 빼기 (기록이 있으면 비활성) | 관리자, 확인 필요 |
| `undo` | 내 직전 변경 되돌리기 | 남의 변경은 관리자 |
| `confirm` | 확인을 요청한 작업 실행 | MCP 전용 |

Slack에서는 대화 위치에 따라 모델에게 주는 도구가 다릅니다. 카드 스레드는 확정·다시 뽑기·빠지기·방문 기록 등 오늘 점심에 관한 도구만, DM은 후기와 개인 기록·설정 도구만, 멘션은 모든 도구를 씁니다.

### CLI 명령어 목록

모든 명령은 `jmc <명령> --help`로 옵션을 볼 수 있습니다. "서버 기기"는 원격 모드에서 쓸 수 없는 명령입니다.

**공통 옵션**

| 옵션 | 설명 |
| --- | --- |
| `--team <name>` | 대상 팀 (기본: 설정의 팀) |
| `--as <member>` | 다른 멤버로 실행 (서버 기기 관리용, 인증 없음) |
| `--json` | JSON으로 출력 |
| `--yes` | 확인 단계 건너뛰기 |
| `--config <path>` | 설정 파일 경로 |
| `--server <url>`, `--token <token>` | 원격 서버로 실행 |
| `--env <file>` | 환경변수 파일 읽기 (이미 있는 환경변수가 우선) |

**설정과 운영**

| 명령 | 설명 | |
| --- | --- | --- |
| `jmc init` | 처음 설정. 옵션 없이 실행하면 차례로 묻습니다 | |
| `jmc doctor` | 설정, DB, 외부 연동 상태 점검 | |
| `jmc serve` | Slack 봇, 스케줄러 실행. `--mcp-http`로 원격 MCP도 엽니다 | 서버 기기 |
| `jmc mcp` | MCP 서버(stdio). `--server`를 주면 원격 서버로 중계 | |
| `jmc config list/get/set/unset` | 프로그램 설정과 키 | |
| `jmc slack app-link [--open]` | 설정이 채워진 Slack 앱 만들기 링크 | |
| `jmc token issue/list/revoke` | MCP·원격 CLI용 개인 토큰 | 서버 기기 |
| `jmc token login-code` | 커넥터 연결용 일회용 코드 (10분) | 서버 기기 |
| `jmc llm test <문장>` | 메시지를 도구 호출로 바꿔 보기 (실행하지 않음) | 서버 기기 |
| `jmc backup [파일]` | DB 백업 | 서버 기기 |
| `jmc restore <파일>` | 백업으로 DB 되돌리기 | 서버 기기 |
| `jmc location set/show` | 팀 위치 (주소 또는 `--lat`/`--lng`) | 서버 기기 |
| `jmc team list/create` | 팀 목록, 새 팀과 첫 관리자 만들기 | 서버 기기 |
| `jmc member list/add/role/remove` | 팀원 관리 | |
| `jmc settings show` | 설정 보기 | |
| `jmc settings set <키> <값>` | 설정 바꾸기. 예: `settings set lunch_time 11:30 --scope team`, `settings set max_distance 500 --scope team` | |
| `jmc log` | 변경 이벤트 로그 | 서버 기기 |
| `jmc undo [이벤트 ID]` | 내 직전 변경(또는 지정한 이벤트) 되돌리기 | |

**오늘의 점심**

| 명령 | 설명 |
| --- | --- |
| `jmc today` | 오늘 상태 보기 |
| `jmc today open` | 오늘의 추천 카드 만들기 |
| `jmc today reroll` | 오늘 후보 다시 뽑기 |
| `jmc pick <지점>` | 오늘 갈 곳 확정 (다시 실행하면 변경) |
| `jmc skip` | 오늘 팀 점심 빠지기 (`--member`로 다른 팀원) |
| `jmc rec` | 즉석 추천 (`--exclude-genres chinese` 등) |
| `jmc explain <지점>` | 추천 확률과 점수 요소 |

**방문과 후기**

| 명령 | 설명 |
| --- | --- |
| `jmc visit <지점>` | 어디 갔는지 기록·정정 (`--member`로 따로 먹은 사람) |
| `jmc feedback <지점>` | 후기 남기기. 예: `--rating 4 --tag salty` |
| `jmc feedback list` | 팀 피드백 요약 |
| `jmc feedback pending` | 아직 후기를 남기지 않은 점심 |
| `jmc feedback decline` | 그날 점심은 후기 건너뛰기 (`--date`) |
| `jmc history` | 방문·피드백 기록 |
| `jmc stats` | 통계 (`--place <지점>`으로 한 곳) |

**지점과 숨김**

| 명령 | 설명 | |
| --- | --- | --- |
| `jmc place search <검색어>` | 풀에서 지점 검색 (오타, 초성 가능) | |
| `jmc place list` | 지점 목록 | |
| `jmc place show <지점>` | 지점 상세 | |
| `jmc place add` | 지점 추가 (직접 입력 또는 `--from-map <검색어>`) | |
| `jmc place import` | 팀 위치 주변 음식점을 지도에서 일괄 가져오기 | |
| `jmc place edit <지점>` | 지점 속성 수정 (`--clear price-min,hours`로 비우기) | |
| `jmc place alias add <지점> <별칭...>` | 별칭 붙이기 (검색할 때 이름처럼 쓸 수 있음) | |
| `jmc place alias remove <지점> <별칭...>` | 별칭 떼기 | |
| `jmc place remove <지점>` | 풀에서 제거 (기록 유지, 확인 필요) | |
| `jmc place restore <지점>` | 제거한 지점 복원 | |
| `jmc place export` | CSV·JSON으로 내보내기 | 서버 기기 |
| `jmc place load <파일>` | CSV·JSON에서 불러오기 (같은 이름은 건너뜀) | |
| `jmc place purge <지점>` | 지점과 기록을 영구 삭제 (관리자, 되돌릴 수 없음) | 서버 기기 |
| `jmc ban add <지점>` | 기간 한정 숨김 (`--days 14`) | |
| `jmc ban list` | 숨김 목록 | |
| `jmc ban remove <지점>` | 숨김 해제 | |

**개발과 튜닝**

| 명령 | 설명 |
| --- | --- |
| `jmc simulate` | 가상 팀원으로 추천 알고리즘을 돌려 지표 보기. 예: `--vary temperature=0.5,1,2 --report sim.html`, `--real-places` |
| `jmc tools` | 등록된 도구 목록 (`--json`이면 입력 스키마 포함) |
| `jmc tool <이름> [JSON]` | 도구를 JSON 입력으로 직접 호출 |

## 개발

```bash
corepack pnpm dev -- today          # tsx로 소스에서 바로 실행
corepack pnpm test                  # vitest
corepack pnpm typecheck             # tsc
corepack pnpm lint                  # biome
corepack pnpm db:generate           # 스키마 변경 후 마이그레이션 생성
```

CLI를 손으로 시험할 때는 `JMC_HOME`을 임시 폴더로 지정해 실제 데이터를 건드리지 않게 합니다.

```
src/core       추천 알고리즘 (순수 함수)
src/domain     장르, 피드백 측면, 설정 스키마
src/store      DB 스키마와 연결
src/services   DB에서 추천 입력 조립, 검색, 방문 처리
src/tools      도구 레지스트리와 도구 정의 (Slack·MCP·CLI 공통)
src/messages   사람에게 보이는 문구
src/providers  지도 공급자 (카카오)
src/adapters   CLI, Slack, MCP
src/llm        답장 규칙 파서, LLM 파싱 (Anthropic·OpenAI·Ollama)
src/keys.ts    설정과 비밀 값 (OS 키체인)
src/scheduler  팀별 점심 카드·후기 DM 시각
```

## 라이선스

[MIT](LICENSE)
