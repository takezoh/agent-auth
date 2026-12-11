import { describe, expect, it } from "vitest";
import { authenticateHuman, authenticateMachine, type TokenVerifier } from "../src/auth/index.js";
import type { ApprovalConfig } from "../src/config.js";

const clientId = "0123456789abcdef0123456789abcdef.access";
const config: ApprovalConfig = {
  team: "team.cloudflareaccess.com",
  machineAudience: "machine-aud",
  humanAudience: "human-aud",
  origin: "https://approval.test",
  callers: new Map([[clientId, { clientId, name: "ToolSmith", maxTtlSeconds: 900 }]]),
};

const machineVerifier: TokenVerifier = async () => ({
  identity: { clientId, via: "access-jwt" },
  claims: { aud: "machine-aud", exp: 2000, common_name: clientId },
});

const humanVerifier: TokenVerifier = async () => ({
  identity: { clientId: "owner@example.test", via: "access-jwt", email: "owner@example.test", subject: "recipient-subject" },
  claims: { aud: "human-aud", exp: 2000, email: "owner@example.test", sub: "recipient-subject" },
});

function request(jwt?: string): Request {
  return new Request("https://approval.test/mcp", {
    headers: jwt ? { "cf-access-jwt-assertion": jwt } : {},
  });
}

const failing: TokenVerifier = async () => {
  throw new Error("bad signature");
};

describe("the authentication boundary", () => {
  it("answers 401 without a token and 403 when the verifier refuses", async () => {
    expect(await authenticateMachine(request(), config, machineVerifier)).toEqual({ ok: false, status: 401 });
    expect(await authenticateHuman(request(), config, humanVerifier)).toEqual({ status: 401 });
    expect(await authenticateMachine(request("x"), config, failing)).toEqual({ ok: false, status: 403 });
    expect(await authenticateHuman(request("x"), config, failing)).toEqual({ status: 403 });
  });

  it("applies the machine policy to a verified token", async () => {
    expect(await authenticateMachine(request("x"), config, machineVerifier)).toEqual({
      ok: true,
      rule: config.callers.get(clientId),
    });
    // A human-shaped token verified for the machine audience is still refused.
    expect(await authenticateMachine(request("x"), config, humanVerifier)).toEqual({ ok: false, status: 403 });
  });

  it("applies the human policy to a verified token", async () => {
    expect(await authenticateHuman(request("x"), config, humanVerifier)).toEqual({ subject: "recipient-subject" });
    expect(await authenticateHuman(request("x"), config, machineVerifier)).toEqual({ status: 403 });
  });
});
