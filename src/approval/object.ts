/**
 * One Durable Object per approval request: the storage adapter.
 *
 * The object owns the record's lifetime (one key, one alarm) and maps pure
 * outcomes from `state.ts` to HTTP statuses. It contains no rule of its own, so
 * the guarantee can be tested without workerd.
 */

import { randomHex } from "../util.js";
import { RETENTION_MS, REQUEST_ID } from "./service.js";
import {
  completeRecord,
  createRecord,
  decideRecord,
  operationFrom,
  resultOf,
  viewRecord,
  type ApprovalRecord,
} from "./state.js";
import { approvalPage } from "./page.js";

export const CALLER_HEADER = "x-approval-caller";
export const CALLER_NAME_HEADER = "x-approval-caller-name";
export const HUMAN_HEADER = "x-approval-human";
export const MAX_BODY = 32 * 1024;

export class DeviceApproval {
  constructor(private readonly ctx: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const [, action, id] = url.pathname.split("/");
    const match = REQUEST_ID.exec(id ?? "");
    if (!match) return empty(404);
    const created = Number(match[1]);
    const retainUntil = created + RETENTION_MS;
    const storage = this.ctx.storage;
    const caller = request.headers.get(CALLER_HEADER);
    const callerName = request.headers.get(CALLER_NAME_HEADER);
    const human = request.headers.get(HUMAN_HEADER);

    if (action === "create" && caller && callerName) {
      const operation = operationFrom(await request.json().catch(() => null));
      if (!operation || operation.expiresAt <= created || operation.expiresAt > created + 15 * 60_000) return empty(400);
      // A fixed alarm for this ID is installed before storing sensitive data.
      if (created > Date.now() + 30_000 || Date.now() >= retainUntil) return empty(410);
      await storage.setAlarm(retainUntil);
      return storage.transactionSync(() => {
        const outcome = createRecord({
          current: storage.kv.get<ApprovalRecord>("request"),
          operation,
          caller,
          callerName,
          csrf: randomHex(32),
          now: Date.now(),
          retainUntil,
        });
        switch (outcome.kind) {
          case "created":
            storage.kv.put("request", outcome.record);
            return empty(201);
          case "existing":
            return empty(200);
          case "conflict":
            return empty(409);
          case "not_found":
            return empty(404);
          case "expired":
            return empty(410);
        }
      });
    }

    const body = action === "decide" || action === "complete" ? await request.text() : "";
    return storage.transactionSync(() => {
      const current = storage.kv.get<ApprovalRecord>("request");
      const now = Date.now();

      if (human && action === "view") {
        const outcome = viewRecord(current, human, now, retainUntil);
        if (outcome.kind === "view") return approvalPage(outcome.record, outcome.status, id ?? "");
        return empty(outcome.kind === "expired" ? 410 : 404);
      }

      if (human && action === "decide") {
        const form = new URLSearchParams(body);
        const outcome = decideRecord(
          current,
          human,
          form.get("csrf") ?? "",
          form.get("decision") ?? "",
          now,
          retainUntil,
        );
        if (outcome.kind === "decided") {
          storage.kv.put("request", outcome.record);
          return new Response(null, { status: 303, headers: { location: "/approval/" + id } });
        }
        return empty(statusOf(outcome.kind));
      }

      if (caller && action === "result") {
        // Only the caller that created the request may read it.
        if (!current || current.caller !== caller) return empty(404);
        const result = resultOf(current, now, retainUntil);
        return result === undefined ? empty(410) : Response.json(result);
      }

      if (caller && action === "complete") {
        const outcome = completeRecord(current, caller, body, now, retainUntil);
        if (outcome.kind === "completed") {
          storage.kv.put("request", outcome.record);
          return empty(201);
        }
        if (outcome.kind === "unchanged") return empty(200);
        return empty(statusOf(outcome.kind));
      }

      return empty(404);
    });
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

const empty = (status: number) => new Response(null, { status });

function statusOf(kind: "not_found" | "forbidden" | "invalid" | "conflict" | "expired"): number {
  switch (kind) {
    case "not_found":
      return 404;
    case "forbidden":
      return 403;
    case "invalid":
      return 400;
    case "conflict":
      return 409;
    case "expired":
      return 410;
  }
}
