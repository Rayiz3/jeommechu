/**
 * MCP (Claude, Codex, ChatGPT): tool-call replies, the HTTP endpoint and the OAuth sign-in page
 * (DESIGN.md 5.6). See ./index.ts for how to edit.
 * The instructions for the model (INSTRUCTIONS in adapters/mcp/server.ts) are not user text and
 * stay with the server.
 */
export const mcp = {
  confirmNeeded: (summary: string, payload: string) =>
    `확인이 필요해요: ${summary}\n사용자에게 물어보고, 동의하면 confirm 도구를 token과 함께 호출하세요.\n${payload}`,
  failed: (err: string) => `처리하다 문제가 생겼어요: ${err}`,
  proxyTokenRejected:
    "JMC 서버가 토큰을 거부했어요. 만료되었거나 폐기되었을 수 있어요. `jmc token issue`나 Slack `/jmc token`으로 새로 받으세요.",
  proxyUnreachable: (origin: string) =>
    `JMC 서버(${origin})에 연결할 수 없어요. 서버 기기가 켜져 있고 \`jmc serve --mcp-http\`가 실행 중인지 확인하세요. 서버가 다시 켜지면 그대로 이어서 쓸 수 있어요.`,

  // ── HTTP endpoint ───────────────────────────────────────────────────────────
  resourceName: "JMC (점심 메뉴 추천)",
  tooManyAttempts: "시도가 너무 많아요. 잠시 후 다시 해 주세요.",
  somethingWrong: "문제가 생겼어요.",
  serverError: "서버 오류예요.",

  // ── OAuth errors (shown in the connecting app or on the sign-in page) ───────
  oauth: {
    wrongResource: (href: string) => `이 서버의 리소스는 ${href}예요.`,
    hostNotAllowed: (host: string) =>
      `${host}(으)로 돌아가는 앱은 이 서버에서 허용하지 않아요. 서버 관리자에게 문의해 주세요.`,
    requestExpired: "요청이 만료됐어요. 앱에서 연결을 처음부터 다시 시작해 주세요.",
    slackCancelled: "Slack 로그인을 취소했거나 실패했어요. 다시 시도하거나 코드로 로그인해 주세요.",
    slackUnverified: "Slack에서 로그인 정보를 확인하지 못했어요. 다시 시도해 주세요.",
    slackNoMember:
      "이 Slack 계정과 연결된 JMC 멤버가 없어요. 팀 채널에서 /jmc 명령이나 카드 버튼을 한 번 써서 계정을 연결한 뒤 다시 시도하거나, /jmc login 코드로 로그인해 주세요.",
    badCode: "코드가 맞지 않거나 만료됐어요. Slack에서 /jmc login으로 새 코드를 받아 주세요.",
    badGrant: "인가 코드가 유효하지 않아요.",
    redirectMismatch: "redirect_uri가 인가 요청과 달라요.",
    memberRemoved: "팀에서 빠진 멤버예요.",
    unnamedClient: "OAuth 앱",
    badRefresh: "refresh token이 유효하지 않아요. 다시 연결해 주세요.",
  },

  // ── sign-in page (HTML: values passed in are already escaped) ───────────────
  page: {
    title: "JMC 연결",
    heading: "🍚 JMC에 연결",
    unnamedApp: "이름 없는 앱",
    request: (app: string, host: string) =>
      `<b>${app}</b>이(가) 내 JMC 계정으로 점심 추천·피드백 도구를 쓰려고 해요.<br><span class="muted">연결 후 이동할 곳: <b>${host}</b></span>`,
    slackButton: "Slack으로 로그인",
    or: "또는 코드로 로그인",
    howTo:
      "Slack에서 <code>/jmc login</code>을 입력해 받은 코드(또는 개인 토큰)를 넣어 주세요. 직접 연결을 시작한 게 아니라면 진행하지 마세요.",
    deny: "거부",
    approve: "연결",
  },
} as const;
