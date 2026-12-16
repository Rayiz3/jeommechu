/**
 * CLI: command help (`jmc --help`), output, errors, the first-run setup and prompts (DESIGN.md 5.6).
 * See ./index.ts for how to edit. Functions take the values to fill in.
 */
export const cli = {
  // ── command and option descriptions shown by --help ─────────────────────────
  help: {
    root: "JMC: 점심(저녁) 메뉴 추천",
    version: "버전 보기",
    help: "도움말 보기",
    helpCommand: "명령 도움말 보기",
    optTeam: "대상 팀 (기본: 설정의 팀)",
    optAs: "다른 멤버로 실행 (서버 기기 관리용, 인증 없음)",
    optJson: "JSON으로 출력",
    optYes: "확인 단계를 건너뛰기",
    optConfig: "설정 파일 경로",
    optServer: "원격 JMC 서버로 실행 (remote.server, JMC_SERVER)",
    optToken: "원격 서버용 개인 토큰 (remote.token, JMC_TOKEN)",
    optEnv: "환경변수 파일 읽기 (KEY=값 형식. 이미 있는 환경변수가 우선)",
    init: "처음 설정. 옵션 없이 실행하면 서버 연결이나 이 PC 설정을 차례로 물어봐요",
    initUser: "내 이름 (팀 이름은 --team으로)",
    initDb: "DB 파일 경로",
    timezone: "팀 시간대",
    doctor: "설정, DB, 외부 연동 상태 점검",
    serve: "Slack 봇(Socket Mode), 원격 MCP(HTTP), 점심·피드백 스케줄러 실행",
    serveNoSlack: "Slack 봇을 띄우지 않음",
    serveNoScheduler: "스케줄러 없이 실행",
    serveMcpHttp: "원격 MCP(Streamable HTTP) 엔드포인트 /mcp 열기",
    servePort: "MCP HTTP 포트",
    serveHost: "MCP HTTP 주소 (외부에 열려면 0.0.0.0)",
    servePublicUrl: "외부 접속 주소. 주면 OAuth(claude.ai·ChatGPT 커넥터)를 켬 (server.public_url)",
    llmProviderChoices: "LLM 공급자 (anthropic|openai|ollama|none)",
    llmProvider: "LLM 공급자",
    llmModel: "LLM 모델",
    twoStage: "2단계 파싱 (auto|on|off)",
    backup: "DB 백업 (서버가 켜져 있어도 됨. 기본: $JMC_HOME/backups/)",
    restore: "백업 파일로 DB 되돌리기 (서버를 먼저 멈추세요. 지금 DB는 자동 백업)",
    mcp: "MCP 서버 (stdio). Claude Desktop, Claude Code, Codex 설정에 넣어 씀. --server를 주면 원격 서버로 중계",
    slack: "Slack 앱",
    slackAppLink: "설정이 채워진 Slack 앱 만들기 링크 (docs/slack-app-manifest.yaml과 같은 내용)",
    openBrowser: "브라우저에서 열기",
    token: "MCP용 개인 토큰",
    tokenIssue: "토큰 발급 (한 번만 표시)",
    tokenIssueUser: "다른 멤버에게 발급 (관리자)",
    tokenDays: "유효 기간(일). 0이면 무기한",
    tokenLabel: "메모 (예: 노트북 Claude)",
    tokenList: "토큰 목록 (관리자는 --all로 팀 전체)",
    tokenListAll: "팀 전체",
    loginCode: "claude.ai·ChatGPT 커넥터 연결 화면에 넣을 일회용 코드 (10분)",
    loginCodeUser: "다른 멤버의 코드 (관리자)",
    tokenRevoke: "토큰 폐기 (ID 또는 앞부분)",
    llm: "LLM 연결 확인",
    llmTest: "메시지를 도구 호출로 바꿔 보기 (실행하지 않음)",
    llmContext: "맥락 (card|dm|mention)",
    config: "프로그램 설정과 키 (비밀 값은 OS 키체인에 저장)",
    configList: "설정 키와 현재 값의 출처",
    configGet: "값 보기 (비밀 값은 가려서)",
    configShow: "비밀 값도 그대로 보기",
    configSet: "값 저장. 비밀 값은 value를 비우면 입력을 숨겨서 물어봄",
    configStdin: "값을 표준 입력에서 읽기",
    configUnset: "저장한 값 지우기 (환경변수는 건드리지 않음)",
    location: "팀 위치",
    locationSet: "주소(카카오 API 필요) 또는 좌표로 팀 위치 설정",
    lat: "위도",
    lng: "경도",
    locationShow: "팀 위치 보기",
    team: "팀 (이 PC의 DB 기준)",
    teamList: "팀 목록",
    teamCreate: "팀을 만들고 첫 관리자를 등록 (기본 팀은 바꾸지 않음)",
    teamAdmin: "첫 관리자 이름",
    member: "팀 멤버",
    memberList: "멤버 목록",
    memberListAll: "팀에서 빠진 멤버도 표시",
    memberAdd: "멤버 추가 (관리자). 같은 이름의 빠진 멤버는 다시 활성화",
    role: "역할",
    memberSlack: "Slack user ID (예: U012ABCDEF). 같은 이름의 멤버가 있으면 연결",
    memberSetRole: "역할 변경 (관리자, admin|member)",
    memberRemove: "멤버 빼기 (관리자). 기록이 있으면 비활성으로 남김",
    place: "지점 관리",
    placeSearch: "풀에서 지점 검색 (별칭, 오타, 초성 가능)",
    placeList: "지점 목록",
    placeShow: "지점 상세",
    placeAdd: "지점 추가 (직접 입력 또는 --from-map)",
    placeFromMap: "카카오 지도에서 검색해 추가",
    placeImport: "팀 위치 주변 음식점을 지도에서 일괄 가져오기",
    placeEdit: "지점 속성 수정",
    placeClear: "비울 항목 (예: price-min,hours)",
    placeRemove: "풀에서 제거 (기록 유지, 확인 필요)",
    placeRestore: "제거한 지점 복원",
    placeAlias: "지점 별칭 (검색할 때 이름처럼 쓸 수 있음)",
    placeAliasAdd: "별칭 붙이기 (여러 개 가능)",
    placeAliasRemove: "별칭 떼기",
    placeExport: "지점 목록 내보내기 (서버 기기 전용)",
    format: "형식",
    output: "저장할 파일 (없으면 화면에 출력)",
    includeRemoved: "제거한 지점도 포함",
    placeLoad: "CSV·JSON 파일에서 지점 불러오기 (이미 있는 이름은 건너뜀)",
    dryRun: "추가하지 않고 결과만 미리 보기",
    placePurge:
      "지점과 그 기록(방문, 피드백, 밴)을 영구 삭제 (관리자, 서버 기기 전용, 되돌릴 수 없음)",
    ban: "기간 한정 숨김",
    banAdd: "지점 밴",
    banList: "밴 목록",
    banRemove: "밴 해제",
    rec: "즉석 추천 (오늘 카드는 바꾸지 않음)",
    today: "오늘의 점심",
    todayShow: "오늘 상태 보기",
    todayOpen: "오늘의 추천 카드 만들기",
    todayReroll: "오늘 후보 다시 뽑기",
    pick: "오늘 갈 곳 확정 (다시 실행하면 변경)",
    skip: "오늘 팀 점심 패스",
    explain: "추천 확률과 점수 요소",
    visit: "어디 갔는지 기록·정정",
    feedback: "피드백",
    feedbackAdd: "피드백 남기기 (jmc feedback <지점> 으로도 가능)",
    feedbackList: "팀 피드백 요약",
    feedbackPending: "아직 피드백을 안 남긴 점심",
    feedbackDecline: "그날 점심은 피드백 건너뛰기 (--date)",
    history: "방문·피드백 기록",
    stats: "통계",
    statsPlace: "scope=place 대상 지점",
    settings: "설정",
    settingsShow: "설정 보기",
    settingsSet: "설정 바꾸기 (예: settings set lunch_time 12:00 --scope team)",
    undo: "내 직전 변경(또는 지정한 이벤트) 되돌리기",
    log: "변경 이벤트 로그",
    logLimit: "개수",
    simulate: "가상 팀원으로 추천 알고리즘을 돌려 보고 지표 보기 (파라미터 튜닝용)",
    simDays: "근무일 수",
    simUsers: "가상 팀원 수",
    simSeed: "난수 시드",
    simRuns: "시드를 바꿔 반복할 횟수 (지표는 평균)",
    simPlaces: "가상 지점 수",
    simCount: "하루 후보 수",
    simRealPlaces: "이 PC의 팀 지점과 팀 알고리즘 설정으로 돌리기",
    simParams: "파라미터 덮어쓰기 (key: value 줄 또는 JSON)",
    simVary: "한 파라미터를 여러 값으로 비교 (예: temperature=0.5,1,2)",
    simReport: "HTML 보고서 저장",
    tools: "등록된 도구 목록 (--json이면 입력 스키마 포함)",
    tool: "도구를 JSON 입력으로 직접 호출",
    tags: (tags: string) => `태그: ${tags}`,
  },

  // ── common ──────────────────────────────────────────────────────────────────
  noConfig:
    "설정이 없어요. `jmc init`을 실행하면 팀 서버에 연결할지, 이 PC를 서버로 쓸지 차례로 물어봐요.",
  remoteNeedsToken:
    "원격 모드에는 토큰이 필요해요. --token, JMC_TOKEN, 또는 `jmc config set remote.token`으로 넣어 주세요. 토큰은 Slack `/jmc token`으로 받아요.",
  remoteNoAsTeam: "원격 모드에서는 --as, --team을 쓸 수 없어요. 토큰의 주인으로 실행돼요.",
  serverOnly:
    "이 명령은 서버 기기에서만 쓸 수 있어요(원격 모드 미지원). 원격 설정을 무시하려면 JMC_SERVER를 비우거나 `jmc config unset remote.server`를 실행하세요.",
  teamNotFound: (name: string | undefined) => `팀을 찾을 수 없어요: ${name}`,
  memberNotInTeam: (team: string, name: string | undefined) =>
    `'${team}' 팀에 멤버가 없어요: ${name}`,
  confirmWarn: (summary: string) => `⚠️  ${summary}`,
  needsYes: "확인이 필요해요. 계속하려면 --yes 옵션을 붙여 다시 실행하세요.",
  continueAsk: "계속할까요? [y/N] ",
  cancelled: "취소했어요.",
  ambiguous: (what: string, list: string) => `${what} 더 정확히 입력해 주세요:\n${list}`,
  pickNumber: "번호를 고르세요: ",
  placeNotFound: (q: string) => `'${q}'에 해당하는 지점이 없어요.`,
  placeAmbiguous: (q: string) => `'${q}'와(과) 맞는 지점이 여러 곳이에요.`,
  envFileMissing: (file: string) => `환경변수 파일이 없어요: ${file}`,
  envFileUnreadable: (file: string, err: string) =>
    `환경변수 파일을 읽지 못했어요: ${file} (${err})`,
  unknownCommand: (cmd: string) =>
    `알 수 없는 명령이에요: ${cmd}\n\`jmc --help\`로 명령 목록을 볼 수 있어요.`,
  unknownTag: (tag: string, all: string) => `알 수 없는 태그: ${tag}\n사용 가능: ${all}`,
  openFailed: "브라우저를 열지 못했어요. 위 링크를 복사해 여세요.",
  toolColumns: ["도구", "효과", "설명"],
  toolInputJson: "입력은 JSON이어야 해요.",
  error: (message: string) => `오류: ${message}`,

  // ── jmc init ────────────────────────────────────────────────────────────────
  initInteractiveOnly:
    "대화형 설정은 터미널에서만 돼요. 예: jmc init --team 우리팀 --user 홍길동 (팀원 PC는 jmc config set remote.server …)",
  initNeedsBoth: "--team과 --user를 함께 주세요. 예: jmc init --team 우리팀 --user 홍길동",
  initDone: (team: string, member: string, role: string) =>
    `✅ 준비됐어요: 팀 '${team}', 멤버 '${member}' (${role})`,
  initConfigPath: (path: string) => `   설정: ${path}`,
  initNext: '다음: `jmc location set "주소"` 또는 `jmc location set --lat <위도> --lng <경도>`',

  // ── jmc doctor ──────────────────────────────────────────────────────────────
  doctor: {
    config: (ok: string, path: string) => `${ok} 설정: ${path}`,
    remoteOk: (url: string, odd: boolean) =>
      `✅ 원격 서버: ${url} (연결됨${odd ? ", 응답 이상" : ""})`,
    remoteFail: (url: string, err: string) => `⚠️  원격 서버: ${url} · ${err}`,
    team: (team: string, me: string, role: string, members: number) =>
      `✅ 팀 '${team}' · 멤버 '${me}' (${role}) · 멤버 ${members}명`,
    location: (ok: string, where: string | null) => `${ok} 위치: ${where ?? "미설정"}`,
    places: (ok: string, n: number) => `${ok} 지점: ${n}곳`,
    source: (s: string) =>
      s === "env"
        ? "환경변수"
        : s === "keychain"
          ? "키체인"
          : s === "file"
            ? "secrets.json"
            : "설정",
    kakao: (ok: string, src: string) => `${ok} 카카오 지도 API 키${src}`,
    slack: (ok: string, src: string | null) =>
      `${ok} Slack 봇 토큰${src ?? " · `jmc serve`에 필요 (`jmc config set slack.bot_token`)"}`,
    llm: (
      ok: string,
      llm: { provider: string; model: string; twoStage: boolean; via: string } | null,
    ) =>
      `${ok} LLM: ${llm ? `${llm.provider} · ${llm.model}${llm.twoStage ? " · 2단계 파싱" : ""} (${llm.via})` : "감지 안 됨. Slack은 버튼과 짧은 답장만 이해해요"}`,
    publicUrl: (ok: string, url: string | undefined, err: string) =>
      `${ok} 공개 주소: ${url ? `${url}${err ? ` · ${err}` : " (OAuth 커넥터 사용 가능)"}` : "없음. claude.ai·ChatGPT 커넥터를 쓰려면 `jmc config set server.public_url`"}`,
    slackSignIn: (ok: string, base: string | null) =>
      `${ok} Slack으로 로그인: ${base ? `켜짐 (Slack 앱 리디렉션 URL: ${base}/oauth/slack/callback)` : "꺼짐. 켜려면 `jmc config set slack.client_id`, `jmc config set slack.client_secret`"}`,
    oauthHosts: (hosts: string[] | null) =>
      `✅ OAuth 허용 앱 호스트: ${hosts ? hosts.join(", ") : "모두 (*)"}`,
    secretStore: (kind: string) =>
      `   비밀 값 저장소: ${kind === "keychain" ? "OS 키체인" : "secrets.json"}`,
  },

  // ── jmc serve ───────────────────────────────────────────────────────────────
  serve: {
    noSlackToken:
      "Slack 토큰이 없어요. `jmc config set slack.bot_token`, `jmc config set slack.app_token`으로 저장하거나 SLACK_BOT_TOKEN, SLACK_APP_TOKEN 환경변수를 두세요. MCP만 열려면 --mcp-http를 붙이세요.",
    nothingToRun: "실행할 것이 없어요. --mcp-http를 붙이거나 Slack을 켜 주세요.",
    slackFailed: (code: string) =>
      `Slack에 연결하지 못했어요 (${code}). 봇 토큰, 앱 토큰과 앱의 Socket Mode 설정을 확인하세요.`,
    slackConnected: (db: string) => `✅ Slack 연결됨 (Socket Mode) · DB ${db}`,
    llm: (llm: { provider: string; model: string; twoStage: boolean } | null) =>
      llm
        ? `🧠 LLM: ${llm.provider} · ${llm.model}${llm.twoStage ? " · 2단계 파싱" : ""}`
        : "🧠 LLM 없음: 버튼과 짧은 답장만 처리해요",
    scheduler: "⏰ 스케줄러 시작 (1분 간격으로 팀별 점심·피드백 시각 확인)",
    mcp: (host: string, port: number) =>
      `🔌 원격 MCP: http://${host}:${port}/mcp (Authorization: Bearer <토큰>)`,
    oauthOn: (base: string, slackSignIn: boolean, hosts: string[] | null) =>
      `🔐 OAuth 켜짐: 커넥터 주소 ${base}/mcp · 로그인: ${slackSignIn ? "Slack으로 로그인, " : ""}Slack /jmc login 코드, 개인 토큰 · 허용 앱 호스트: ${hosts ? hosts.join(", ") : "모두"}`,
    oauthOff:
      "🔐 OAuth 꺼짐: claude.ai·ChatGPT 커넥터를 쓰려면 --public-url 또는 server.public_url을 설정하세요",
    slackSignInHint:
      "   'Slack으로 로그인'을 켜려면 slack.client_id, slack.client_secret을 설정하세요 (리디렉션 URL: <공개 주소>/oauth/slack/callback)",
    httpsHint: "⚠️  외부에 열 때는 HTTPS 프록시(Cloudflare Tunnel 등) 뒤에 두세요.",
    stopping: "종료하는 중…",
  },

  // ── jmc backup / restore ────────────────────────────────────────────────────
  backup: {
    serverOnly: "백업은 서버 기기에서 실행하세요.",
    failed: (err: string) => `백업하지 못했어요: ${err}`,
    done: (file: string) => `💾 백업했어요: ${file}`,
  },
  restore: {
    serverOnly: "복원은 서버 기기에서 실행하세요.",
    warn: (db: string, teams: string, places: number) =>
      `⚠️  지금 DB(${db})를 백업 파일로 바꿔요. 팀: ${teams || "없음"} · 지점 ${places}곳`,
    stopServer: "   jmc serve가 실행 중이면 먼저 멈추세요 (Docker: docker compose stop jmc).",
    kept: (file: string) => `   지금 DB는 ${file}에 남겨 뒀어요.`,
    teamMissing: (team: string) =>
      `   ⚠️ 설정의 팀 '${team}'이 백업에 없어요. \`jmc --team <팀> …\`으로 쓰거나 \`jmc init\`을 다시 실행하세요.`,
    done: "✅ 복원했어요. 서버를 다시 켜 주세요.",
  },

  // ── jmc token ───────────────────────────────────────────────────────────────
  token: {
    adminOnlyIssue: "다른 멤버의 토큰은 관리자만 발급할 수 있어요.",
    adminOnlyCode: "다른 멤버의 코드는 관리자만 만들 수 있어요.",
    adminOnlyList: "팀 전체 목록은 관리자만 볼 수 있어요.",
    noMember: (name: string | undefined) => `멤버가 없어요: ${name}`,
    issued: (member: string, token: string) =>
      `🔑 ${member}의 토큰을 발급했어요. 지금 한 번만 보여요:\n\n  ${token}\n`,
    expires: (until: string | null, id: string) => `   만료: ${until ?? "없음"} · ID ${id}`,
    howToUse:
      "   원격 MCP: Authorization: Bearer <토큰> · 로컬 프록시: jmc mcp --server <주소> --token <토큰>",
    columns: ["ID", "종류/앞부분", "멤버", "메모·앱", "만료", "마지막 사용", "상태"],
    connector: "커넥터",
    revoked: "폐기",
    expired: "만료",
    active: "사용 중",
    loginCode: (member: string, code: string) =>
      `🔐 ${member}의 로그인 코드: ${code}  (10분, 한 번만)`,
    loginCodeHint:
      "   커넥터의 JMC 연결 화면에 넣으세요. Slack에서는 /jmc login 으로도 받을 수 있어요.",
    revokedOne: (id: string, prefix: string) => `🗑️ 폐기했어요: ${id} (${prefix}…)`,
  },

  // ── jmc llm test ────────────────────────────────────────────────────────────
  llm: {
    notConfigured:
      "LLM이 설정되지 않았어요. `jmc config set anthropic.api_key` 등으로 키를 저장하거나 Ollama를 켜 주세요.",
    sample: "오늘은 국밥 감",
    summary: (provider: string, model: string, stages: number, ms: number) =>
      `🧠 ${provider} · ${model} · ${stages}단계 · ${ms}ms`,
    noCall: (text: string) => `(도구 호출 없음) ${text}`,
  },

  // ── jmc config ──────────────────────────────────────────────────────────────
  config: {
    columns: ["키", "값", "출처", "환경변수", "설명"],
    secretStore: (kind: string) =>
      `비밀 값 저장소: ${kind === "keychain" ? "OS 키체인" : "파일 (secrets.json, 권한 600)"}`,
    needValue: "값을 주거나 --stdin을 쓰세요.",
    emptyValue: "빈 값은 저장하지 않아요. 지우려면 `jmc config unset`.",
    secretOnCommandLine:
      "⚠️  비밀 값을 명령줄에 쓰면 셸 기록에 남아요. 다음부터는 값을 비워 두세요.",
    saved: (key: string, where: string) =>
      `✅ ${key} 저장 (${where === "keychain" ? "OS 키체인" : where === "file" ? "secrets.json" : "config.json"})`,
    envWins: (env: string) => `   참고: 환경변수 ${env}가 있어서 그 값이 우선해요.`,
    unset: (key: string) => `🗑️ ${key} 지웠어요`,
  },

  // ── jmc location / team ─────────────────────────────────────────────────────
  location: {
    adminOnly: "팀 위치는 관리자만 바꿀 수 있어요.",
    needsKakao:
      "주소 검색에는 KAKAO_REST_API_KEY가 필요해요. --lat/--lng로 직접 입력할 수도 있어요.",
    notFound: (address: string) => `주소를 찾지 못했어요: ${address}`,
    needInput: "주소 또는 --lat/--lng를 입력하세요.",
    set: (address: string | null, lat: number, lng: number) =>
      `📍 팀 위치: ${address ?? ""} (${lat}, ${lng})`,
    unset: "위치가 설정되지 않았어요.",
    show: (address: string | null, lat: number, lng: number) =>
      `📍 ${address ?? ""} (${lat}, ${lng})`,
  },
  team: {
    columns: ["팀", "멤버", "Slack 채널", "위치"],
    exists: (name: string) => `이미 있는 팀이에요: ${name}`,
    created: (team: string, admin: string) => `✅ 팀 '${team}'을(를) 만들었어요. 관리자: ${admin}`,
    howToUse: (team: string, admin: string) =>
      `   이 팀으로 실행: jmc --team ${team} --as ${admin} <명령>`,
  },

  // ── jmc place ───────────────────────────────────────────────────────────────
  place: {
    notOnMap: (q: string) => `지도에서 찾지 못했어요: ${q}`,
    mapAmbiguous: "지도 검색 결과가 여러 곳이에요.",
    exported: (n: number, file: string) => `📤 지점 ${n}곳을 내보냈어요: ${file}`,
    fileUnreadable: (err: string) => `파일을 읽지 못했어요: ${err}`,
    loadLineError: (line: number, name: string, err: string | undefined) =>
      `${line}번째 ${name || "(이름 없음)"}: ${err}`,
    loadRemoved: (name: string) => `${name} (제거된 지점)`,
    loadExists: (name: string) => `${name} (이미 있음)`,
    loadSummary: (dryRun: boolean, added: number, skipped: number, failed: number) =>
      `${dryRun ? "🔍 미리 보기: " : "📥 "}${added}곳 ${dryRun ? "추가 예정" : "추가"} · ${skipped}곳 건너뜀 · ${failed}곳 실패`,
    loadSkipped: (what: string) => `  - 건너뜀: ${what}`,
    purgeAdminOnly: "관리자만 영구 삭제할 수 있어요.",
    purgeWarn: (name: string, visits: number, feedback: number, bans: number) =>
      `⚠️  '${name}'을(를) 영구 삭제해요. 방문 ${visits}건, 피드백 ${feedback}건, 밴 ${bans}건도 함께 지워지고 되돌릴 수 없어요.`,
    purgeHint:
      "   기록을 남기려면 `jmc place remove`(복원 가능)를 쓰세요. 먼저 `jmc backup`을 권해요.",
    purgeAsk: (name: string) => `정말 지우려면 지점 이름(${name})을 입력하세요: `,
    purged: (name: string) => `🗑️  영구 삭제했어요: ${name}`,
  },

  // ── jmc log / simulate ──────────────────────────────────────────────────────
  log: {
    undone: "되돌림",
    columns: ["ID", "시각", "멤버", "도구", "출처", "상태"],
  },
  simulate: {
    needPlaces: "팀 지점이 3곳 이상 있어야 해요.",
    paramsUnreadable: (err: string) => `파라미터 파일을 읽지 못했어요: ${err}`,
    badVary: (params: string) => `--vary는 파라미터=값,값 형태예요. 파라미터: ${params}`,
    notNumber: (v: string) => `숫자가 아니에요: ${v}`,
    current: "현재 설정",
    header: (
      days: number,
      users: number,
      places: number,
      real: boolean,
      seed: number,
      runs: number,
    ) =>
      `🧪 근무일 ${days}일 · 팀원 ${users}명 · 지점 ${places}곳${real ? "(실제)" : "(가상)"} · 시드 ${seed}부터 ${runs}회 평균`,
    metric: "지표",
    reportTitle: "JMC 시뮬레이션",
    reportSaved: (file: string) => `📄 보고서: ${file}`,
    metrics: {
      revisitMedian: "같은 지점 재방문 간격 (중앙값, 일)",
      revisitP10: "재방문 간격 하위 10% (일)",
      revisitMin: "가장 짧은 재방문 간격 (일)",
      maxGenreStreak: "같은 장르 최장 연속",
      sameGenreRate: "전날과 같은 장르 비율",
      coverage: "커버리지 (한 번이라도 추천된 지점)",
      top5Share: "상위 5곳 점유율",
      distinctVisited: "가 본 지점 수",
      exploreRate: "탐험 슬롯이 있던 날",
      satisfaction: "만족도 (가상 효용, 높을수록 좋음)",
      bestPossible: "그날 최고 지점의 효용 (참고)",
    },
    report: {
      metric: "지표",
      explore: "탐험",
      timeline: (label: string) => `첫 실행의 점심 기록 (${label})`,
      columns: ["날짜", "지점", "장르", "슬롯", "참여", "만족도"],
    },
  },

  // ── tool options (flags made from tool schemas) ─────────────────────────────
  options: {
    /** Flag help by field name; "tool.field" overrides one tool's flag. */
    labels: {
      query: "검색어",
      include_removed: "제거한 지점도 포함",
      limit: "최대 개수",
      genre: "장르",
      max_distance: "최대 거리 (m)",
      price_min: "최저 가격 (원)",
      price_max: "최고 가격 (원)",
      sort: "정렬 기준",
      place_id: "지점 ID",
      scope: "범위",
      period: "기간",
      metrics: "볼 지표 (기본: 전부)",
      date: "날짜: today, yesterday, YYYY-MM-DD (기본: 오늘)",
      count: "후보 수",
      exclude_genres: "뺄 장르",
      include_genres: "이 장르만",
      seed: "난수 시드 (같은 값이면 같은 결과)",
      rating: "평점 1~5",
      aspects: "측면 평가",
      note: "메모",
      name: "이름",
      distance_m: "걸어서 거리 (m)",
      aliases: "별칭",
      address: "주소",
      lat: "위도",
      lng: "경도",
      hours: "영업시간 (참고용 메모)",
      map: "지도 검색 결과",
      allow_duplicate: "비슷한 이름이 있어도 추가",
      radius: "반경 (m)",
      dry_run: "저장하지 않고 미리 보기",
      reason: "사유",
      days: "기간 (일)",
      patch: "바꿀 값",
      include_inactive: "팀에서 빠진 멤버도 포함",
      role: "역할",
      slack_user_id: "Slack 사용자 ID (예: U012ABCDEF)",
      member: "멤버 이름 또는 ID",
      token: "확인 토큰",
      event_id: "되돌릴 이벤트 ID",
      "get_stats.place_id": "지점 ID (--scope place일 때 필요)",
      "ban_place.scope": "범위 (team: 팀 전체, me: 나만)",
      "update_place.distance_m": "걸어서 거리 (m)",
      "skip_today.member": "오늘 같이 안 먹는 팀원 (없으면 나)",
      "report_visit.member": "따로 먹은 사람 (팀원 이름, 나는 me). 없으면 팀 방문",
      "add_place.distance_m": "걸어서 거리 (m, 좌표를 모를 때)",
    } as Record<string, string>,
    notNumber: "숫자가 아니에요.",
    list: (desc: string) => `${desc} (쉼표로 구분)`,
  },

  // ── jmc config list: what each key is ───────────────────────────────────────
  keys: {
    "llm.provider": "LLM 공급자",
    "llm.model": "LLM 모델 이름",
    "llm.two_stage": "2단계 파싱 (auto면 Ollama에서만)",
    "anthropic.api_key": "Anthropic API 키",
    "openai.api_key": "OpenAI API 키",
    "ollama.host": "Ollama 주소 (기본 http://localhost:11434)",
    "ollama.num_ctx": "Ollama 컨텍스트 길이 (기본 8192)",
    "ollama.keep_alive": "Ollama 모델 유지 시간 (기본 5m)",
    "kakao.api_key": "카카오 REST API 키",
    "slack.bot_token": "Slack 봇 토큰 (xoxb-)",
    "slack.app_token": "Slack 앱 토큰 (xapp-)",
    "server.public_url": "외부에서 접속하는 주소 (OAuth 커넥터용, 예: https://jmc.example.com)",
    "server.oauth_redirect_hosts":
      "OAuth 앱이 돌아갈 수 있는 호스트, 쉼표로 구분 (기본: claude.ai, claude.com, chatgpt.com, openai.com, localhost. *면 모두)",
    "slack.client_id": "Slack 앱 Client ID (OAuth 연결 화면의 'Slack으로 로그인')",
    "slack.client_secret": "Slack 앱 Client Secret ('Slack으로 로그인')",
    "remote.server":
      "원격 JMC 서버 주소. 정하면 CLI 명령을 그 서버로 보냄 (예: https://jmc.example.com)",
    "remote.token": "원격 서버용 개인 토큰 (jmc_…, Slack /jmc token으로 발급)",
  } as Record<string, string>,

  // ── first-run setup (jmc init) ──────────────────────────────────────────────
  setup: {
    welcome: "🍚 JMC 처음 설정이에요. 언제든 Ctrl+C로 멈출 수 있어요.\n",
    modeAsk: "JMC를 어떻게 쓸까요?",
    modeRemote: "팀 서버에 연결: 서버는 이미 있고, 내 PC에서 써요 (토큰 필요)",
    modeServer: "이 PC를 팀 서버로: 팀 DB를 여기에 두고 Slack·원격 MCP를 열어요",
    modeSolo: "혼자 써 보기: 이 PC에 DB를 만들고 CLI·MCP로만 써요",
    remoteIntro: "\n서버 주소와 개인 토큰이 필요해요. 토큰은 Slack에서 `/jmc token`으로 받아요.",
    serverAsk: "서버 주소 (예: https://jmc.example.com)",
    tokenAsk: "개인 토큰 (jmc_…, 입력은 보이지 않아요): ",
    tokenFormat: "⚠️  jmc_로 시작하는 개인 토큰을 넣어 주세요.",
    checking: "연결을 확인하는 중…",
    retryAsk: "다시 입력할까요?",
    saveAnywayAsk: "확인 없이 그대로 저장할까요?",
    connected: "✅ 서버에 연결됐어요.",
    remoteReady: "\n준비됐어요. 이제 이 PC의 jmc 명령은 팀 서버로 가요.",
    remoteNext1: "  jmc today            오늘의 점심",
    remoteNext2: "  jmc pick <지점>      오늘 갈 곳 확정",
    remoteNext3: "  jmc feedback add …   후기 남기기",
    remoteMcp:
      'Claude·Codex에 붙이려면 MCP 설정에 { "command": "jmc", "args": ["mcp"] }를 넣으세요.',
    teamAsk: "팀 이름",
    teamDefault: "우리팀",
    userAsk: "내 이름 (팀의 첫 관리자가 돼요)",
    timezoneAsk: "팀 시간대",
    teamReady: (team: string, member: string, role: string, created: boolean) =>
      `✅ 팀 '${team}', 멤버 '${member}' (${role})${created ? "" : " · 이미 있던 팀이에요"}`,
    llmAsk: '자연어 답장("중식 말고 다시" 같은)에 쓸 LLM',
    llmNone: "쓰지 않음: 버튼과 짧은 답장만 (나중에 바꿀 수 있어요)",
    llmAnthropic: "Anthropic (Claude, API 키 필요)",
    llmOpenai: "OpenAI (API 키 필요)",
    llmOllama: "Ollama (이 PC나 내부망의 로컬 모델)",
    apiKeyAsk: (provider: string) => `${provider} API 키 (비우면 나중에): `,
    ollamaAsk: "Ollama 주소",
    modelAsk: "모델",
    kakaoAsk: "카카오 REST API 키 (주소로 위치 찾기·지도 검색, 비우면 건너뜀): ",
    addressAsk: "팀 위치 주소 (거리 계산용, 비우면 나중에)",
    located: (address: string, lat: number, lng: number) =>
      `📍 팀 위치: ${address} (${lat}, ${lng})`,
    notLocated: (hasKakao: boolean) =>
      `⚠️  ${hasKakao ? "주소를 찾지 못했어요." : "주소 검색에는 카카오 키가 필요해요."} 나중에 \`jmc location set\`으로 정하세요.`,
    slackAsk: "Slack 봇을 연결할까요?",
    slackLinkIntro: "Slack 앱이 아직 없으면 아래 링크로 만들어요. 설정이 미리 채워져 있어요.",
    slackStep1: "  1) 워크스페이스를 고르고 Create",
    slackStep2:
      "  2) Basic Information → App-Level Tokens → connections:write 범위로 앱 토큰(xapp-…) 만들기",
    slackStep3: "  3) Install App → 설치 후 Bot User OAuth Token(xoxb-…) 복사",
    openAsk: "브라우저에서 앱 만들기 페이지를 열까요?",
    openFailed: "브라우저를 열지 못했어요. 위 링크를 복사해 여세요.",
    botTokenAsk: "봇 토큰 (xoxb-…, 비우면 나중에): ",
    appTokenAsk: "앱 토큰 (xapp-…, 비우면 나중에): ",
    publicUrlAsk: "외부 접속 주소 (claude.ai·ChatGPT 커넥터용 https 주소, 비우면 나중에)",
    warn: (message: string) => `⚠️  ${message}`,
    ready: "\n준비됐어요. 다음으로:",
    next1:
      "  jmc place add --name <이름> --genre korean   지점 등록 (또는 jmc place import로 지도에서)",
    next2: "  jmc doctor                                     설정 점검",
    nextServer:
      "  jmc serve --mcp-http                           Slack 봇·원격 MCP 실행 (Docker면 docker compose up -d)",
    nextSolo: "  jmc rec                                        추천 받아 보기",
  },

  // ── prompts and the remote server ───────────────────────────────────────────
  prompt: {
    cancelled: "취소했어요.",
    required: "값을 입력해 주세요.",
    yes: "네",
    no: "아니요",
  },
  remote: {
    badUrl: (raw: string) => `서버 주소가 URL이 아니에요: ${raw}`,
    badProtocol: (raw: string) => `서버 주소는 http(s)여야 해요: ${raw}`,
    tokenRejected:
      "JMC 서버가 토큰을 거부했어요. 만료되었거나 폐기되었을 수 있어요. Slack `/jmc token`이나 서버의 `jmc token issue`로 새로 받으세요.",
    unreachable: (origin: string, err: string) => `JMC 서버(${origin})에 연결할 수 없어요: ${err}`,
    failed: "서버에서 실패했어요.",
    tooOld: "서버가 너무 오래된 버전이에요. 서버의 JMC를 업데이트해 주세요.",
  },
} as const;
