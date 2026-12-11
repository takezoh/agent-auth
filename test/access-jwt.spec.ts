import { describe, expect, it } from "vitest";
import { clearAccessJwksCache, createAccessJwtVerifier, httpKeySource } from "../src/access-jwt.js";
import type { Jwk } from "../src/auth/verifier.js";

const b64 = (value: unknown): string =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const key = (kid: string): Jwk => ({ kty: "RSA", kid, n: "n", e: "AQAB" });

function fakeFetcher(responses: { keys: Jwk[] }[]) {
  const calls: number[] = [];
  let index = 0;
  const fetcher = (async () => {
    calls.push(index);
    const body = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return Response.json(body);
  }) as typeof fetch;
  return { fetcher, calls };
}

describe("the HTTPS key source", () => {
  it("caches within the TTL and refetches once for an unknown kid", async () => {
    clearAccessJwksCache();
    let now = 0;
    const { fetcher, calls } = fakeFetcher([{ keys: [key("k1")] }, { keys: [key("k1"), key("k2")] }]);
    const source = httpKeySource({ certsUrl: "https://team.test/certs", fetcher, clock: { now: () => now }, cacheTtlMs: 1000 });

    expect((await source.key("k1")).kid).toBe("k1");
    expect(calls).toHaveLength(1);
    expect((await source.key("k1")).kid).toBe("k1");
    expect(calls).toHaveLength(1);

    expect((await source.key("k2")).kid).toBe("k2");
    expect(calls).toHaveLength(2);

    now = 1001;
    await source.key("k1");
    expect(calls).toHaveLength(3);
  });

  it("refuses an empty key set", async () => {
    clearAccessJwksCache();
    const { fetcher } = fakeFetcher([{ keys: [] }]);
    const source = httpKeySource({ certsUrl: "https://empty.test/certs", fetcher, clock: { now: () => 0 }, cacheTtlMs: 1000 });
    await expect(source.key("k1")).rejects.toMatchObject({ code: "jwks_empty" });
  });
});

describe("the verifier composition", () => {
  it("accepts an injected key source and signature port", async () => {
    const verifier = createAccessJwtVerifier({
      teamDomain: "team.cloudflareaccess.com",
      audience: "aud",
      keys: { key: async () => key("k1") },
      signatures: { verify: async () => true },
      now: () => 1_000_000,
      clockSkewSeconds: 0,
    });
    const jwt = `${b64({ alg: "RS256", kid: "k1" })}.${b64({
      iss: "https://team.cloudflareaccess.com", aud: "aud", exp: 2000, sub: "subject",
    })}.AQ`;
    await expect(verifier(jwt)).resolves.toMatchObject({ identity: { subject: "subject" } });
  });
});
