/**
 * Every text the Slack bot shows to people, in one place (DESIGN.md 5.6).
 *
 * Edit the wording here; the code in service.ts and blocks.ts only fills in the values.
 * - Plain strings are shown as is. Functions take the values to fill in (names come already escaped).
 * - Slack mrkdwn: *bold*, _italic_, `code`. Keep emoji at the start where they are.
 * - Not here: tool results shared with the CLI and MCP (src/adapters/format.ts),
 *   card reasons (src/domain/reasons.ts), genre and tag labels (src/domain/genres.ts, aspects.ts).
 */
export const M = {
  // ── help ────────────────────────────────────────────────────────────────────
  help: [
    "*JMC 사용법*",
    "• 점심 카드의 버튼을 누르거나 스레드에 `2번`, `오늘은 국밥 감`, `중식 말고 다시`, `패스`처럼 답장해요.",
    "• 봇을 멘션하면 무엇이든 부탁할 수 있어요. 예: `@JMC 김밥천국 2주 동안 빼줘`",
    "• DM으로 피드백을 남길 수 있어요. 예: `어제 국밥 짰어`",
    "• `/jmc connect <팀 이름>` 이 채널을 팀에 연결 (처음 한 번)",
    "• `/jmc time` 점심 안내·후기 질문 시각 보기/바꾸기 (예: `/jmc time 11:30`, `/jmc time 후기 2시간 뒤`)",
    "• `/jmc today` 오늘 카드 올리기 · `/jmc feedback` 피드백 DM 지금 보내기 (관리자) · `/jmc token` MCP 개인 토큰 · `/jmc login` claude.ai·ChatGPT 커넥터 로그인 코드",
  ].join("\n"),

  // ── lunch card ──────────────────────────────────────────────────────────────
  card: {
    header: (date: string) => `🍚 오늘의 JMC (${date})`,
    pick: "여기로",
    picked: "확정됨",
    confirmed: (by: string | null, name: string, inList: boolean) =>
      `✅ ${by ? `${by}님이 ` : ""}*${name}*(으)로 확정했어요${inList ? "" : " (목록 밖)"}`,
    skipped: (names: string) => `🙅 오늘 패스: ${names}`,
    feedbackCount: (n: number) => `💬 피드백 ${n}명`,
    feedbackAverage: (avg: string) => `평균 ★${avg}`,
    reroll: "🔄 다시 뽑기",
    skip: "🙅 오늘 패스",
    hint: "스레드에 `2번`, `오늘은 국밥 감`, `중식 말고 다시`처럼 답장해도 돼요.",
    /** Notification text (push, previews). */
    notifyConfirmed: (name: string) => `🍚 오늘은 ${name}(으)로 확정했어요`,
    notifyCandidates: (names: string) => `🍚 오늘의 JMC: ${names}`,
    empty:
      "🍚 오늘은 추천할 수 있는 지점이 없어요. 지점을 추가하거나 밴·거리 조건을 확인해 주세요.",
    rerolled: "🔄 다시 뽑았어요. 카드를 고쳤어요.",
  },

  // ── feedback DM ─────────────────────────────────────────────────────────────
  feedback: {
    question: (name: string) => `오늘 *${name}* 가셨나요?`,
    questionAfterVisit: (name: string) => `📍 *${name}* 방문으로 기록했어요. 어땠어요?`,
    questionShort: (name: string) => `*${name}* 어땠어요?`,
    formHint: "별점과 태그를 고르고 *보내기*를 눌러 주세요. 안 해도 괜찮아요.",
    /** Notification text of the form. */
    notify: (name: string) => `${name} 어땠어요?`,
    submit: "보내기",
    otherPlace: "다른 곳 갔어요",
    otherPlaceShort: "다른 곳",
    none: "안 먹음 / 따로",
    where: "오늘 점심 어디서 드셨어요?",
    whereHint: "오늘 점심 어디서 드셨어요? 안 알려줘도 괜찮아요.",
    whereFirst:
      "어디서 드셨는지 먼저 알려 주세요. 위 버튼을 누르거나 지점 이름만 보내 주시면 돼요.",
    askPlaceName: "어디 가셨는지 지점 이름으로 답장해 주세요. 예: `김밥천국`",
    pickSomething: "별점이나 태그를 하나 이상 골라 주세요.",
    saved: (name: string, rating: number | null) =>
      `💬 고마워요! ${name} 피드백을 저장했어요.${rating ? ` ${"★".repeat(rating)}` : ""}`,
    declined: "알겠어요. 다음에 또 물어볼게요. 🙂",
  },

  // ── replies to text, buttons, confirmation ──────────────────────────────────
  reply: {
    error: (message: string) => `⚠️ ${message}`,
    failed: "처리하다 문제가 생겼어요. 잠시 후 다시 시도해 주세요.",
    needsConfirm: "확인이 필요해요.",
    confirmAsk: (summary: string) => `⚠️ ${summary}\n계속할까요?`,
    confirmYes: "확인",
    confirmNo: "취소",
    cancelled: "취소했어요.",
    done: (result: string) => `✅ ${result}`,
    undo: "되돌리기",
    undone: "↩️ 되돌렸어요.",
    notUnderstood: "무엇을 도와드릴지 잘 모르겠어요. `도움말`이라고 보내 보세요.",
    notUnderstoodShort: "무엇을 도와드릴지 잘 모르겠어요.",
    noLlm:
      "알아듣지 못했어요. 이 서버에는 LLM이 설정되지 않아 `2번`, 지점 이름, `다시`, `패스` 같은 짧은 답장과 버튼만 이해해요.",
    llmFailed: "⚠️ 자연어 해석에 실패했어요. 버튼이나 짧은 답장(`2번`, 지점 이름)을 써 주세요.",
    truncated: "\n…(길어서 잘렸어요)",
    omitted: (n: number) => `…길어서 ${n}개 묶음을 생략했어요.`,
  },

  // ── members and channels ────────────────────────────────────────────────────
  member: {
    linkAsk: "JMC에 같은 이름의 팀원이 있어요. 본인인가요?",
    linkPrompt:
      "JMC에 이미 같은 이름의 팀원이 있어요. 본인이라면 연결해 주세요. 그동안의 기록이 이어져요.",
    linkYes: (name: string) => `네, 제가 ${name}이에요`,
    linkNo: "아니요, 새로 등록할게요",
    linked: (name: string) => `🔗 ${name}(으)로 연결했어요.`,
    registered: (name: string) => `👤 ${name}(으)로 등록했어요.`,
    notRegistered:
      "아직 팀에 등록되지 않았어요. 점심 채널에서 JMC 카드에 반응하거나 봇을 멘션하면 자동으로 등록돼요.",
    registerFirst: "먼저 점심 채널에서 JMC를 써서 팀원으로 등록해 주세요.",
    channelNotConnected:
      "이 채널은 아직 팀에 연결되지 않았어요. `/jmc connect <팀 이름>`으로 연결해 주세요.",
  },

  // ── /jmc commands ───────────────────────────────────────────────────────────
  command: {
    cardPosted: "🍚 오늘 카드를 올렸어요.",
    adminOnly: "관리자만 할 수 있어요.",
    feedbackAlreadySent: "오늘 후기 질문은 이미 보냈어요. 답하지 않은 분께 다시 보내지는 않아요.",
    feedbackSent: (n: number) => `💬 후기 질문 DM을 ${n}명에게 보냈어요.`,
    timeFixed: "고정 시각",
    timeDelay: (minutes: number) => `점심 ${minutes}분 뒤`,
    timeShow: (schedule: string, how: string) =>
      `${schedule} (${how})\n바꾸기: \`/jmc time 11:30\` · \`/jmc time 후기 2시간 뒤\` · \`/jmc time 후기 13:30\` (관리자)`,
    timeAdminOnly: "알림 시각은 관리자만 바꿀 수 있어요.",
    badSettings: "설정 값이 올바르지 않아요.",
    connectNeedsName: "팀 이름을 적어 주세요. 예: `/jmc connect 우리팀`",
    connectAlready: (team: string) => `이 채널은 이미 '${team}' 팀에 연결돼 있어요.`,
    connected: (team: string, lunchAt: string, feedbackAt: string, admin: string) =>
      `✅ 이 채널을 '${team}' 팀에 연결했어요. 근무일 ${lunchAt}에 점심 카드가, ${feedbackAt}에 후기 질문 DM이 가요. 관리자: ${admin} · 시각 바꾸기: \`/jmc time\``,
    connectAdminOnly: (team: string, slackUser: string) =>
      `'${team}' 팀의 관리자만 연결할 수 있어요. 관리자라면 CLI에서 \`jmc member add <내 이름> --slack ${slackUser}\`로 Slack 계정을 연결한 뒤 다시 실행하세요.`,
  },

  // ── tokens and login codes (only the caller sees these) ─────────────────────
  token: {
    loginCode: (name: string, code: string, mcpUrl: string | null) =>
      [
        `🔐 *${name}*님의 JMC 로그인 코드예요 (10분 동안 한 번만 쓸 수 있어요, 본인에게만 보여요):`,
        `*\`${code}\`*`,
        mcpUrl
          ? `claude.ai나 ChatGPT에서 커넥터 주소 \`${mcpUrl}\`를 추가하면 열리는 JMC 연결 화면에 이 코드를 넣어 주세요.`
          : "claude.ai·ChatGPT 커넥터의 JMC 연결 화면에 이 코드를 넣어 주세요. (관리자: 서버에 공개 주소 `server.public_url`이 설정되어야 커넥터를 쓸 수 있어요.)",
      ].join("\n"),
    issued: (name: string, token: string, until: string | null, id: string) =>
      [
        `🔑 *${name}*님의 MCP 토큰이에요. 이 메시지는 본인에게만 보이고 다시 보여드릴 수 없어요.`,
        `\`${token}\``,
        `만료: ${until ?? "없음"} · 폐기: CLI \`jmc token revoke ${id}\``,
        "Claude/Codex 설정: 원격 MCP 주소에 `Authorization: Bearer <토큰>` 헤더, 또는 `jmc mcp --server <주소> --token <토큰>`",
      ].join("\n"),
    label: "Slack에서 발급",
  },
} as const;
