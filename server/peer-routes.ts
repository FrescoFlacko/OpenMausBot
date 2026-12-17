/** Security: the internal routes a narrowed bearer (an external runtime's, or the shell hand-off command's) may call:
 * list its peers, hand them work and read how that work is going. */
export function peerRouteOnly(method: string, path: string): boolean {
  if (method === "GET") return path === "/api/internal/agents" || path === "/api/internal/assignment-status";
  return method === "POST" && path === "/api/internal/coordinate-bots";
}
