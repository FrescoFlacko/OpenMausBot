import type { RequestAuth } from "./request-auth.ts";

/** The owner of a Cloud home: an admin session. Loopback is never the owner there: only processes on the machine (a bot's
 * shell) arrive that way. */
export function cloudOwnerSession(auth: RequestAuth): boolean {
  return auth.kind === "session" && auth.session.scopes.includes("admin");
}
