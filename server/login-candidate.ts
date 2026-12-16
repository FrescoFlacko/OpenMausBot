import type { LoginBots, LoginPlace, LoginSource } from "../shared/logins.ts";
import type { TotpKey } from "./totp.ts";

/** One saved login a bot may use, with its secrets read only when asked. */
export interface FillCandidate extends LoginPlace {
  id: string;
  username: string;
  source: LoginSource;
  /** Which bots may use this login; a value filled from it is masked only in their text. */
  bots?: LoginBots;
  /** The bot whose turn is filling it. */
  botId?: string;
  secrets(): Promise<{ password: string; totp: TotpKey | null }>;
  /** When set, this page address must match too. Bitwarden URI match modes. */
  acceptsPage?(pageUrl: string): boolean;
}
