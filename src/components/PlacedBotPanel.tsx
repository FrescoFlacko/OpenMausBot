// The side panel of a bot of another place opened in place here: its whole bot panel, the one every bot has, read and
// changed at its place (src/lib/place-panel.ts).
import { useCallback, useEffect, useState } from "react";
import { placeEditorRequest, readPlaceRoutines, usePlacePanelSource } from "@/lib/place-panel";
import type { Bot } from "@/state/store";
import { StoreSourceContext } from "@/state/store-context";
import { useStoreDispatch, useStoreSelector, useStoreSourceOver } from "@/state/store-select";
// Lazy, as every bot's panel is: the launch bundle leaves the bot panel out (lazy-screens.test.ts).
import { BotSettingsDialog } from "./lazy-screens";
import { BotEditorContext } from "./bot-settings/BotEditorContext";

export function PlacedBotPanel({ bot, overlay = false }: { bot: Bot; overlay?: boolean }) {
  const settingsOpen = useStoreSelector((state) => state.settingsOpen);
  const dispatch = useStoreDispatch();
  const showError = useCallback((error: unknown) => dispatch({ type: "error", message: error instanceof Error ? error.message : String(error) }), [dispatch]);
  const source = usePlacePanelSource(useStoreSourceOver(), bot.id, showError);
  const [editor] = useState(() => {
    const request = placeEditorRequest(bot.id);
    // A picture is kept on this computer when uploaded: it would never reach the place. Asking for it says so.
    return { request, uploadAvatar: () => request("/api/attachments", { method: "POST" }) as Promise<string> };
  });
  useEffect(() => { void readPlaceRoutines(bot.id); }, [bot.id]);
  return <StoreSourceContext value={source}>
    <BotEditorContext value={editor}>
      {settingsOpen && <BotSettingsDialog bot={bot} overlay={overlay} />}
    </BotEditorContext>
  </StoreSourceContext>;
}
