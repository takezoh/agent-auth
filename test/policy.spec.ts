import { describe, expect, it } from "vitest";
import type { CallerRule } from "../src/config.js";
import type { AccessClaims } from "../src/auth/claims.js";
import type { VerifiedIdentity } from "../src/auth/identity.js";
import { humanIdentity, machineIdentity } from "../src/auth/policy.js";

const callers = new Map<string, CallerRule>([
  ["0123456789abcdef0123456789abcdef.access", {
    clientId: "0123456789abcdef0123456789abcdef.access",
    name: "ToolSmith",
    maxTtlSeconds: 900,
  }],
]);

const machineId: VerifiedIdentity = {
  clientId: "0123456789abcdef0123456789abcdef.access",
  via: "access-jwt",
};

function machine(claims: Partial<AccessClaims>, identity: VerifiedIdentity = machineId) {
  return machineIdentity({
    claims: { iss: "https://team.cloudflareaccess.com", aud: "machine-aud", exp: 2000, ...claims },
    identity,
    audience: "machine-aud",
    callers,
  });
}

describe("machine identity", () => {
  it("accepts a registered service token with the machine-only audience", () => {
    expect(machine({ common_name: machineId.clientId })).toEqual({
      ok: true,
      rule: callers.get(machineId.clientId),
    });
  });

  it("refuses a shared audience, a human token, a mismatch and an unregistered client", () => {
    expect(machine({ aud: ["machine-aud", "human-aud"], common_name: machineId.clientId }))
      .toEqual({ ok: false, status: 403 });
    expect(machine({ common_name: machineId.clientId, email: "owner@example.test" }))
      .toEqual({ ok: false, status: 403 });
    expect(machine({ common_name: "other" })).toEqual({ ok: false, status: 403 });
    expect(machine({})).toEqual({ ok: false, status: 403 });
    expect(machine({ common_name: machineId.clientId }, {
      clientId: "11111111111111111111111111111111.access",
      via: "access-jwt",
    })).toEqual({ ok: false, status: 403 });
    expect(machine({ common_name: "11111111111111111111111111111111.access" }))
      .toEqual({ ok: false, status: 403 });
  });
});

describe("human identity", () => {
  const humanId: VerifiedIdentity = {
    clientId: "owner@example.test",
    via: "access-jwt",
    email: "owner@example.test",
    subject: "recipient-subject",
  };

  function human(claims: Partial<AccessClaims>, identity: VerifiedIdentity = humanId) {
    return humanIdentity({
      claims: { iss: "https://team.cloudflareaccess.com", aud: "human-aud", exp: 2000, ...claims },
      identity,
      audience: "human-aud",
    });
  }

  it("accepts a verified human with an exclusive audience", () => {
    expect(human({ email: "owner@example.test", sub: "recipient-subject" }))
      .toEqual({ subject: "recipient-subject" });
  });

  it("refuses a service token, a shared audience and a missing email or subject", () => {
    expect(human({ email: "owner@example.test", sub: "recipient-subject", common_name: "x" }))
      .toEqual({ status: 403 });
    expect(human({ aud: ["human-aud", "machine-aud"], email: "owner@example.test", sub: "recipient-subject" }))
      .toEqual({ status: 403 });
    expect(human({ sub: "recipient-subject" }, { clientId: "s", via: "access-jwt", subject: "recipient-subject" }))
      .toEqual({ status: 403 });
    expect(human({ email: "owner@example.test" }, { clientId: "e", via: "access-jwt", email: "owner@example.test" }))
      .toEqual({ status: 403 });
    expect(human({}, { clientId: "e", via: "access-jwt", email: "owner@example.test", subject: "has space" }))
      .toEqual({ status: 403 });
  });
});
