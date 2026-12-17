// GET and PUT /api/me on a self-hosted server: the one profile (Settings → You and your bots → About you) is the owner's,
// and each signed-in person chooses the name they go by here, and a member keeps their own About me and picture.
// Anywhere else this answers 404.
import { botAvatarUrlSchema } from "../../shared/bot-avatar.ts";
import type { MemberProfile } from "../host/people-host.ts";
import { ABOUT_ME_MAX, normalizeAboutMe } from "../people-about.ts";
import { cleanDisplayName, DISPLAY_NAME_MAX, type PersonNames } from "../host/person-names.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { SessionRecord } from "../sessions.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface MeRouteDeps {
  session(auth: RequestAuth): SessionRecord | null;
  /** After a save: the person's own windows and phones show it. */
  changed(): void;
  /** The names people chose, and what each is called now (`shownAs`). Null where nobody else signs in. */
  names?: { store: PersonNames; shownAs(session: SessionRecord): string } | null;
  /** A member's own About me and picture, which the server's one profile (the owner's) is not.
   * `read` and `save` answer null for the owner, who keeps saving that one profile through PUT /api/config as before. */
  own?: {
    read(session: SessionRecord): MemberProfile | null;
    save(session: SessionRecord, patch: { aboutMe?: string; avatarUrl?: string }): MemberProfile | null;
  } | null;
}

export function createMeRoutes(deps: MeRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/me") return PASS;
    if (deps.names) {
      const session = deps.session(auth);
      if (!session) return json(res, 404, { error: "This computer goes by the name in Settings → You and your bots → About you." });
      const { store, shownAs } = deps.names;
      // `name` and `displayName` are one field for a member: the name they go by stays in the store it already has.
      const own = deps.own?.read(session) ?? null;
      if (method === "PUT") {
        const body = await readBody(req, 64 * 1024);
        const given = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
        const asked = own ? ["displayName", "name", "aboutMe", "avatarUrl"] as const : ["displayName"] as const;
        if (!asked.some((key) => given[key] !== undefined)) {
          return json(res, 400, own
            ? { error: "send { name, avatarUrl, aboutMe }: what to change about you" }
            : { error: "send { displayName }: the name you go by here, or \"\" to clear it" });
        }
        for (const key of asked) if (given[key] !== undefined && typeof given[key] !== "string") return json(res, 400, { error: `${key} must be text` });
        // Every field is checked before the first one is written, so a refused picture never leaves a changed name behind.
        const naming = (given.displayName ?? given.name) as string | undefined;
        let name: string | null = null;
        if (naming !== undefined) {
          name = naming.trim() ? cleanDisplayName(naming) : null;
          if (naming.trim() && !name) return json(res, 400, { error: `Your name is at most ${DISPLAY_NAME_MAX} characters, without control characters` });
        }
        const patch: { aboutMe?: string; avatarUrl?: string } = {};
        if (own) {
          if (given.aboutMe !== undefined) {
            // As it will be kept, so the length refused here is the length the writer would otherwise cut silently.
            if (normalizeAboutMe(given.aboutMe as string).length > ABOUT_ME_MAX) return json(res, 400, { error: `About you is at most ${ABOUT_ME_MAX} characters` });
            patch.aboutMe = given.aboutMe as string;
          }
          if (given.avatarUrl !== undefined) {
            if (given.avatarUrl && !botAvatarUrlSchema.safeParse(given.avatarUrl).success) return json(res, 400, { error: "Your picture must be one you uploaded here" });
            patch.avatarUrl = given.avatarUrl as string;
          }
        }
        if (naming !== undefined) store.save(session, name);
        if (own) {
          if (Object.keys(patch).length) deps.own!.save(session, patch);
          deps.changed();
        }
      } else if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const mine = deps.own?.read(session) ?? null;
      return json(res, 200, { displayName: store.of(session) ?? "", shownAs: shownAs(session), ...(mine ? { ...mine, name: store.of(session) ?? "" } : {}) });
    }
    return json(res, 404, { error: "not found" });
  };
}
