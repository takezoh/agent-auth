/**
 * One Durable Object per approval request.
 *
 * The record is the single source of truth for the whole guarantee: the
 * operation is immutable, the approver is bound at creation, the human decision
 * is single-shot, and only the requesting caller can read or publish a result.
 * The object is addressed by the request id, so one request can never observe
 * another.
 */

import { constantTimeEqual, randomHex, SUBJECT, TOOL } from "../util.js";
import { RETENTION_MS, REQUEST_ID } from "./service.js";

const MAX_INPUT = 8192;

export const CALLER_HEADER = "x-approval-caller";
export const CALLER_NAME_HEADER = "x-approval-caller-name";
export const HUMAN_HEADER = "x-approval-human";
export const MAX_BODY = 32 * 1024;

type Operation = { tool: string; input: string; approver: string; expiresAt: number };
type Decision = "approved" | "denied";
type RecordState = {
  operation: Operation;
  caller: string;
  callerName: string;
  csrf: string;
  decision?: Decision;
  result?: string;
};

function operationFrom(value: unknown): Operation | undefined {
  if (!value || typeof value !== "object" ||
      !("tool" in value) || typeof value.tool !== "string" || !TOOL.test(value.tool) ||
      !("input" in value) || typeof value.input !== "string" || value.input.length > MAX_INPUT ||
      !("approver" in value) || typeof value.approver !== "string" || !SUBJECT.test(value.approver) ||
      !("expiresAt" in value) || typeof value.expiresAt !== "number" || !Number.isSafeInteger(value.expiresAt)) return;
  return { tool: value.tool, input: value.input, approver: value.approver, expiresAt: value.expiresAt };
}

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
        const now = Date.now();
        const current = storage.kv.get<RecordState>("request");
        if (now >= retainUntil) return empty(410);
        if (current) {
          if (current.caller !== caller) return empty(404);
          return JSON.stringify(current.operation) === JSON.stringify(operation) ? empty(200) : empty(409);
        }
        if (now >= operation.expiresAt) return empty(410);
        storage.kv.put("request", { operation, caller, callerName, csrf: randomHex(32) } satisfies RecordState);
        return empty(201);
      });
    }

    const body = action === "decide" || action === "complete" ? await request.text() : "";
    return storage.transactionSync(() => {
      const current = storage.kv.get<RecordState>("request");
      if (!current || (human ? current.operation.approver !== human : !caller || current.caller !== caller)) return empty(404);
      const now = Date.now();
      if (now >= retainUntil) return empty(410);
      const { operation, decision, result } = current;
      const live = now < operation.expiresAt;
      const status = result !== undefined ? "completed" : decision === "denied" ? "denied" :
        !live ? "expired" : decision ?? "pending";

      if (human && action === "view") return page({ ...current, status });
      if (human && action === "decide") {
        const form = new URLSearchParams(body);
        const choice = form.get("decision");
        if (!constantTimeEqual(form.get("csrf") ?? "", current.csrf)) return empty(403);
        if (choice !== "approved" && choice !== "denied") return empty(400);
        if (decision) return empty(409);
        if (!live) return empty(410);
        storage.kv.put("request", { ...current, decision: choice });
        return new Response(null, { status: 303, headers: { location: "/approval/" + id } });
      }
      if (caller && action === "result") {
        return Response.json({ status, ...(status === "approved" ? { operation } : {}),
          ...(result !== undefined ? { result } : {}) });
      }
      if (caller && action === "complete") {
        if (result !== undefined) return empty(result === body ? 200 : 409);
        if (decision !== "approved") return empty(409);
        storage.kv.put("request", { ...current, result: body });
        return empty(201);
      }
      return empty(404);
    });
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

const empty = (status: number) => new Response(null, { status });

// Display exact input as a quoted string, with explicit escapes for invisible formatting code
// points and HTML metacharacters encoded for a text node.
function show(value: string): string {
  return JSON.stringify(value)
    .replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, c => [...c].map(p => "\\u{" + p.codePointAt(0)?.toString(16) + "}").join(""))
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function page({ operation, caller, callerName, csrf, status }: RecordState & { status: string }): Response {
  const { tool, input, approver, expiresAt } = operation;
  const form = status === "pending" ? `<form method="post">
    <input type="hidden" name="csrf" value="${csrf}">
    <button name="decision" value="approved">Approve</button>
    <button name="decision" value="denied">Deny</button></form>` : "";
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Human approval</title><main><h1>Human approval</h1>
    <dl><dt>Status</dt><dd>${status}</dd>
    <dt>Requesting service</dt><dd>${show(callerName)} <small>(${show(caller)})</small></dd>
    <dt>Tool</dt><dd>${show(tool)}</dd><dt>Exact input (quoted)</dt><dd><pre dir="ltr">${show(input)}</pre></dd>
    <dt>Approver</dt><dd>${show(approver)}</dd><dt>Expiry (UTC)</dt><dd>${new Date(expiresAt).toISOString()}</dd></dl>
    ${form}</main></html>`, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      // A no-referrer document sends Origin: null on native form POSTs.
      "referrer-policy": "same-origin",
    },
  });
}
