/**
 * JWT shape and claim rules. Pure: no network, no clock, no storage.
 *
 * Everything here is a function of its arguments, so the policy tests can feed
 * claim objects directly and the verifier tests can keep the same rules without
 * a real Access tenant.
 */

export interface AccessClaims {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  iat?: number;
  nbf?: number;
  sub?: string;
  email?: string;
  common_name?: string;
  type?: string;
}

export interface ParsedJwt {
  header: { alg?: string; kid?: string; typ?: string };
  claims: AccessClaims;
  signingInput: Uint8Array;
  signature: Uint8Array;
}

export const DEFAULT_CLOCK_SKEW_SECONDS = 30;

export class AccessJwtError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AccessJwtError";
    this.code = code;
  }
}

export function accessCertsUrl(teamDomain: string): string {
  const trimmed = teamDomain.trim().replace(/\/+$/, "");
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return `${withScheme}/cdn-cgi/access/certs`;
}

export function accessIssuer(teamDomain: string): string {
  const trimmed = teamDomain.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function decodeBase64Url(value: string): Uint8Array {
  try {
    const normalised = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalised + "=".repeat((4 - (normalised.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    throw new AccessJwtError("malformed_token", "Access JWT segment is not base64url.");
  }
}

function decodeJsonSegment<T>(segment: string, label: string): T {
  try {
    const text = new TextDecoder().decode(decodeBase64Url(segment));
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as T;
  } catch {
    throw new AccessJwtError("malformed_token", `Access JWT ${label} is not base64url JSON.`);
  }
}

export function parseAccessJwt(jwt: string): ParsedJwt {
  const parts = jwt.split(".");
  if (parts.length !== 3) {
    throw new AccessJwtError("malformed_token", "Access JWT must have three segments.");
  }
  const [rawHeader, rawPayload, rawSignature] = parts as [string, string, string];
  const header = decodeJsonSegment<{ alg?: string; kid?: string; typ?: string }>(rawHeader, "header");
  if (header.alg !== "RS256") {
    throw new AccessJwtError("unsupported_algorithm", `Access JWT alg must be RS256, got ${String(header.alg)}.`);
  }
  if (typeof header.kid !== "string" || header.kid === "") {
    throw new AccessJwtError("missing_key_id", "Access JWT header carries no kid.");
  }
  return {
    header,
    claims: decodeJsonSegment<AccessClaims>(rawPayload, "payload"),
    signingInput: new TextEncoder().encode(`${rawHeader}.${rawPayload}`),
    signature: decodeBase64Url(rawSignature),
  };
}

export interface ClaimRules {
  issuer: string;
  audience: string;
  nowSeconds: number;
  clockSkewSeconds?: number;
}

export function validateClaims(claims: AccessClaims, rules: ClaimRules): void {
  const skew = rules.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;

  if (claims.iss !== rules.issuer) {
    throw new AccessJwtError("wrong_issuer", `Access JWT iss is not ${rules.issuer}.`);
  }
  const audiences = Array.isArray(claims.aud)
    ? claims.aud
    : typeof claims.aud === "string"
      ? [claims.aud]
      : [];
  if (!audiences.includes(rules.audience)) {
    throw new AccessJwtError("wrong_audience", "Access JWT aud does not include the application AUD for this path.");
  }
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
    throw new AccessJwtError("malformed_token", "Access JWT carries no exp.");
  }
  if (rules.nowSeconds > claims.exp + skew) {
    throw new AccessJwtError("expired_token", "Access JWT has expired.");
  }
  if (typeof claims.nbf === "number" && rules.nowSeconds + skew < claims.nbf) {
    throw new AccessJwtError("not_yet_valid", "Access JWT is not valid yet.");
  }
}

/** A token is valid only for exactly one application; a shared aud is rejected. */
export function exclusiveAudience(claim: unknown, audience: string): boolean {
  return claim === audience || (Array.isArray(claim) && claim.length === 1 && claim[0] === audience);
}
