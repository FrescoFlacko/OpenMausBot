import type { IncomingMessage } from "node:http";
import { routineForViewer, routineRunVisible, routineVisible, type VisibleSet } from "../bot-visibility.ts";
import type { RequestAuth } from "../request-auth.ts";
import { routineModelRefusal, type RoutineModelChecks } from "../routine-input.ts";
import { routineLendRefusal } from "../routine-lending.ts";
import { routineRunLimits } from "../routine-run-limits.ts";
import { routineHistoryFor, routineRunsFor } from "../routine-run-window.ts";
import type { Routine, RoutineManager } from "../routines.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

interface RoutineAuthors {
  record(id: string, routine: Routine): void;
  authored(id: string, routine: Routine): boolean;
  remove(id: string): void;
}

export interface RoutineRouteDeps {
  routines(): RoutineManager;
  visibleFor(auth: RequestAuth): VisibleSet;
  hiddenRoutineTarget(body: unknown, visible: VisibleSet): string | null;
  ownerOrAdmin(auth: RequestAuth): boolean;
  routineModelChecks: RoutineModelChecks;
  ownerRoutineAuthors: RoutineAuthors | null;
  ownerRoutineEdited(auth: RequestAuth, routine: Routine, ownerPrompt: boolean): void;
  recordOwnerStartedRun(runId: string): void;
}

export function createRoutineRoutes(deps: RoutineRouteDeps): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }: RouteContext) => {
    const visible = deps.visibleFor(auth);
    const routines = deps.routines();
    if (path === "/api/routines" && method === "GET") {
      return json(res, 200, {
        routines: routines.listRoutines().filter((routine) => routineVisible(routine, visible)).map((routine) => routineForViewer(routine, visible)),
        runs: routineRunsFor((from, to) => routines.listRuns(from, to), url.searchParams).filter((run) => routineRunVisible(run, visible)),
        ...routineHistoryFor(routines, url.searchParams, (routine) => routineVisible(routine, visible)),
        runLimits: routineRunLimits(),
      });
    }
    const routineBodyRefusal = (body: unknown, existing?: Routine): { status: number; error: string } | null => {
      const hidden = deps.hiddenRoutineTarget(body, visible);
      return hidden ? { status: 404, error: hidden } : routineLendRefusal(body, existing, deps.ownerOrAdmin(auth), false) ?? routineModelRefusal(body, deps.routineModelChecks, existing);
    };
    if (path === "/api/routines" && method === "POST") {
      const body = await readBody(req as IncomingMessage);
      const refused = routineBodyRefusal(body);
      if (refused) return json(res, refused.status, { error: refused.error });
      const routine = routines.create(body as never);
      if (deps.ownerOrAdmin(auth)) deps.ownerRoutineAuthors?.record(routine.id, routine);
      return json(res, 201, { routine });
    }
    if (path === "/api/routines/wake" && method === "GET") {
      return json(res, 200, routines.wakeHold());
    }
    let routineMatch = path.match(/^\/api\/routines\/([\w-]+)\/run$/);
    if (routineMatch && method === "POST") {
      const run = routines.runNow(routineMatch[1]!);
      if (run && deps.ownerOrAdmin(auth)) deps.recordOwnerStartedRun(run.id);
      return run ? json(res, 201, { run }) : json(res, 404, { error: "no such routine" });
    }
    routineMatch = path.match(/^\/api\/routines\/([\w-]+)$/);
    if (routineMatch && method === "PATCH") {
      const id = routineMatch[1]!;
      const body = await readBody(req as IncomingMessage);
      const refused = routineBodyRefusal(body, routines.listRoutines().find((candidate) => candidate.id === id));
      if (refused) return json(res, refused.status, { error: refused.error });
      const authors = deps.ownerRoutineAuthors;
      const before = authors ? routines.listRoutines().find((candidate) => candidate.id === id) : undefined;
      const wasOwners = Boolean(before && authors?.authored(before.id, before));
      const routine = routines.update(id, body as never);
      if (routine) deps.ownerRoutineEdited(auth, routine, wasOwners || Boolean(body && typeof body === "object" && "prompt" in body));
      return routine ? json(res, 200, { routine }) : json(res, 404, { error: "no such routine" });
    }
    if (routineMatch && method === "DELETE") {
      const id = routineMatch[1]!;
      const removed = routines.remove(id);
      if (removed) deps.ownerRoutineAuthors?.remove(id);
      return removed ? json(res, 200, { ok: true }) : json(res, 404, { error: "no such routine" });
    }
    if (path === "/api/routine-runs/seen-all" && method === "POST") {
      return json(res, 200, { runs: routines.markAllSeen((run) => routineVisible(run, visible)) });
    }
    const runMatch = path.match(/^\/api\/routine-runs\/([\w-]+)\/(cancel|seen)$/);
    if (runMatch && method === "POST") {
      const run = runMatch[2] === "cancel"
        ? await routines.cancelRun(runMatch[1]!)
        : routines.markSeen(runMatch[1]!);
      return run ? json(res, 200, { run }) : json(res, 404, { error: "no such active run" });
    }
    return PASS;
  };
}
