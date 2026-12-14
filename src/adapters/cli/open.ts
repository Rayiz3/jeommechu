import { spawn } from "node:child_process";

/**
 * Opens a URL in the default browser. Returns false when it could not start one.
 * No shell is involved: on Windows `start` would split the URL at `&`.
 */
export function openUrl(url: string): boolean {
  const [cmd, args] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
