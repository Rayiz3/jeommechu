/**
 * The Slack app manifest, mirrored from docs/slack-app-manifest.yaml so the CLI can build the
 * "create app" link without shipping docs/. tests/slack-manifest.test.ts keeps the two equal.
 */
export const slackManifest = {
  display_information: {
    name: "JMC",
    description: "팀 점심 메뉴 추천",
    background_color: "#2f6f4f",
  },
  features: {
    bot_user: { display_name: "JMC", always_online: true },
    app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
    slash_commands: [
      {
        command: "/jmc",
        description: "채널 연결, 오늘 카드, 도움말",
        usage_hint: "connect <팀 이름> | time | today | feedback | token | login | help",
        should_escape: false,
      },
    ],
  },
  oauth_config: {
    scopes: {
      bot: [
        "app_mentions:read",
        "channels:read",
        "groups:read",
        "channels:history",
        "groups:history",
        "im:history",
        "im:write",
        "chat:write",
        "commands",
        "users:read",
      ],
    },
  },
  settings: {
    event_subscriptions: {
      bot_events: [
        "app_mention",
        "message.channels",
        "message.groups",
        "message.im",
        "member_left_channel",
      ],
    },
    interactivity: { is_enabled: true },
    socket_mode_enabled: true,
    org_deploy_enabled: false,
    token_rotation_enabled: false,
  },
};

/** Opens Slack's "create app" flow with the manifest filled in (the user still picks a workspace). */
export function slackAppCreateUrl(manifest: object = slackManifest): string {
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`;
}
