// @vitest-environment happy-dom
import { act, createElement, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { menuOptions, openSelect, pickOption } from "@/testing/select";
import { ThreadFilterBar } from "./ThreadFilterBar";
import type { ThreadFilter } from "./thread-filter";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const owners = [{ key: "bot:a", name: "MausBot" }];
// The Inbox draws the bar inside a memoised panel, so a new language reaches it only through the bar itself.
const Bar = memo(ThreadFilterBar);

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("ThreadFilterBar", () => {
  it("opens the app's rounded menu for both pickers, and sets and clears the filter", async () => {
    const changes: ThreadFilter[] = [];
    const render = (filter: ThreadFilter) => act(async () => { root.render(createElement(Bar, { owners, filter, onChange: (next) => { changes.push(next); render(next); } })); });
    await render({});
    const menu = await openSelect(host.querySelector("[data-inbox-filter-status]")!);
    expect(menu.getAttribute("role")).toBe("listbox");
    expect(menu.className).toContain("bg-menu");
    await act(async () => { menuOptions().find((option) => option.dataset.value === "working")!.click(); });
    expect(changes.at(-1)?.status).toBe("working");
    await pickOption(host.querySelector("[data-inbox-filter-owner]")!, "bot:a");
    expect(changes.at(-1)?.owner?.key).toBe("bot:a");
    await pickOption(host.querySelector("[data-inbox-filter-owner]")!, "");
    expect(changes.at(-1)?.owner).toBeUndefined();
  });
});
