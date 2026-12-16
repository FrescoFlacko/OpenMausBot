import { MessageSquare, StickyNote, X } from "lucide-react";
import { t } from "@/lib/i18n";
import { setFileCommentStatus, useFileComments } from "@/lib/file-comments";
import { fileCommentPlaceLabel } from "./FileComments";

const CHIP = "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-[color-mix(in_srgb,var(--color-composer),var(--color-accent)_40%)] bg-[color-mix(in_srgb,var(--color-composer),var(--color-accent)_10%)] ps-2.5 pe-1 text-[13px] text-ink";
const REMOVE = "flex size-5 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-ink/[0.08] hover:text-ink";
const QUOTE_LIMIT = 40;

function quoteLabel(quote: string): string | null {
  const flat = Array.from(quote, (char) => (char.codePointAt(0)! < 0x20 || char === "\u007f" ? " " : char)).join("").replace(/\s+/g, " ").trim();
  if (!flat) return null;
  const points = Array.from(flat);
  return `“${points.length <= QUOTE_LIMIT ? flat : `${points.slice(0, QUOTE_LIMIT - 1).join("").trimEnd()}…`}”`;
}

/** The person's comments on files, waiting to go with their next message. */
export function FileCommentChips({ threadId }: { threadId: string }) {
  const comments = useFileComments(threadId).filter((comment) => comment.status === "queued");
  if (!comments.length) return null;
  return (
    <div data-pointed-chips className="mb-2">
      <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
        {comments.map((comment, index) => {
          const name = comment.path.split(/[\\/]/).pop() || comment.path;
          const label = quoteLabel(comment.quote) ?? fileCommentPlaceLabel(comment.anchor);
          return (
            <span key={comment.id} data-file-comment-chip={comment.id} title={`${comment.path} · ${fileCommentPlaceLabel(comment.anchor)}${comment.note ? `
${comment.note}` : ""}`} className={CHIP}>
              <MessageSquare size={14} aria-hidden="true" className="shrink-0 text-accent-text" />
              <span className="shrink-0 text-[12px] font-semibold text-accent-text">{index + 1}</span>
              <bdi dir="auto" className="min-w-0 truncate">{label}</bdi>
              <bdi dir="auto" className="max-w-24 shrink-0 truncate text-[12px] text-ink-tertiary">{name}</bdi>
              {comment.note ? <StickyNote size={12} aria-hidden="true" className="shrink-0 text-accent-text" /> : null}
              <button type="button" onClick={() => setFileCommentStatus(threadId, comment.id, "open")} aria-label={t("fileComments.chipRemove", { label })} className={REMOVE}>
                <X size={12} />
              </button>
            </span>
          );
        })}
      </div>
    </div>
  );
}
