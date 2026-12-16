// Comments on files in the right pane, waiting in the composer for the person's next message.
import { useSyncExternalStore } from "react";
import { anchorIn, FILE_COMMENT_LIMITS, isStoredFileComment, type FileComment } from "../../shared/file-comment";
import { storeDraftPart, storedDraftPart } from "./drafts";
import { randomUuid } from "./random-uuid";

/** Unresolved comments one conversation keeps, and so the most one message carries; a new one past it is refused. */
export const FILE_COMMENTS_PER_MESSAGE = 100;

/** queued: in the composer for the next message, where a saved comment goes; open: in its file's list only, taken out
 * of the composer by hand; sent: went with a message; resolved: by hand, or because an edit took its quote away. */
export type FileCommentStatus = "open" | "queued" | "sent" | "resolved";

export interface FileCommentEntry extends FileComment {
  id: string;
  status: FileCommentStatus;
  /** An edit left more than one copy of the quote that fits; the comment went to the nearest, which may be wrong. */
  moved?: boolean;
  /** Its quote is no longer in the file; a comment waiting to be sent keeps waiting, and goes as it was left. */
  gone?: boolean;
}

let comments: Readonly<Record<string, readonly FileCommentEntry[]>> = {};
const listeners = new Set<() => void>();
const NO_COMMENTS: readonly FileCommentEntry[] = [];
const COMMENTS_KEY = "omb-file-comments";
const STATUSES: readonly string[] = ["open", "queued", "sent", "resolved"] satisfies FileCommentStatus[];

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed() {
  for (const listener of listeners) listener();
}

function isStoredComment(value: unknown): value is FileCommentEntry {
  if (!isStoredFileComment(value)) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.id === "string" && typeof entry.note === "string" && STATUSES.includes(entry.status as string);
}

function commentsOf(threadId: string): readonly FileCommentEntry[] {
  const list = comments[threadId];
  if (list) return list;
  const stored = storedDraftPart(COMMENTS_KEY, threadId);
  const restored = Array.isArray(stored) ? stored.filter(isStoredComment) : NO_COMMENTS;
  comments = { ...comments, [threadId]: restored };
  return restored;
}

function keepComments(threadId: string, list: readonly FileCommentEntry[]) {
  comments = { ...comments, [threadId]: list };
  const unresolved = list.filter((comment) => comment.status !== "resolved");
  storeDraftPart(COMMENTS_KEY, threadId, unresolved.length ? unresolved : undefined);
  changed();
}

function setComments(threadId: string, change: (comment: FileCommentEntry) => FileCommentEntry | null) {
  const list = commentsOf(threadId);
  const next = list.flatMap((comment) => {
    const result = change(comment);
    return result ? [result] : [];
  });
  if (next.length === list.length && next.every((comment, index) => comment === list[index])) return;
  keepComments(threadId, next);
}

export function fileCommentsFor(threadId: string): readonly FileCommentEntry[] {
  return commentsOf(threadId);
}

export function useFileComments(threadId: string): readonly FileCommentEntry[] {
  return useSyncExternalStore(subscribe, () => fileCommentsFor(threadId), () => NO_COMMENTS);
}

/** Puts a new comment in the composer, to go with the next message. Past the per-message limit of unresolved comments
 * in one conversation a new one is refused (false). */
export function addFileComment(threadId: string, comment: FileComment): boolean {
  const list = commentsOf(threadId);
  if (list.filter((each) => each.status !== "resolved").length >= FILE_COMMENTS_PER_MESSAGE) return false;
  const note = Array.from(comment.note).slice(0, FILE_COMMENT_LIMITS.note).join("");
  keepComments(threadId, [...list, { ...comment, note, id: randomUuid(), status: "queued" }]);
  return true;
}

export function setFileCommentStatus(threadId: string, id: string, status: FileCommentStatus): void {
  setComments(threadId, (comment) => (comment.id === id && comment.status !== status ? { ...comment, status } : comment));
}

export function removeFileComment(threadId: string, id: string): void {
  setComments(threadId, (comment) => (comment.id === id ? null : comment));
}

/** Puts a file's open comments in the composer, to go with the next message. */
export function queueFileComments(threadId: string, path: string): void {
  setComments(threadId, (comment) => (comment.path === path && comment.status === "open" ? { ...comment, status: "queued" } : comment));
}

/** The comments a send carries, taken out of the composer; `restore` puts them back when the send fails. A sent comment
 * stays in its file's list until it is resolved. */
export function takeFileComments(threadId: string): { comments: FileComment[]; commentIds: string[]; restore(): void } | null {
  const sent = commentsOf(threadId).filter((comment) => comment.status === "queued").slice(0, FILE_COMMENTS_PER_MESSAGE);
  if (!sent.length) return null;
  const sentIds = new Set(sent.map((comment) => comment.id));
  setComments(threadId, (each) => (sentIds.has(each.id) ? { ...each, status: "sent" } : each));
  return {
    comments: sent.map(({ id: _id, status: _status, moved: _moved, gone: _gone, ...comment }) => ({ ...comment, note: comment.note.trim() })),
    commentIds: [...sentIds],
    restore: () => requeueFileComments(threadId, [...sentIds]),
  };
}

/** Comments a send took that never arrived go back to the message box, a sent one whose quote left the file meanwhile
 * included, still marked gone. */
export function requeueFileComments(threadId: string, ids: readonly string[]): void {
  if (!ids.length) return;
  const taken = new Set(ids);
  setComments(threadId, (each) => (taken.has(each.id) && (each.status === "sent" || (each.status === "resolved" && each.gone)) ? { ...each, status: "queued" } : each));
}

export function forgetFileComments(): void {
  for (const threadId of Object.keys(comments)) storeDraftPart(COMMENTS_KEY, threadId, undefined);
  comments = {};
  changed();
}

/** After a text file changed: each comment moves with its quote, found again by its surroundings. One whose quote is
 * gone is resolved, unless it waits in the message box: that one stays there, marked gone. */
export function reattachFileComments(threadId: string, path: string, source: string): void {
  setComments(threadId, (comment) => {
    if (comment.path !== path || comment.status === "resolved" || comment.anchor.kind !== "lines") return comment;
    const old = comment.anchor;
    const found = anchorIn(source, comment.quote, comment.before, comment.after, old.start);
    if (!found) {
      if (comment.status === "sent") return { ...comment, status: "resolved", gone: true };
      return comment.status !== "queued" ? { ...comment, status: "resolved" } : comment.gone ? comment : { ...comment, gone: true };
    }
    const { ambiguous, ...placed } = found;
    const { anchor } = placed;
    const { gone: _gone, ...here } = comment;
    if (!comment.gone && anchor.kind === "lines" && anchor.start === old.start && anchor.end === old.end && anchor.startLine === old.startLine && anchor.endLine === old.endLine
      && Boolean(comment.moved) === ambiguous && placed.before === comment.before && placed.after === comment.after) return comment;
    return { ...here, ...placed, moved: ambiguous };
  });
}
