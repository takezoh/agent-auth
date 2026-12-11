import { describe, expect, it } from "vitest";
import { ApprovalClient, newRequestId, type ToolRegistry } from "../client/index.js";

interface Call {
  url: string;
  init: RequestInit;
}

function clientWith(handler: (call: Call) => Response): { client: ApprovalClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = new ApprovalClient({
    origin: "https://approval.test",
    clientId: "0123456789abcdef0123456789abcdef.access",
    clientSecret: "secret",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = { url: new URL(input as URL).toString(), init: init ?? {} };
      calls.push(call);
      return handler(call);
    }) as typeof fetch,
  });
  return { client, calls };
}

describe("the consumer client", () => {
  it("creates a request with the service-token headers and a caller-chosen id", async () => {
    const path = "/device/approvals/1700000000000-0123456789abcdef0123456789abcdef";
    const { client, calls } = clientWith(() => Response.json({ approvalUrl: "https://approval.test/approval/x" }, { status: 201 }));
    const id = "1700000000000-0123456789abcdef0123456789abcdef";
    const created = await client.create({
      requestId: id, tool: "demo.record_text", input: "exact", approver: "recipient-subject", expiresInSeconds: 60,
    });
    expect(created.id).toBe(id);
    expect(created.approvalUrl).toBe("https://approval.test/approval/x");
    expect(calls[0]?.url).toBe("https://approval.test" + path);
    expect(calls[0]?.init.method).toBe("PUT");
    expect((calls[0]?.init.headers as Record<string, string>)["cf-access-client-id"]).toBe("0123456789abcdef0123456789abcdef.access");
    expect((calls[0]?.init.headers as Record<string, string>)["cf-access-client-secret"]).toBe("secret");
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ tool: "demo.record_text", input: "exact" });
  });

  it("generates a well-formed id when none is supplied", () => {
    expect(newRequestId(1700000000000)).toMatch(/^1700000000000-[a-f0-9]{32}$/);
  });

  it("executes nothing unless the record is approved", async () => {
    const { client } = clientWith(() => Response.json({ status: "pending" }));
    let ran = false;
    const registry: ToolRegistry = { "demo.record_text": () => { ran = true; } };
    expect(await client.executeApproved("1700000000000-0123456789abcdef0123456789abcdef", registry))
      .toEqual({ status: "pending", executed: false });
    expect(ran).toBe(false);
  });

  it("runs the frozen operation, never an argument from the caller", async () => {
    const id = "1700000000000-0123456789abcdef0123456789abcdef";
    const seen: string[] = [];
    const { client, calls } = clientWith((call) => {
      if (call.url.endsWith("/result") && call.init.method === "PUT") return new Response(null, { status: 201 });
      return Response.json({
        status: "approved",
        operation: { tool: "demo.record_text", input: "frozen bytes", approver: "recipient-subject", expiresAt: Date.now() + 60_000 },
      });
    });
    const registry: ToolRegistry = { "demo.record_text": (input) => { seen.push(input); return "done"; } };
    const outcome = await client.executeApproved(id, registry, (output) => String(output));
    expect(outcome).toEqual({ status: "completed", executed: true, output: "done" });
    expect(seen).toEqual(["frozen bytes"]);
    const upload = calls.find((call) => call.init.method === "PUT" && call.url.endsWith("/result"));
    expect(upload?.init.body).toBe("done");
  });

  it("refuses an expired approval and an unregistered tool", async () => {
    const id = "1700000000000-0123456789abcdef0123456789abcdef";
    const { client } = clientWith(() => Response.json({
      status: "approved",
      operation: { tool: "demo.record_text", input: "x", approver: "recipient-subject", expiresAt: Date.now() - 1 },
    }));
    expect(await client.executeApproved(id, { "demo.record_text": () => "ran" }))
      .toEqual({ status: "expired", executed: false });

    const { client: other } = clientWith(() => Response.json({
      status: "approved",
      operation: { tool: "not.registered", input: "x", approver: "recipient-subject", expiresAt: Date.now() + 60_000 },
    }));
    await expect(other.executeApproved(id, {})).rejects.toThrow(/No registered tool/);
  });

  it("treats an unavailable request as expired", async () => {
    const { client } = clientWith(() => new Response(null, { status: 404 }));
    expect(await client.result("1700000000000-0123456789abcdef0123456789abcdef")).toEqual({ status: "expired" });
  });
});
