/**
 * The approval operations, independent of HTTP.
 *
 * Both the machine HTTP API and the MCP tools call these functions, so the
 * guarantees (idempotent create, immutable operation, caller-bound reads, one
 * result) live in the Durable Object and are reached the same way from either
 * surface.
 */

import type { CallerRule } from "../config.js";
import { CALLER_HEADER, CALLER_NAME_HEADER } from "./object.js";
import { createdFromId, validateOperation, REQUEST_ID, RETENTION_MS, type Operation } from "./service.js";

export interface CreateOutcome {
  ok: boolean;
  status: number;
  message?: string;
  operation?: Operation;
}

export interface ResultOutcome {
  status: number;
  body?: Record<string, unknown>;
}

const stub = (namespace: DurableObjectNamespace, id: string) => namespace.get(namespace.idFromName(id));

/**
 * Creates a request under a caller-chosen id. The id carries its creation time,
 * so a retry with the same id and operation is answered 200, and an altered
 * retry is 409 — the caller can save the id before sending and recover.
 */
export async function createRequest(
  namespace: DurableObjectNamespace,
  rule: CallerRule,
  id: string,
  value: unknown,
  now = Date.now(),
): Promise<CreateOutcome> {
  if (!REQUEST_ID.test(id)) return { ok: false, status: 404, message: "Invalid request id." };
  const created = createdFromId(id);
  if (created === undefined) return { ok: false, status: 404, message: "Invalid request id." };
  if (created > now + 30_000 || now >= created + RETENTION_MS) {
    return { ok: false, status: 410, message: "Request id is outside the allowed clock window." };
  }
  const validated = validateOperation(rule, value, created);
  if (!validated.ok) return { ok: false, status: validated.status, message: validated.message };

  const response = await stub(namespace, id).fetch(`https://approval.internal/create/${id}`, {
    method: "POST",
    headers: { [CALLER_HEADER]: rule.clientId, [CALLER_NAME_HEADER]: rule.name },
    body: JSON.stringify(validated.operation),
  });
  if (response.status === 200 || response.status === 201) {
    return { ok: true, status: response.status, operation: validated.operation };
  }
  return { ok: false, status: response.status, message: `Request could not be created (HTTP ${response.status}).` };
}

/** Reads the state. Only the caller that created the request can see it. */
export async function readResult(
  namespace: DurableObjectNamespace,
  callerId: string,
  id: string,
): Promise<ResultOutcome> {
  if (!REQUEST_ID.test(id)) return { status: 404 };
  const response = await stub(namespace, id).fetch(`https://approval.internal/result/${id}`, {
    method: "GET",
    headers: { [CALLER_HEADER]: callerId },
  });
  if (response.status !== 200) return { status: response.status };
  return { status: 200, body: (await response.json()) as Record<string, unknown> };
}

/**
 * Stores the result of an approved operation. The first upload wins; an
 * identical retry is 200 and an altered one is 409.
 */
export async function completeRequest(
  namespace: DurableObjectNamespace,
  callerId: string,
  id: string,
  body: string,
): Promise<number> {
  if (!REQUEST_ID.test(id)) return 404;
  const response = await stub(namespace, id).fetch(`https://approval.internal/complete/${id}`, {
    method: "POST",
    headers: { [CALLER_HEADER]: callerId },
    body,
  });
  return response.status;
}
