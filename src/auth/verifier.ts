/**
 * Token verification over three ports: keys, signatures and a clock.
 *
 * Everything that touches the outside world is an injected port, so a test can
 * pin key rotation, clock skew and identity derivation without a network, a
 * real RSA key or a mock of the global `fetch`.
 */

import {
  accessIssuer,
  AccessJwtError,
  DEFAULT_CLOCK_SKEW_SECONDS,
  parseAccessJwt,
  validateClaims,
} from "./claims.js";
import type { TokenVerifier, VerifiedIdentity, VerifiedToken } from "./identity.js";

export interface Jwk extends JsonWebKey {
  kid?: string;
}

/** Returns the public key for a kid, or throws `unknown_key`. */
export interface KeySource {
  key(kid: string): Promise<Jwk>;
}

export interface SignatureVerifier {
  verify(jwk: Jwk, signingInput: Uint8Array, signature: Uint8Array): Promise<boolean>;
}

export interface Clock {
  now(): number;
}

export interface VerifierOptions {
  /** <team>.cloudflareaccess.com — a scheme and trailing slash are tolerated. */
  teamDomain: string;
  /** The Access application's audience. */
  audience: string;
  keys: KeySource;
  signatures: SignatureVerifier;
  clock: Clock;
  clockSkewSeconds?: number;
}

export function createVerifier(options: VerifierOptions): TokenVerifier {
  const issuer = accessIssuer(options.teamDomain);
  const skew = options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;

  return async (jwt: string): Promise<VerifiedToken> => {
    const parsed = parseAccessJwt(jwt);
    validateClaims(parsed.claims, {
      issuer,
      audience: options.audience,
      nowSeconds: Math.floor(options.clock.now() / 1000),
      clockSkewSeconds: skew,
    });

    const jwk = await options.keys.key(parsed.header.kid ?? "");
    const valid = await options.signatures.verify(jwk, parsed.signingInput, parsed.signature);
    if (!valid) {
      throw new AccessJwtError("bad_signature", "Access JWT signature does not verify.");
    }

    const identity = identityFrom(parsed.claims, "access-jwt");
    if (!identity) {
      throw new AccessJwtError(
        "no_identity",
        "Access JWT carries no common_name, email or sub to identify the caller.",
      );
    }
    return { identity, claims: parsed.claims };
  };
}

/** The label a verified token proves. Pure and shared with the tests. */
export function identityFrom(claims: {
  common_name?: string;
  email?: string;
  sub?: string;
}, via: "access-jwt"): VerifiedIdentity | undefined {
  const clientId =
    (typeof claims.common_name === "string" && claims.common_name.trim()) ||
    (typeof claims.email === "string" && claims.email.trim()) ||
    (typeof claims.sub === "string" && claims.sub.trim()) ||
    "";
  if (!clientId) return;
  return {
    clientId,
    via,
    ...(typeof claims.email === "string" && claims.email ? { email: claims.email } : {}),
    ...(typeof claims.sub === "string" && claims.sub ? { subject: claims.sub } : {}),
  };
}
