/**
 * Cloudflare Access adapters: HTTPS JWKS fetch, RS256 via WebCrypto, and the
 * verifier wiring. This is the side-effect boundary; the rules it enforces are
 * the pure functions in `auth/claims.ts`, `auth/verifier.ts` and
 * `auth/policy.ts`.
 *
 * Access puts `Cf-Access-Jwt-Assertion` on a request that already passed the
 * proxy. Keys come from the team's JWKS endpoint:
 *
 *   GET https://<team>.cloudflareaccess.com/cdn-cgi/access/certs   -> { keys: [...] }
 */

import { accessCertsUrl, AccessJwtError, DEFAULT_CLOCK_SKEW_SECONDS } from "./auth/claims.js";
import type { TokenVerifier } from "./auth/identity.js";
import {
  createVerifier,
  type Clock,
  type Jwk,
  type KeySource,
  type SignatureVerifier,
} from "./auth/verifier.js";

export const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

interface JwksCacheEntry {
  keys: Jwk[];
  fetchedAt: number;
}

/** Shared so repeated requests (and repeated verifiers) reuse one JWKS fetch. */
const jwksCache = new Map<string, JwksCacheEntry>();

export interface AccessJwtVerifierOptions {
  /** <team>.cloudflareaccess.com — a scheme and trailing slash are tolerated. */
  teamDomain: string;
  /** The Access application's audience. */
  audience: string;
  /** Override for tests; defaults to https://<teamDomain>/cdn-cgi/access/certs. */
  certsUrl?: string;
  fetcher?: typeof fetch;
  now?: () => number;
  cacheTtlMs?: number;
  clockSkewSeconds?: number;
  /** Port overrides; the defaults are the real network and WebCrypto. */
  keys?: KeySource;
  signatures?: SignatureVerifier;
}

export function createAccessJwtVerifier(options: AccessJwtVerifierOptions): TokenVerifier {
  const certsUrl = options.certsUrl ?? accessCertsUrl(options.teamDomain);
  const clock: Clock = { now: options.now ?? (() => Date.now()) };
  return createVerifier({
    teamDomain: options.teamDomain,
    audience: options.audience,
    keys: options.keys ?? httpKeySource({
      certsUrl,
      fetcher: options.fetcher ?? ((input, init) => fetch(input, init)),
      clock,
      cacheTtlMs: options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
    }),
    signatures: options.signatures ?? webCryptoSignatures,
    clock,
    clockSkewSeconds: options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS,
  });
}

/** The real signature port: import the JWK and verify RSASSA-PKCS1-v1_5. */
export const webCryptoSignatures: SignatureVerifier = {
  async verify(jwk: Jwk, signingInput: Uint8Array, signature: Uint8Array): Promise<boolean> {
    const key = await crypto.subtle.importKey(
      "jwk",
      { ...jwk, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signingInput);
  },
};

/** The real key port: cached HTTPS JWKS with one refetch on an unknown kid. */
export function httpKeySource(input: {
  certsUrl: string;
  fetcher: typeof fetch;
  clock: Clock;
  cacheTtlMs: number;
}): KeySource {
  async function fetchKeys(force: boolean): Promise<Jwk[]> {
    const cached = jwksCache.get(input.certsUrl);
    const fresh = cached !== undefined && input.clock.now() - cached.fetchedAt < input.cacheTtlMs;
    if (cached && fresh && !force) return cached.keys;

    let response: Response;
    try {
      response = await input.fetcher(input.certsUrl, { headers: { accept: "application/json" } });
    } catch (error) {
      throw new AccessJwtError(
        "jwks_unreachable",
        `Could not fetch Access certs: ${error instanceof Error ? error.message : "network error"}`,
      );
    }
    if (!response.ok) {
      throw new AccessJwtError("jwks_unreachable", `Access certs returned HTTP ${response.status}.`);
    }
    const body = (await response.json()) as { keys?: unknown };
    const keys = Array.isArray(body.keys) ? (body.keys as Jwk[]) : [];
    if (keys.length === 0) {
      throw new AccessJwtError("jwks_empty", "Access certs contained no keys.");
    }
    jwksCache.set(input.certsUrl, { keys, fetchedAt: input.clock.now() });
    return keys;
  }

  return {
    async key(kid: string): Promise<Jwk> {
      let keys = await fetchKeys(false);
      let found = keys.find((key) => key.kid === kid);
      if (!found) {
        // Key rotation: refetch once before refusing.
        keys = await fetchKeys(true);
        found = keys.find((key) => key.kid === kid);
      }
      if (!found) throw new AccessJwtError("unknown_key", "Access JWT kid is not in the team JWKS.");
      return found;
    },
  };
}

/** Test hook: forget cached JWKS so a test can swap keys. */
export function clearAccessJwksCache(): void {
  jwksCache.clear();
}
