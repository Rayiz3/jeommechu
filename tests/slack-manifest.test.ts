import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { slackAppCreateUrl, slackManifest } from "../src/adapters/slack/manifest";

describe("slack manifest", () => {
  it("matches docs/slack-app-manifest.yaml", () => {
    const doc = parse(
      readFileSync(new URL("../docs/slack-app-manifest.yaml", import.meta.url), "utf8"),
    );
    expect(slackManifest).toEqual(doc);
  });

  it("builds a create-app link that decodes back to the manifest", () => {
    const url = new URL(slackAppCreateUrl());
    expect(url.origin + url.pathname).toBe("https://api.slack.com/apps");
    expect(url.searchParams.get("new_app")).toBe("1");
    expect(JSON.parse(url.searchParams.get("manifest_json")!)).toEqual(slackManifest);
  });

  it("is the link in the README button", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    expect(readme).toContain(`(${slackAppCreateUrl()})`);
  });
});
