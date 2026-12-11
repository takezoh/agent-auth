import { describe, expect, it } from "vitest";
import type { TokenVerifier } from "../src/auth/index.js";
import type { ApprovalConfig } from "../src/config.js";
import { humanRequest, type HumanApprovalPort } from "../src/human/channel.js";

const origin = "https://approval.test";
const id = "1700000000000-0123456789abcdef0123456789abcdef";
const config: ApprovalConfig = {
  team: "team.cloudflareaccess.com",
  machineAudience: "machine-aud",
  humanAudience: "human-aud",
  origin,
  callers: new Map(),
};

const humanVerify: TokenVerifier = async () => ({
  identity: { clientId: "owner@example.test", via: "access-jwt", email: "owner@example.test", subject: "recipient" },
  claims: { aud: "human-aud", exp: 2000, email: "owner@example.test", sub: "recipient" },
});

const machineVerify: TokenVerifier = async () => ({
  identity: { clientId: "0123456789abcdef0123456789abcdef.access", via: "access-jwt" },
  claims: { aud: "machine-aud", exp: 2000, common_name: "0123456789abcdef0123456789abcdef.access" },
});

interface Call {
  kind: "view" | "decide";
  id: string;
  subject: string;
  csrf?: string;
  choice?: string;
}

function fakePort(): { port: HumanApprovalPort; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    port: {
      async view(received, subject) {
        calls.push({ kind: "view", id: received, subject });
        return { status: 200, html: "<html>approval</html>" };
      },
      async decide(received, subject, csrf, choice) {
        calls.push({ kind: "decide", id: received, subject, csrf, choice });
        return { status: 303, location: `/approval/${received}` };
      },
    },
  };
}

function request(method: string, options: { jwt?: string; origin?: string | null; contentType?: string; body?: string } = {}): Request {
  const headers: Record<string, string> = {};
  if (options.jwt) headers["cf-access-jwt-assertion"] = options.jwt;
  if (options.contentType) headers["content-type"] = options.contentType;
  if (options.origin !== null) headers.origin = options.origin ?? origin;
  return new Request(`${origin}/approval/${id}`, { method, headers, ...(options.body ? { body: options.body } : {}) });
}

describe("the human channel", () => {
  it("refuses a missing or non-human token before touching the record", async () => {
    const { port, calls } = fakePort();
    expect((await humanRequest(request("GET"), config, port, id)).status).toBe(401);
    expect((await humanRequest(request("GET", { jwt: "x" }), config, port, id, machineVerify)).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("views with the authenticated subject", async () => {
    const { port, calls } = fakePort();
    const response = await humanRequest(request("GET", { jwt: "x" }), config, port, id, humanVerify);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("approval");
    expect(calls).toEqual([{ kind: "view", id, subject: "recipient" }]);
  });

  it("decides only with the exact origin and a form body", async () => {
    const { port, calls } = fakePort();
    const body = new URLSearchParams({ csrf: "c".repeat(64), decision: "approved" }).toString();

    expect((await humanRequest(request("POST", { jwt: "x", origin: "https://elsewhere.test", contentType: "application/x-www-form-urlencoded", body }), config, port, id, humanVerify)).status).toBe(403);
    expect((await humanRequest(request("POST", { jwt: "x", contentType: "application/json", body }), config, port, id, humanVerify)).status).toBe(415);
    expect(calls).toEqual([]);

    const response = await humanRequest(request("POST", { jwt: "x", contentType: "application/x-www-form-urlencoded", body }), config, port, id, humanVerify);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`/approval/${id}`);
    expect(calls).toEqual([{ kind: "decide", id, subject: "recipient", csrf: "c".repeat(64), choice: "approved" }]);
  });
});
