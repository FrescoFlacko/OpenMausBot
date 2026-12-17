/** `GET /api/bots/:id/copilot-status`: the bot's own GitHub Copilot CLI. */
export interface CopilotStatusResponse {
  /** The bot's isolated COPILOT_HOME: its sessions, logs and caches, beside links to the person's login and settings. */
  copilotHome: string;
  /** A Copilot CLI process of this bot is alive now. */
  running: boolean;
  pid: number | null;
  /** The folder the bot works in. */
  workspace: string;
}

/** `POST /api/bots/:id/restart-copilot` takes `{ resetSession?: boolean }` (or `?resetSession=true`). */
export interface RestartCopilotResponse {
  ok: true;
  botId: string;
  copilotHome: string;
  /** The bot's saved Copilot sessions were dropped, so its next turn starts a new one. */
  sessionReset: boolean;
}
