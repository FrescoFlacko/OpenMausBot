// The comments the person left on files in this conversation, handed to the bot with their message. Every quote is the
// file's own text, so it reaches the model only inside a records block.
import { z } from "zod";

import type { AppPointedRef } from "../shared/app.ts";
import { CELLS, FILE_COMMENT_LIMITS, fileCommentPlace } from "../shared/file-comment.ts";
import { clean, recordsBlock } from "./records-block.ts";
import { conversationLanguage, serverLine } from "./server-lines.ts";
import type { UserError } from "./user-errors.ts";

const MAX_COMMENTS = 100;
const offset = z.number().int().min(0).max(FILE_COMMENT_LIMITS.offset);
const fileComment = z.object({
  kind: z.literal("file"),
  threadId: z.string().min(1).max(200),
  path: z.string().min(1).max(FILE_COMMENT_LIMITS.path),
  quote: z.string().min(1).max(FILE_COMMENT_LIMITS.quote * 2),
  before: z.string().max(FILE_COMMENT_LIMITS.context * 2),
  after: z.string().max(FILE_COMMENT_LIMITS.context * 2),
  anchor: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("lines"), startLine: offset.min(1), endLine: offset.min(1), start: offset, end: offset }).strict(),
    z.object({ kind: z.literal("page"), page: z.number().int().min(1).max(100_000) }).strict(),
    z.object({ kind: z.literal("cells"), sheet: z.string().min(1).max(FILE_COMMENT_LIMITS.sheet * 2), cells: z.string().regex(CELLS) }).strict(),
    z.object({ kind: z.literal("passage") }).strict(),
  ]),
  note: z.string().max(FILE_COMMENT_LIMITS.note * 2),
}).strict().refine(({ quote, path, anchor }) => Boolean(clean(quote, FILE_COMMENT_LIMITS.quote)) && Boolean(clean(path, FILE_COMMENT_LIMITS.path))
  && (anchor.kind !== "lines" || (anchor.endLine >= anchor.startLine && anchor.end > anchor.start))
  && (anchor.kind !== "cells" || Boolean(clean(anchor.sheet, FILE_COMMENT_LIMITS.sheet))));
const parts = z.array(fileComment).min(1).max(MAX_COMMENTS);
type Comment = z.infer<typeof fileComment>;

const BAD = `pointed must list 1 to ${MAX_COMMENTS} comments on files in this conversation.`;
const ELSEWHERE = "a comment on a file can only be sent in the conversation it was made in.";
const FILE_NOTE = "While writing this message the person left comments on files. Each quote is the file's text where they commented; act on their comments.";


function place(anchor: Comment["anchor"]): string {
  const words = fileCommentPlace(anchor.kind === "cells" ? { ...anchor, sheet: clean(anchor.sheet, FILE_COMMENT_LIMITS.sheet) } : anchor);
  return words ? `, ${words}` : "";
}

function fileBlock(comments: ReadonlyArray<{ comment: Comment; number: number }>): string {
  const lines = comments.map(({ comment, number }) => `${number}. file ${clean(comment.path, FILE_COMMENT_LIMITS.path)}${place(comment.anchor)}; quote: ${clean(comment.quote, FILE_COMMENT_LIMITS.quote)}`);
  // The comments are the person's own words, typed beside each quote, so they sit outside the files' records.
  const notes = comments.flatMap(({ comment, number }) => (comment.note.trim() ? [`${number}. ${clean(comment.note, FILE_COMMENT_LIMITS.note)}`] : []));
  return [
    FILE_NOTE,
    recordsBlock("the files the person commented on, quoting where each comment sits", lines),
    ...(notes.length ? ["The person's comments, by number:", ...notes] : []),
  ].join("\n");
}

function fileRefs(threadId: string, comments: readonly Comment[]): AppPointedRef[] {
  const language = conversationLanguage(threadId);
  const byPath = new Map<string, Comment[]>();
  for (const comment of comments) byPath.set(comment.path, [...(byPath.get(comment.path) ?? []), comment]);
  return [...byPath].map(([path, list]) => {
    const name = clean(path.split(/[\\/]/).pop() || path, 40);
    const notes = list.map((comment) => comment.note.trim()).filter(Boolean).join("; ");
    const count = list.length === 1 ? serverLine(language, "server.fileComments.one", { file: name }) : serverLine(language, "server.fileComments.many", { count: list.length, file: name });
    return { appId: "", label: clean(`${count}${notes ? `: ${notes}` : ""}`, 200) };
  });
}
export function carriesFileComment(value: unknown): boolean {
  return Array.isArray(value) && value.some((item) => typeof item === "object" && item !== null && (item as { kind?: unknown }).kind === "file");
}

export type Pointed = { ok: true; block: string; refs: AppPointedRef[] } | ({ ok: false; status: 400 | 404; error: string } & Partial<UserError>);

/** Security invariant: a comment's quote reaches the model only through recordsBlock. null when nothing was sent. */
export function preparePointed(threadId: string, value: unknown): Pointed | null {
  if (value === undefined || value === null) return null;
  const parsed = parts.safeParse(value);
  if (!parsed.success) return { ok: false, status: 400, error: BAD };
  if (parsed.data.some((comment) => comment.threadId !== threadId)) return { ok: false, status: 400, error: ELSEWHERE };
  const comments = parsed.data.map((comment, index) => ({ comment, number: index + 1 }));
  return { ok: true, block: `${fileBlock(comments)}\n\n`, refs: fileRefs(threadId, parsed.data) };
}
