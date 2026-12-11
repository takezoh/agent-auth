import { describe, expect, it } from "vitest";
import {
  AccessJwtError,
  exclusiveAudience,
  parseAccessJwt,
  validateClaims,
} from "../src/auth/claims.js";

const b64 = (value: unknown): string =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function token(header: unknown, claims: unknown, signature = b64("sig")): string {
  return `${b64(header)}.${b64(claims)}.${signature}`;
}

const goodHeader = { alg: "RS256", kid: "k1" };

describe("parsing a JWT", () => {
  it("reads the header, claims and signing input", () => {
    const parsed = parseAccessJwt(token(goodHeader, { sub: "s" }));
    expect(parsed.header.kid).toBe("k1");
    expect(parsed.claims.sub).toBe("s");
    expect(new TextDecoder().decode(parsed.signingInput)).toBe(
      `${b64(goodHeader)}.${b64({ sub: "s" })}`,
    );
  });

  it("refuses a malformed or unexpected token", () => {
    const cases: [string, string][] = [
      ["a.b", "malformed_token"],
      [token({ alg: "HS256", kid: "k1" }, {}), "unsupported_algorithm"],
      [token({ alg: "RS256" }, {}), "missing_key_id"],
      [token(goodHeader, {}).split(".").slice(0, 2).join(".") + ".%%", "malformed_token"],
      [`${b64("not-an-object")}.${b64({})}.AQ`, "malformed_token"],
    ];
    for (const [jwt, code] of cases) {
      expect(() => parseAccessJwt(jwt)).toThrow(AccessJwtError);
      try {
        parseAccessJwt(jwt);
      } catch (error) {
        expect((error as AccessJwtError).code).toBe(code);
      }
    }
  });
});

describe("claim rules", () => {
  const rules = { issuer: "https://team.cloudflareaccess.com", audience: "aud", nowSeconds: 1000 };

  it("accepts a token for this issuer and audience", () => {
    expect(() => validateClaims({ iss: rules.issuer, aud: "aud", exp: 2000 }, rules)).not.toThrow();
    expect(() => validateClaims({ iss: rules.issuer, aud: ["aud"], exp: 2000 }, rules)).not.toThrow();
  });

  it("refuses a wrong issuer, audience, expiry or nbf", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ iss: "https://other.cloudflareaccess.com", aud: "aud", exp: 2000 }, "wrong_issuer"],
      [{ iss: rules.issuer, aud: "other", exp: 2000 }, "wrong_audience"],
      [{ iss: rules.issuer, aud: "aud" }, "malformed_token"],
      [{ iss: rules.issuer, aud: "aud", exp: 900 }, "expired_token"],
      [{ iss: rules.issuer, aud: "aud", exp: 2000, nbf: 1100 }, "not_yet_valid"],
    ];
    for (const [claims, code] of cases) {
      try {
        validateClaims(claims, rules);
        throw new Error("expected a refusal");
      } catch (error) {
        expect((error as AccessJwtError).code).toBe(code);
      }
    }
  });

  it("allows the configured clock skew", () => {
    expect(() => validateClaims(
      { iss: rules.issuer, aud: "aud", exp: 990 },
      { ...rules, clockSkewSeconds: 30 },
    )).not.toThrow();
  });

  it("accepts exactly one audience", () => {
    expect(exclusiveAudience("aud", "aud")).toBe(true);
    expect(exclusiveAudience(["aud"], "aud")).toBe(true);
    expect(exclusiveAudience(["aud", "other"], "aud")).toBe(false);
    expect(exclusiveAudience(undefined, "aud")).toBe(false);
    expect(exclusiveAudience(["other"], "aud")).toBe(false);
  });
});
