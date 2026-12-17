import { expect, it } from "vitest";

import { OUTSIDE_EVENT, type WorkOrigin } from "../peer-provenance.ts";
import type { RoutineRun } from "../routines.ts";
import { createOutsideEvents, outsideEvent } from "./outside-event.ts";

const webhookRun = (more: Partial<RoutineRun> = {}) => ({ id: "run-1", routineId: "hook", routineName: "Inbox", botId: "bot", threadId: "t", status: "running", triggerSource: "webhook", ...more }) as RoutineRun;

it("counts a webhook's or a connected app's run as an outside event, but not the follow-up of a wait a person set", () => {
  expect(outsideEvent(webhookRun())).toBe(true);
  expect(outsideEvent(webhookRun({ eventSource: "app", waitSetBy: "owner" }))).toBe(true);
  expect(outsideEvent(webhookRun({ eventSource: "wait" })), "a wait nobody is known to have set").toBe(true);
  expect(outsideEvent(webhookRun({ eventSource: "wait", waitSetBy: "person" }))).toBe(false);
  expect(outsideEvent(webhookRun({ triggerSource: "schedule" }))).toBe(false);
});

it("says a turn is outside work from its running event, or from the request it started with", () => {
  const runs = new Map<string, RoutineRun>();
  const requests = new Map<string, WorkOrigin>();
  const events = createOutsideEvents({ activeRun: (threadId) => runs.get(threadId) ?? null, requestOrigin: (threadId) => requests.get(threadId) });
  expect(events.eventTurn("t")).toBe(false);
  runs.set("t", webhookRun());
  expect(events.eventRun("t")).toBe(true);
  expect(events.eventTurn("t")).toBe(true);
  requests.set("u", OUTSIDE_EVENT);
  expect(events.eventRun("u")).toBe(false);
  expect(events.eventTurn("u")).toBe(true);
});
