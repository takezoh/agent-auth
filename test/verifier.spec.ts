import { describe, expect, it } from "vitest";
import { AccessJwtError } from "../src/auth/claims.js";
import type { Jwk, KeySource } from "../src/auth/verifier.js";
import { createVerifier, identityFrom } from "../src/auth/verifier.js";

const team = "team.cloudflareaccess.com";
const jwk: Jwk = { kty: "RSA", kid: "k1", n: "n", e: "AQAB" };

const b64 = (value: unknown): string =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function signatureByte(byte: number): string {
  return btoa(String.fromCharCode(byte)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function token(claims: Record<string, unknown>, options: { kid?: string; byte?: number } = {}): string {
  return `${b64({ alg: "RS256", kid: options.kid ?? "k1" })}.${b64(claims)}.${signatureByte(options.byte ?? 1)}`;
}

const claims = {
  iss: "https://team.cloudflareaccess.com",
  aud: "aud",
  exp: 2000,
  common_name: "0123456789abcdef0123456789abcdef.access",
  email: "owner@example.test",
  sub: "recipient-subject",
};

function build(overrides: {
  keys?: KeySource;
  verify?: (signature: Uint8Array) => boolean;
  now?: () => number;
  skew?: number;
} = {}) {
  return createVerifier({
    teamDomain: team,
    audience: "aud",
    keys: overrides.keys ?? { key: async () => jwk },
    signatures: {
      verify: async (_jwk, _input, signature) => (overrides.verify ?? ((bytes) => bytes[0] === 1))(signature),
    },
    clock: { now: overrides.now ?? (() => 1_000_000) },
    clockSkewSeconds: overrides.skew ?? 0,
  });
}

describe("the verifier over fake ports", () => {
  it("returns the identity and the claims a verified token proved", async () => {
    const verified = await build()(token(claims));
    expect(verified.identity.clientId).toBe(claims.common_name);
    expect(verified.identity.email).toBe(claims.email);
    expect(verified.identity.subject).toBe(claims.sub);
    expect(verified.claims).toEqual(claims);
  });

  it("asks the key source for the header kid", async () => {
    const asked: string[] = [];
    await build({ keys: { key: async (kid) => { asked.push(kid); return jwk; } } })(token(claims));
    expect(asked).toEqual(["k1"]);
  });

  it("refuses a bad signature", async () => {
    await expect(build()(token(claims, { byte: 2 }))).rejects.toMatchObject({ code: "bad_signature" });
  });

  it("refuses an expired token and honours the skew", async () => {
    const expired = token({ ...claims, exp: 999 });
    await expect(build()(expired)).rejects.toMatchObject({ code: "expired_token" });
    await expect(build({ skew: 30 })(expired)).resolves.toBeDefined();
  });

  it("propagates an unknown key from the key source", async () => {
    const keys: KeySource = {
      key: async (kid) => {
        if (kid !== "k1") throw new AccessJwtError("unknown_key", "not in JWKS");
        return jwk;
      },
    };
    await expect(build({ keys })(token({ ...claims, common_name: undefined }, { kid: "k2" })))
      .rejects.toMatchObject({ code: "unknown_key" });
  });

  it("refuses a token with no identity", async () => {
    await expect(build()(token({ iss: claims.iss, aud: "aud", exp: 2000 })))
      .rejects.toMatchObject({ code: "no_identity" });
  });
});

describe("identity derivation", () => {
  it("prefers common_name, then email, then sub", () => {
    expect(identityFrom({ common_name: "c", email: "e", sub: "s" }, "access-jwt")?.clientId).toBe("c");
    expect(identityFrom({ email: "e", sub: "s" }, "access-jwt")?.clientId).toBe("e");
    expect(identityFrom({ sub: "s" }, "access-jwt")?.clientId).toBe("s");
    expect(identityFrom({}, "access-jwt")).toBeUndefined();
  });
});
