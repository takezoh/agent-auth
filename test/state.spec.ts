import { describe, expect, it } from "vitest";
import {
  completeRecord,
  createRecord,
  decideRecord,
  operationFrom,
  resultOf,
  statusOf,
  viewRecord,
  type ApprovalRecord,
} from "../src/approval/state.js";

const operation = { tool: "demo.record_text", input: "exact", approver: "recipient", expiresAt: 2000 };
const record: ApprovalRecord = { operation, caller: "client", callerName: "ToolSmith", csrf: "c".repeat(64) };

describe("the approval state machine (pure)", () => {
  it("creates once and answers an identical retry", () => {
    expect(createRecord({ current: undefined, operation, caller: "client", callerName: "ToolSmith", csrf: "x", now: 1000, retainUntil: 5000 }))
      .toMatchObject({ kind: "created" });
    expect(createRecord({ current: record, operation, caller: "client", callerName: "ToolSmith", csrf: "x", now: 1000, retainUntil: 5000 }))
      .toMatchObject({ kind: "existing" });
    expect(createRecord({ current: record, operation: { ...operation, input: "changed" }, caller: "client", callerName: "ToolSmith", csrf: "x", now: 1000, retainUntil: 5000 }))
      .toMatchObject({ kind: "conflict" });
    expect(createRecord({ current: record, operation, caller: "other", callerName: "Other", csrf: "x", now: 1000, retainUntil: 5000 }))
      .toMatchObject({ kind: "not_found" });
    expect(createRecord({ current: undefined, operation, caller: "client", callerName: "ToolSmith", csrf: "x", now: 5000, retainUntil: 5000 }))
      .toMatchObject({ kind: "expired" });
    expect(createRecord({ current: undefined, operation: { ...operation, expiresAt: 900 }, caller: "client", callerName: "ToolSmith", csrf: "x", now: 1000, retainUntil: 5000 }))
      .toMatchObject({ kind: "expired" });
  });

  it("views only the designated approver", () => {
    expect(viewRecord(record, "recipient", 1000, 5000)).toMatchObject({ kind: "view", status: "pending" });
    expect(viewRecord(record, "another", 1000, 5000)).toMatchObject({ kind: "not_found" });
    expect(viewRecord(record, "recipient", 5000, 5000)).toMatchObject({ kind: "expired" });
  });

  it("decides once, with the right CSRF and choice", () => {
    expect(decideRecord(record, "recipient", record.csrf, "approved", 1000, 5000)).toMatchObject({ kind: "decided" });
    expect(decideRecord(record, "recipient", "wrong", "approved", 1000, 5000)).toMatchObject({ kind: "forbidden" });
    expect(decideRecord(record, "recipient", record.csrf, "maybe", 1000, 5000)).toMatchObject({ kind: "invalid" });
    expect(decideRecord(record, "another", record.csrf, "approved", 1000, 5000)).toMatchObject({ kind: "not_found" });
    const decided = { ...record, decision: "approved" as const };
    expect(decideRecord(decided, "recipient", record.csrf, "denied", 1000, 5000)).toMatchObject({ kind: "conflict" });
    expect(decideRecord(record, "recipient", record.csrf, "approved", 2000, 5000)).toMatchObject({ kind: "expired" });
  });

  it("completes only an approved request, once", () => {
    const approved = { ...record, decision: "approved" as const };
    expect(completeRecord(approved, "client", "result", 3000, 5000)).toMatchObject({ kind: "completed" });
    const completed = { ...approved, result: "result" };
    expect(completeRecord(completed, "client", "result", 3000, 5000)).toMatchObject({ kind: "unchanged" });
    expect(completeRecord(completed, "client", "changed", 3000, 5000)).toMatchObject({ kind: "conflict" });
    expect(completeRecord(record, "client", "result", 3000, 5000)).toMatchObject({ kind: "conflict" });
    expect(completeRecord(approved, "other", "result", 3000, 5000)).toMatchObject({ kind: "not_found" });
  });

  it("reports status and the result shape", () => {
    expect(statusOf(record, 1000)).toBe("pending");
    expect(statusOf({ ...record, decision: "approved" }, 1000)).toBe("approved");
    expect(statusOf({ ...record, decision: "denied" }, 1000)).toBe("denied");
    expect(statusOf(record, 2000)).toBe("expired");
    expect(statusOf({ ...record, decision: "approved", result: "r" }, 1000)).toBe("completed");

    expect(resultOf({ ...record, decision: "approved" }, 1000, 5000)).toEqual({ status: "approved", operation });
    expect(resultOf({ ...record, decision: "approved", result: "r" }, 1000, 5000)).toEqual({ status: "completed", result: "r" });
    expect(resultOf(record, 5000, 5000)).toBeUndefined();
  });

  it("validates an operation shape", () => {
    expect(operationFrom(operation)).toEqual(operation);
    expect(operationFrom({ ...operation, tool: "bad tool" })).toBeUndefined();
    expect(operationFrom({ ...operation, approver: "has space" })).toBeUndefined();
    expect(operationFrom({ ...operation, input: "x".repeat(8193) })).toBeUndefined();
  });
});
