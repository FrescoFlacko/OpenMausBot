import { MessageSquare } from "lucide-react";
import type { Message } from "@/state/store";
import { t } from "@/lib/i18n";
import { BugReportNote } from "./BugReportNote";
import { BurstCard } from "./BurstCard";
import { DraftBlockCard } from "./DraftBlockCard";
import { EmailDraftCard } from "./EmailDraftCard";
import { GoalRunRow } from "./GoalRunCard";
import { HelperKeySuggestion } from "./HelperKeySuggestion";
import { MessageBoundary } from "./MessageBoundary";
import { SettingsCard } from "./SettingsCard";

export function richRowKind(message: Message): Message["kind"] {
  // MausBot's follow-up is text the model reads, drawn under its intro's card row (OptionsCardRow).
  if (message.helperFollowup) return "options";
  if (message.setupSuggestion || message.settingsCard || message.emailDraft || message.draftBlock || (message.kind === "goal.run" && message.goalRun) || (message.kind === "burst" && message.burst)) return "widget";
  return message.kind;
}

/** False for a stored app or widget, which draws nothing. */
export function drawsRichRow(message: Message): boolean {
  return Boolean(message.emailDraft || message.draftBlock || message.settingsCard || message.setupSuggestion || (message.kind === "burst" && message.burst) || message.kind === "goal.run");
}

/** `room`: shown to everyone in a room, view-only. */
export function RichMessageRow({ botId, threadId, message, room }: { botId: string; threadId?: string; message: Message; room?: boolean }) {
  if (!drawsRichRow(message)) return null;
  return (
    <MessageBoundary fallbackText={message.text ?? ""}>
      {message.emailDraft
        ? <EmailDraftCard threadId={threadId} message={message} viewOnly={room} />
        : message.draftBlock
        ? <DraftBlockCard botId={botId} threadId={threadId} message={message} viewOnly={room} />
        : message.settingsCard
        ? <SettingsCard message={message} />
        : message.setupSuggestion
        ? <HelperKeySuggestion threadId={threadId} message={message} />
        : message.kind === "burst" && message.burst
          ? <div className="flex justify-start"><BurstCard card={message.burst} /></div>
        : <GoalRunRow botId={botId} threadId={threadId} message={message} />}
    </MessageBoundary>
  );
}

/** A card a room member showed: the same row as in its own chat, view-only. */
export function RoomRichRow({ message, from, threadId }: { message: Message; from: NonNullable<Message["from"]>; threadId: string }) {
  return (
    <div className="flex justify-start">
      <RichMessageRow botId={from.botId} threadId={threadId} message={message} room />
    </div>
  );
}

export function UserLineNote({ message }: { message: Message }) {
  // A @devs message: its report's status ("Got it, we're looking", then "Fixed in 0.1.x").
  if (message.bugReport) return <BugReportNote report={message.bugReport} />;
  if (message.pointed?.length) {
    const label = message.pointed.map((part) => part.label).join(" · ");
    return (
      <span data-pointed-note className="mt-1 flex min-w-0 items-center gap-1 text-[11px] text-ink-tertiary" title={label}>
        <MessageSquare aria-hidden="true" size={11} className="shrink-0" />
        <bdi dir="auto" className="min-w-0 truncate">{label}</bdi>
      </span>
    );
  }
  if (message.via !== "api") return null;
  return <span data-via-bot-api className="mt-1 text-[11px] text-ink-tertiary" title={t("chat.viaBotApi")}>{t("chat.viaBotApi")}</span>;
}
