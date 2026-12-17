import type { IncomingMessage, ServerResponse } from "node:http";
import { expect, it } from "vitest";

import type { InboxView } from "../../shared/inbox.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createInboxRoutes, type InboxRouteDeps } from "./inbox.ts";
import { PASS, type RouteContext } from "./table.ts";

const owner = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;
const view = { rows: [] } as unknown as InboxView;

function setup(deps: Partial<InboxRouteDeps> = {}) {
  const marked: string[] = [];
  const route = createInboxRoutes({
    view: () => view, count: () => 2, markAllRead: () => 0,
    markDone: (_auth, id) => (id === "ask" ? "an ask" : id === "line" ? "done" : "unknown"),
    markRead: (_auth, id, read = true) => { marked.push(`${id}:${read}`); return id === "line"; },
    ...deps,
  });
  const call = async (method: string, path: string) => {
    const sent: { status?: number; body?: any } = {};
    const out = await route({
      req: {} as IncomingMessage, res: {} as ServerResponse, url: new URL(path, "http://127.0.0.1"), path, method, auth: owner,
      readBody: (async () => ({})) as RouteContext["readBody"],
      json: ((_res: ServerResponse, status: number, body: unknown) => { sent.status = status; sent.body = body; }) as RouteContext["json"],
    });
    return { out, ...sent };
  };
  return { call, marked };
}

it("lists the inbox and how many of its lines wait on the person", async () => {
  const { call } = setup();
  expect(await call("GET", "/api/inbox")).toMatchObject({ status: 200, body: view });
  expect(await call("GET", "/api/inbox/count")).toMatchObject({ status: 200, body: { count: 2 } });
  expect((await call("POST", "/api/inbox")).status).toBe(405);
});

it("marks a line read, unread or done, and refuses to close an ask unanswered", async () => {
  const { call, marked } = setup();
  expect((await call("POST", "/api/inbox/line/read")).status).toBe(200);
  expect((await call("POST", "/api/inbox/line/unread")).status).toBe(200);
  expect(marked).toEqual(["line:true", "line:false"]);
  expect((await call("POST", "/api/inbox/line/done")).status).toBe(200);
  expect((await call("POST", "/api/inbox/ask/done")).status).toBe(409);
  expect((await call("POST", "/api/inbox/gone/read")).status).toBe(404);
});

it("answers 404 where there is no inbox, and passes any other path on", async () => {
  const { call } = setup({ view: () => null, count: () => null, markAllRead: () => null });
  expect((await call("GET", "/api/inbox")).status).toBe(404);
  expect((await call("GET", "/api/inbox/count")).status).toBe(404);
  expect((await call("POST", "/api/inbox/read-all")).status).toBe(404);
  expect((await call("GET", "/api/elsewhere")).out).toBe(PASS);
});
