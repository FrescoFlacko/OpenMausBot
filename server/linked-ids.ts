import { createHash } from "node:crypto";

/** A bot of another place is addressed here as `link-<that place's key>-<its id there>`, so the same id in two places,
 * or on two computers, is as many bots. The key is cut from the place's own identity. */
export const LINK_PREFIX = "link-";
export const peerKey = (placeId: string): string => createHash("sha256").update(placeId).digest("hex").slice(0, 8);
export const linkedId = (peer: string, botId: string): string => `${LINK_PREFIX}${peer}-${botId}`;
export const isLinkedId = (botId: string | undefined): botId is string => typeof botId === "string" && botId.startsWith(LINK_PREFIX);
