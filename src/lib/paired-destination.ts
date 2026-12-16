/** Where a page signed in with a code goes next: back to a path of this same server, or a linked thread. */
export function pairedDestination(search: string): string {
  const params = new URLSearchParams(search);
  const next = params.get("next");
  if (next && /^\/(?!\/)/.test(next) && !next.startsWith("/pair") && !/[\\\s]/.test(next)) return next;
  const thread = params.get("thread");
  if (thread === null) return "/";
  const keep = new URLSearchParams({ thread });
  const bot = params.get("bot");
  if (bot !== null) keep.set("bot", bot);
  return `/?${keep}`;
}
