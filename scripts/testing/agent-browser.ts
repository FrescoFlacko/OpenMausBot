import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, resolve } from "node:path";

/** OMB_AGENT_BROWSER_PATH, then PATH; null when agent-browser is not installed. */
export function resolveAgentBrowserBinary(options: { env?: NodeJS.ProcessEnv } = {}): string | null {
  const env = options.env ?? process.env;
  const override = env.OMB_AGENT_BROWSER_PATH?.trim();
  if (override) return existsSync(resolve(override)) ? resolve(override) : null;
  const name = process.platform === "win32" ? "agent-browser.exe" : "agent-browser";
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    const candidate = dir.trim() && resolve(dir.trim().replace(/^"|"$/gu, ""), name);
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

/** Closes the agent-browser session `env.AGENT_BROWSER_SESSION` names; false when there was none or it did not close. */
export function closeBrowserSession(binaryPath: string, env: NodeJS.ProcessEnv, timeoutMs = 15_000): Promise<boolean> {
  const session = env.AGENT_BROWSER_SESSION;
  if (!session || !/^[A-Za-z0-9_.-]{1,96}$/u.test(session)) return Promise.resolve(false);
  return new Promise((done) => {
    execFile(binaryPath, ["close"], { env, timeout: timeoutMs, windowsHide: true }, (error) => done(!error));
  });
}
