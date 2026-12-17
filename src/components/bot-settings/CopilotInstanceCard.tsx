import { useCallback, useEffect, useState } from "react";
import { Check, Copy, RotateCcw, RotateCw } from "lucide-react";

import { useCopyFeedback } from "@/lib/copy-text";
import { api, ApiError, type Bot } from "@/state/store";
import type { CopilotStatusResponse, RestartCopilotResponse } from "../../../shared/copilot-instance";
import { buttonCls } from "../bot-panel/rows";

type Load = { state: "loading" } | { state: "absent" } | { state: "failed"; error: string } | { state: "ready"; status: CopilotStatusResponse };

export function copilotProcessLine(status: Pick<CopilotStatusResponse, "running" | "pid">): string {
  if (!status.running) return "Not running. It starts with the bot's next turn.";
  return status.pid === null ? "Running" : `Running · PID ${status.pid}`;
}

export function restartedLine(result: Pick<RestartCopilotResponse, "sessionReset">): string {
  return result.sessionReset
    ? "Session reset. The next turn starts a new Copilot conversation."
    : "Restarted. The next turn starts a fresh Copilot process and picks up where it left off.";
}

function PathRow({ label, path }: { label: string; path: string }) {
  const { state, copy } = useCopyFeedback(path);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-[12px] text-ink-secondary">{label}</span>
      <div className="flex min-w-0 items-center gap-2 rounded-lg bg-inset px-2.5 py-1.5">
        <span data-copilot-path={label} title={path} className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink">{path}</span>
        <button
          type="button"
          onClick={copy}
          aria-label={state === "copied" ? `Copied ${label}` : `Copy ${label}`}
          className="ui-icon-button ui-button-ghost shrink-0"
        >
          {state === "copied" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}

/** The bot's own GitHub Copilot CLI: where it keeps its state, and a restart that touches no other bot. */
export function CopilotInstanceCard({ bot }: { bot: Pick<Bot, "id" | "name" | "busy"> }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [pending, setPending] = useState<"restart" | "reset" | null>(null);
  const [note, setNote] = useState<{ text: string; failed?: true } | null>(null);
  const path = `/api/bots/${encodeURIComponent(bot.id)}`;

  const refresh = useCallback(async () => {
    try {
      setLoad({ state: "ready", status: await api<CopilotStatusResponse>(`${path}/copilot-status`) });
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 409)) setLoad({ state: "absent" });
      else setLoad({ state: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  }, [path]);

  useEffect(() => {
    setLoad({ state: "loading" });
    setNote(null);
    void refresh();
  }, [refresh]);

  const restart = async (resetSession: boolean) => {
    setPending(resetSession ? "reset" : "restart");
    setNote(null);
    try {
      const result = await api<RestartCopilotResponse>(`${path}/restart-copilot`, { method: "POST", body: JSON.stringify({ resetSession }) });
      setNote({ text: restartedLine(result) });
    } catch (error) {
      setNote({ text: error instanceof Error ? error.message : String(error), failed: true });
    } finally {
      setPending(null);
      void refresh();
    }
  };

  if (load.state === "absent") return null;
  const blocked = pending !== null || bot.busy || load.state !== "ready";
  return (
    <section data-copilot-instance={bot.id} aria-labelledby={`copilot-instance-${bot.id}`} className="flex flex-col gap-3 rounded-xl bg-card p-4">
      <div>
        <h3 id={`copilot-instance-${bot.id}`} className="text-[15px] font-medium text-ink">Copilot CLI instance</h3>
        <p className="mt-0.5 text-[13px] text-ink-secondary">
          {load.state === "ready" ? copilotProcessLine(load.status) : load.state === "failed" ? load.error : "Checking…"}
        </p>
      </div>
      {load.state === "ready" && <>
        <PathRow label="COPILOT_HOME" path={load.status.copilotHome} />
        <PathRow label="Workspace" path={load.status.workspace} />
      </>}
      <div className="flex flex-wrap gap-2">
        <button type="button" data-copilot-restart="" disabled={blocked} onClick={() => void restart(false)} className={buttonCls}
          title={`Stops ${bot.name}'s Copilot CLI. Its next turn starts a new process; other bots keep running.`}>
          <RotateCw size={14} aria-hidden="true" />
          {pending === "restart" ? "Restarting…" : "Restart Copilot"}
        </button>
        <button type="button" data-copilot-reset="" disabled={blocked} onClick={() => void restart(true)} className={buttonCls}
          title={`Stops ${bot.name}'s Copilot CLI and forgets its saved Copilot sessions, so its next turn starts a new conversation.`}>
          <RotateCcw size={14} aria-hidden="true" />
          {pending === "reset" ? "Resetting…" : "Reset session"}
        </button>
      </div>
      {bot.busy && <p className="text-[12px] text-ink-secondary">{bot.name} is working. Restart once the turn ends.</p>}
      {note && <p role="status" aria-live="polite" className={note.failed ? "text-[12px] text-danger" : "text-[12px] text-ink-secondary"}>{note.text}</p>}
    </section>
  );
}
