/**
 * The approval record's rules, as pure functions.
 *
 * A record is the whole guarantee: the operation is immutable, the approver is
 * bound, the decision is single-shot, and only the creating caller can read or
 * publish a result. The Durable Object only moves data in and out of storage;
 * these functions decide.
 */

import { constantTimeEqual, SUBJECT, TOOL } from "../util.js";

export const MAX_INPUT = 8192;

export interface Operation {
  readonly tool: string;
  readonly input: string;
  readonly approver: string;
  readonly expiresAt: number;
}

export type Decision = "approved" | "denied";

export interface ApprovalRecord {
  readonly operation: Operation;
  readonly caller: string;
  readonly callerName: string;
  readonly csrf: string;
  readonly decision?: Decision;
  readonly result?: string;
}

export type Status = "pending" | "approved" | "denied" | "expired" | "completed";

export function operationFrom(value: unknown): Operation | undefined {
  if (!value || typeof value !== "object" ||
      !("tool" in value) || typeof value.tool !== "string" || !TOOL.test(value.tool) ||
      !("input" in value) || typeof value.input !== "string" || value.input.length > MAX_INPUT ||
      !("approver" in value) || typeof value.approver !== "string" || !SUBJECT.test(value.approver) ||
      !("expiresAt" in value) || typeof value.expiresAt !== "number" || !Number.isSafeInteger(value.expiresAt)) return;
  return { tool: value.tool, input: value.input, approver: value.approver, expiresAt: value.expiresAt };
}

export function statusOf(record: ApprovalRecord, now: number): Status {
  if (record.result !== undefined) return "completed";
  if (record.decision === "denied") return "denied";
  if (now >= record.operation.expiresAt) return "expired";
  return record.decision ?? "pending";
}

export type CreateOutcome =
  | { readonly kind: "created" | "existing"; readonly record: ApprovalRecord }
  | { readonly kind: "conflict" }
  | { readonly kind: "not_found" }
  | { readonly kind: "expired" };

export function createRecord(input: {
  current: ApprovalRecord | undefined;
  operation: Operation;
  caller: string;
  callerName: string;
  csrf: string;
  now: number;
  retainUntil: number;
}): CreateOutcome {
  if (input.now >= input.retainUntil) return { kind: "expired" };
  if (input.current) {
    if (input.current.caller !== input.caller) return { kind: "not_found" };
    return JSON.stringify(input.current.operation) === JSON.stringify(input.operation)
      ? { kind: "existing", record: input.current }
      : { kind: "conflict" };
  }
  if (input.now >= input.operation.expiresAt) return { kind: "expired" };
  return {
    kind: "created",
    record: {
      operation: input.operation,
      caller: input.caller,
      callerName: input.callerName,
      csrf: input.csrf,
    },
  };
}

export type ViewOutcome =
  | { readonly kind: "view"; readonly record: ApprovalRecord; readonly status: Status }
  | { readonly kind: "not_found" }
  | { readonly kind: "expired" };

export function viewRecord(
  record: ApprovalRecord | undefined,
  human: string,
  now: number,
  retainUntil: number,
): ViewOutcome {
  if (!record || record.operation.approver !== human) return { kind: "not_found" };
  if (now >= retainUntil) return { kind: "expired" };
  return { kind: "view", record, status: statusOf(record, now) };
}

export type DecideOutcome =
  | { readonly kind: "decided"; readonly record: ApprovalRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "invalid" }
  | { readonly kind: "conflict" }
  | { readonly kind: "expired" };

export function decideRecord(
  record: ApprovalRecord | undefined,
  human: string,
  csrf: string,
  choice: string,
  now: number,
  retainUntil: number,
): DecideOutcome {
  if (!record || record.operation.approver !== human) return { kind: "not_found" };
  if (now >= retainUntil) return { kind: "expired" };
  if (!constantTimeEqual(csrf, record.csrf)) return { kind: "forbidden" };
  if (choice !== "approved" && choice !== "denied") return { kind: "invalid" };
  if (record.decision !== undefined) return { kind: "conflict" };
  if (now >= record.operation.expiresAt) return { kind: "expired" };
  return { kind: "decided", record: { ...record, decision: choice } };
}

export type CompleteOutcome =
  | { readonly kind: "completed" | "unchanged"; readonly record: ApprovalRecord }
  | { readonly kind: "conflict" }
  | { readonly kind: "not_found" }
  | { readonly kind: "expired" };

export function completeRecord(
  record: ApprovalRecord | undefined,
  caller: string,
  body: string,
  now: number,
  retainUntil: number,
): CompleteOutcome {
  if (!record || record.caller !== caller) return { kind: "not_found" };
  if (now >= retainUntil) return { kind: "expired" };
  if (record.result !== undefined) {
    return record.result === body ? { kind: "unchanged", record } : { kind: "conflict" };
  }
  if (record.decision !== "approved") return { kind: "conflict" };
  return { kind: "completed", record: { ...record, result: body } };
}

export function resultOf(
  record: ApprovalRecord | undefined,
  now: number,
  retainUntil: number,
): { status: Status; operation?: Operation; result?: string } | undefined {
  if (!record || now >= retainUntil) return;
  const status = statusOf(record, now);
  return {
    status,
    ...(status === "approved" ? { operation: record.operation } : {}),
    ...(record.result !== undefined ? { result: record.result } : {}),
  };
}
