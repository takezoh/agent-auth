/**
 * The immutable operation and the request id.
 *
 * The id carries its creation time, so the lifetime of a request is bounded by
 * both the id and the operation: an approver cannot be asked about an operation
 * far in the future, and a replayed id cannot outlive the retention window.
 */

import type { CallerRule } from "../config.js";
import { MAX_TTL_SECONDS } from "../config.js";
import { randomHex, SUBJECT, TOOL } from "../util.js";

export const RETENTION_MS = 24 * 60 * 60_000;
export const MAX_INPUT = 8192;
export const MAX_BODY = 32 * 1024;
export const REQUEST_ID = /^(\d{13})-[a-f0-9]{32}$/;

export interface Operation {
  readonly tool: string;
  readonly input: string;
  readonly approver: string;
  readonly expiresAt: number;
}

export function newRequestId(now = Date.now()): string {
  return `${now}-${randomHex(16)}`;
}

export function createdFromId(id: string): number | undefined {
  const match = REQUEST_ID.exec(id);
  return match ? Number(match[1]) : undefined;
}

export type Validation =
  | { ok: true; operation: Operation }
  | { ok: false; status: 400 | 403; message: string };

/**
 * Validates one create body against the caller's rule. The caller chooses the
 * operation, but the registry can narrow the tools and the approvers it may
 * name, and cap its lifetime.
 */
export function validateOperation(rule: CallerRule, value: unknown, created: number): Validation {
  if (value === null || typeof value !== "object") return invalid("Body must be a JSON object.");
  const raw = value as Record<string, unknown>;

  if (typeof raw.tool !== "string" || !TOOL.test(raw.tool)) {
    return invalid("tool must be 1-128 characters of [a-zA-Z0-9_.:-].");
  }
  if (rule.tools !== undefined && !rule.tools.includes(raw.tool)) {
    return { ok: false, status: 403, message: `tool ${raw.tool} is not allowed for this caller.` };
  }
  if (typeof raw.input !== "string" || raw.input.length > MAX_INPUT) {
    return invalid(`input must be a string of at most ${MAX_INPUT} UTF-16 code units.`);
  }
  if (typeof raw.approver !== "string" || !SUBJECT.test(raw.approver)) {
    return invalid("approver must be an Access subject.");
  }
  if (rule.approvers !== undefined && !rule.approvers.includes(raw.approver)) {
    return { ok: false, status: 403, message: "approver is not allowed for this caller." };
  }
  if (typeof raw.expiresAt !== "number" || !Number.isSafeInteger(raw.expiresAt)) {
    return invalid("expiresAt must be integer Unix milliseconds.");
  }
  const ceiling = created + Math.min(MAX_TTL_SECONDS, rule.maxTtlSeconds) * 1000;
  if (raw.expiresAt <= created || raw.expiresAt > ceiling) {
    return invalid(`expiresAt must be after the request id and within ${Math.min(MAX_TTL_SECONDS, rule.maxTtlSeconds)} seconds of it.`);
  }
  return {
    ok: true,
    operation: { tool: raw.tool, input: raw.input, approver: raw.approver, expiresAt: raw.expiresAt },
  };
}

function invalid(message: string): Validation {
  return { ok: false, status: 400, message };
}
