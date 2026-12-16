/**
 * Errors from tools and services (DESIGN.md 5.6). The same text reaches the CLI, Slack and MCP.
 * See ./index.ts for how to edit. Functions take the values to fill in.
 */

export const errors = {
  // ── tool registry and confirmation ──────────────────────────────────────────
  unknownTool: (name: string) => `알 수 없는 도구: ${name}`,
  adminOnlyTool: (name: string) => `'${name}'은(는) 관리자만 실행할 수 있어요.`,
  confirmTokenInvalid: "확인 토큰이 없거나 다른 사용자의 토큰이에요.",
  confirmExpired: "확인 시간이 지났어요. 다시 요청해 주세요.",
  nothingToUndo: "되돌릴 변경이 없어요.",
  undoOthersAdminOnly: "다른 사람의 변경은 관리자만 되돌릴 수 있어요.",
  notUndoable: (tool: string) => `'${tool}'은(는) 되돌릴 수 없어요.`,

  // ── input ───────────────────────────────────────────────────────────────────
  badDate: (value: string) => `날짜 형식이 아니에요: ${value}`,
  futureVisit: "미래 날짜의 방문은 기록할 수 없어요.",
  futureFeedback: "미래 날짜에는 피드백을 남길 수 없어요.",
  feedbackNeedsContent: "rating, aspects, note 중 하나는 필요해요.",
  badSlackUserId: "Slack user ID 형식이 아니에요 (예: U012ABCDEF)",

  // ── teams and members ───────────────────────────────────────────────────────
  teamNotFound: "팀을 찾을 수 없어요.",
  teamExists: (name: string) => `이미 있는 팀이에요: ${name}`,
  teammateNotFound: (query: string) => `팀원을 찾을 수 없어요: ${query}`,
  memberNotFound: (query: string) => `멤버가 없어요: ${query}`,
  memberMissing: "멤버를 찾을 수 없어요.",
  memberExists: (name: string) => `이미 있는 멤버예요: ${name}`,
  alreadyTeammate: (name: string) => `이미 팀원이에요: ${name}`,
  alreadyRemoved: (name: string) => `이미 빠진 멤버예요: ${name}`,
  nameLinkedElsewhere: (name: string) =>
    `같은 이름의 멤버가 이미 다른 Slack 계정과 연결돼 있어요: ${name}`,
  memberLinkedElsewhere: (name: string) => `이미 다른 Slack 계정과 연결된 멤버예요: ${name}`,
  slackAccountTaken: (name: string) => `이 Slack 계정은 이미 다른 멤버예요: ${name}`,
  channelTaken: (team: string) => `이 채널은 이미 다른 팀에 연결돼 있어요: ${team}`,
  installerNotMember: "설치한 사람이 이 팀의 멤버가 아니에요.",
  lastAdminRole: "마지막 관리자는 member로 바꿀 수 없어요.",
  lastAdminRemove: "마지막 관리자는 뺄 수 없어요.",
  cannotRemoveSelf: "자기 자신은 뺄 수 없어요. 다른 관리자에게 부탁하세요.",
  teamSettingsAdminOnly: "팀 설정은 관리자만 바꿀 수 있어요.",

  // ── places and bans ─────────────────────────────────────────────────────────
  placeNotFound: (id: string) => `지점을 찾을 수 없어요: ${id}`,
  placeRemoved: (name: string) => `풀에서 제거된 지점이에요: ${name}`,
  notRemoved: (name: string) => `제거된 지점이 아니에요: ${name}`,
  placeExists: (name: string, id: string) => `이미 풀에 있는 지점이에요: ${name} (${id})`,
  aliasTaken: (alias: string, name: string, id: string) =>
    `'${alias}'은(는) 이미 다른 지점이 쓰는 이름이에요: ${name} (${id})`,
  aliasAlready: (name: string) => `이미 '${name}'의 이름이나 별칭이에요.`,
  aliasNotFound: (name: string, alias: string) => `'${name}'에 없는 별칭이에요: ${alias}`,
  tooManyAliases: (max: number) => `별칭은 지점마다 ${max}개까지 붙일 수 있어요.`,
  needNameGenreOrMap: "name과 genre, 또는 map이 필요해요.",
  nothingToChange: "바꿀 항목이 없어요.",
  notBanned: (name: string) => `밴 중인 지점이 아니에요: ${name}`,
  mapUnavailable: "지도 API가 설정되지 않았어요. KAKAO_REST_API_KEY 환경변수를 설정해 주세요.",
  noTeamLocation: "팀 위치가 없어요. 먼저 `jmc location set`으로 위치를 설정해 주세요.",

  // ── settings ────────────────────────────────────────────────────────────────
  feedbackPastMidnight: "후기 질문 시각이 자정을 넘어요. 점심 시각이나 간격을 줄여 주세요.",
  feedbackBeforeLunch: (feedback: string, lunch: string) =>
    `후기 질문 시각(${feedback})은 점심 안내(${lunch})보다 뒤여야 해요.`,
  publicUrlInvalid: (raw: string) => `공개 주소가 URL이 아니에요: ${raw}`,
  publicUrlPath:
    "공개 주소는 경로 없이 https://도메인 형태여야 해요 (예: https://jmc.example.com).",
  publicUrlHttps: "공개 주소는 https여야 해요. claude.ai와 ChatGPT는 https만 연결해요.",
  httpUrl: "http(s) 주소여야 해요.",
  unknownKey: (key: string, all: string) => `알 수 없는 설정 키예요: ${key}\n가능한 키: ${all}`,
  badChoice: (key: string, choices: string) => `${key}는 ${choices} 중 하나예요.`,
  ollamaUnreachable: (host: string, err: string) => `Ollama(${host})에 연결하지 못했어요: ${err}`,

  // ── tokens ──────────────────────────────────────────────────────────────────
  tokenNotFound: (id: string) => `토큰을 찾을 수 없어요: ${id}`,
  revokeAdminOnly: "다른 사람의 토큰은 관리자만 폐기할 수 있어요.",

  // ── files: place import, backup and restore ─────────────────────────────────
  jsonNotArray: "JSON은 지점 배열이어야 해요.",
  noName: "이름이 없어요",
  badGenre: (genre: string | undefined) => `장르가 올바르지 않아요: ${genre ?? "(없음)"}`,
  dbMissing: (file: string) => `DB 파일이 없어요: ${file}`,
  fileExists: (file: string) => `이미 있는 파일이에요: ${file}`,
  fileMissing: (file: string) => `파일이 없어요: ${file}`,
  notSqlite: (file: string) => `SQLite DB 파일이 아니에요: ${file}`,
  notBackup: (file: string) => `JMC 백업 파일이 아니에요: ${file}`,

  // ── simulator parameter files ───────────────────────────────────────────────
  paramsBadLine: (line: string) => `알아볼 수 없는 줄: ${line}`,
  paramsUnknown: (key: string, all: string) => `알 수 없는 파라미터: ${key} (가능: ${all})`,
  paramsNotNumber: (key: string, value: string) => `${key}의 값이 숫자가 아니에요: ${value}`,
} as const;
