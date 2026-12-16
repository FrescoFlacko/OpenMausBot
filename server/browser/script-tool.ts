// The agent_browser_script tool as a bot is shown it, for sizing a session's tool list.

export const SCRIPT_TOOL = "agent_browser_script";

/** Codex gives up on a tool call near 60 s and the browser's MCP proxy at 130 s, so a whole script answers before either. */
export const SCRIPT_DEFAULT_MS = 45_000;
export const SCRIPT_MAX_MS = 50_000;

/** The rule the tool and both browser prompts lead with, written for small models: the first sentence is what a tool
 * list cut to its shortest still shows. */
export const SCRIPT_RULE = "When a task needs 3 or more browser actions that don't need you to look at the page in between (filling and submitting a form, paging through a table, clicking through to a value), use ONE agent_browser_script call instead of separate calls.";

function description(chrome: boolean): string {
  const targets = chrome
    ? "Targets: a ref from the latest snapshot (e12), CSS, text=Next for the element showing that text, or role=button[name=\"Save\"]."
    : "Targets: a ref from the latest snapshot (e12), CSS, or text=Next for the element showing that text.";
  return [
    `${SCRIPT_RULE} Use the single tools for a one-off look, or when you must see the page before choosing the next action.`,
    "Actions wait for the page they open to load: never sleep after them. page.wait is only for something that appears later.",
    "The script is the body of an async function: await, loops, try/catch and return work; no imports, timers or fetch. Each page function is one browser step; a failed step throws (catch it to go on; uncaught, it stops the script). Nothing is retried.",
    `${targets} Refs stop applying once the page changes; then use selectors.`,
    "Actions: page.open(url), page.click(t), page.fill(t, text, {submit: true}), page.type(t, text), page.press(key), page.select(t, values), page.check(t, on = true), page.hover(t), page.scroll({dy, dx, target}), page.back(), page.forward(), page.reload(), page.tab(id).",
    "Waits: page.wait({text, target, gone, urlIncludes, load, ms, timeoutMs}), sleep(ms).",
    "Reads: page.text(t) one element's text (page.text() alone is the whole page: give a target), page.eval(js), page.snapshot(), page.url(), page.title(), page.tabs().",
    "Return only what you need. The answer holds it, console.log lines, the steps that ran, and the page's elements with current refs (view: false leaves those out).",
    "Example:\nawait page.fill(\"#email\", \"ada@example.com\");\nawait page.select(\"#plan\", \"pro\");\nawait page.check(\"#terms\");\nawait page.click(\"text=Create account\");\nreturn await page.text(\"h1\");",
    "Paging until a row shows up:\nfor (let i = 0; i < 20; i++) {\n  const row = await page.eval(`[...document.querySelectorAll(\"tr\")].map((r) => r.innerText).find((t) => t.includes(\"Grace\"))`);\n  if (row) return row;\n  await page.click(\"text=Next\");\n}",
  ].join("\n");
}

type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };

/** The tool as a bot is shown it; the description is the only place a model learns the page functions. */
export function scriptToolSpec(chrome: boolean): ToolSpec {
  return {
    name: SCRIPT_TOOL,
    description: description(chrome),
    inputSchema: {
      type: "object", additionalProperties: false, required: ["script"],
      properties: {
        script: { type: "string", minLength: 1, maxLength: 20_000, description: "The program: the body of an async function that calls page functions and may return a JSON value." },
        timeoutMs: { type: "integer", minimum: 1_000, maximum: SCRIPT_MAX_MS, description: `The most time the whole script may take, in milliseconds. Defaults to ${SCRIPT_DEFAULT_MS}.` },
        view: { type: "boolean", description: "false leaves the page's elements out of the answer." },
      },
    },
  };
}

/** The engine's tool list with the script tool right after the tools that open and read a page: a list held to a
 * model's tool limit keeps its first tools (tool-count-limit.ts), so the script tool is not the one left out. The
 * engine's own answer (agent-browser's is shared between sessions) is never changed. */
export function withScriptTool(result: unknown, chrome: boolean): unknown {
  const tools = (result as { tools?: unknown } | null)?.tools;
  if (!result || typeof result !== "object" || !Array.isArray(tools)) return result;
  const nameOf = (entry: unknown) => (entry as { name?: unknown } | null)?.name;
  const others = tools.filter((entry) => nameOf(entry) !== SCRIPT_TOOL);
  const lead = Math.max(others.findIndex((entry) => nameOf(entry) === "agent_browser_open"), others.findIndex((entry) => nameOf(entry) === "agent_browser_snapshot"));
  const at = lead < 0 ? 0 : lead + 1;
  return { ...result, tools: [...others.slice(0, at), scriptToolSpec(chrome), ...others.slice(at)] };
}
