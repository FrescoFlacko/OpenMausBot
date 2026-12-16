/** A per-turn filter of the text an agent streams as its reply, fed every chunk before the person sees it. */
export interface AcpLeadingText {
  /** The part of the stream to show now; text held back comes out of a later call or of `settle`. */
  receive(delta: string, messageId: string | null): string;
  /** Ends the reply's opening: whatever is still held, less what the filter drops. */
  settle(): string;
}

const LINE_LIMIT = 500;
const FAILURE = /\b(?:fail(?:ed|s|ure)?|could ?n[o']t|can(?:not|'t)|unable|errors?|timed? ?out|exited|disconnected|unavailable|unreachable|not (?:started|connected|loaded|available|reachable|found|authenticated|authori[sz]ed)|disabled|skipped|blocked|denied|refused|unauthori[sz]ed|(?:requires?|needs?) (?:a )?(?:sign-?in|auth(?:entication|orization)?|login))\b/i;
const MARKED = /^(?:⚠️?|(?:warning|error)\s*:|\[(?:warn(?:ing)?|error|mcp)\])/i;
const NAMED_SERVER_FAILED = /^mcp server\s+(?:["'“‘`][^"'”’`\n]{1,80}["'”’`]|[\w.@/:-]{1,80})\s*:?\s+(?:failed|could ?n[o']t|cannot|can't|is not|isn't|was not|wasn't|did not|didn't|timed out|exited|disconnected|errored|requires|needs)\b/i;
const SOME_SERVERS_FAILED = /^(?:some|one or more|\d{1,3})\s+mcp servers?\s+(?:failed|could ?n[o']t|did not|didn't|were not|weren't|are not|aren't|is not|isn't|timed out|need|require)\b/i;
const FAILED_TO_REACH = /^(?:(?:failed|could ?n[o']t|unable)\s+(?:to\s+)?(?:connect|start|load|initiali[sz]e|reach|launch)|error\s+(?:connecting|starting|loading|initiali[sz]ing|launching))\b.{0,80}?\bmcp\b/i;
/** How each banner line begins, lower case: a first line still shorter than these is held until it can be told apart. */
const HEADS = ["⚠", "warning", "error", "[warn", "[error", "[mcp", "mcp server ", "some mcp", "one or more mcp", "failed", "could not", "couldn't", "couldnt", "unable"];

/** A whole line in which an agent reports an MCP server it could not set up, as opposed to a reply that talks about MCP. */
export function isMcpBanner(line: string): boolean {
  const text = line.trim();
  if (!text || text.length > LINE_LIMIT || !/\bmcp\b/i.test(text)) return false;
  return (MARKED.test(text) && FAILURE.test(text)) || NAMED_SERVER_FAILED.test(text) || SOME_SERVERS_FAILED.test(text) || FAILED_TO_REACH.test(text);
}

function couldBeBanner(partial: string): boolean {
  const start = partial.trimStart().toLowerCase();
  return start.length <= LINE_LIMIT && (/^\d{1,3}(?:\s|$)/.test(start) ? /^\d{1,3}(?:\s+(?:m(?:c(?:p(?:\s.*)?)?)?)?)?$/.test(start)
    : HEADS.some((head) => head.startsWith(start) || start.startsWith(head)));
}

const BLANK_LINES = /^(?:[ \t]*\r?\n)*/;

/** Drops the MCP setup warnings an agent streams ahead of its reply, each passed to `dropped`, and the blank lines after
 * them. Only whole lines at the very start count; once a line that is not one arrives, every later chunk passes as is. */
export function mcpBannerFilter(dropped: (line: string) => void): AcpLeadingText {
  let open = true;
  let held = "";
  let heldMessage: string | null = null;
  let droppedAny = false;

  const release = (): string => {
    open = false;
    const text = droppedAny ? held.replace(BLANK_LINES, "") : held;
    held = "";
    return text;
  };
  /** Drops the complete banner lines at the start of `held`; true while what is left could still open with one. */
  const drain = (lineEnded: boolean): boolean => {
    for (;;) {
      const rest = held.slice(BLANK_LINES.exec(held)![0].length);
      if (!rest.trim()) return true;
      const end = rest.indexOf("\n");
      const line = end === -1 ? rest : rest.slice(0, end);
      if (end === -1 && !lineEnded) return couldBeBanner(line);
      if (!isMcpBanner(line)) return false;
      dropped(line.trim());
      droppedAny = true;
      held = end === -1 ? "" : rest.slice(end + 1);
    }
  };

  return {
    receive(delta, messageId) {
      if (!open) return delta;
      if (held && messageId !== null && heldMessage !== null && messageId !== heldMessage && !drain(true)) return release() + delta;
      heldMessage = messageId;
      held += delta;
      return drain(false) ? "" : release();
    },
    settle() {
      if (!open) return "";
      if (drain(true)) {
        open = false;
        held = "";
        return "";
      }
      return release();
    },
  };
}
