/**
 * The authentication boundary.
 *
 * The only side effects here are reading the request header and, by default,
 * calling the Access verifier (which fetches JWKS). The decision itself is the
 * pure `machineIdentity` / `humanIdentity` in `policy.ts`, so tests can pass a
 * fake `TokenVerifier` and exercise the whole path with no network.
 */

import { createAccessJwtVerifier } from "../access-jwt.js";
import type { ApprovalConfig } from "../config.js";
import { JWT_HEADER } from "../util.js";
import type { TokenVerifier, VerifiedToken } from "./identity.js";
import {
  humanIdentity,
  machineIdentity,
  type HumanDecision,
  type MachineDecision,
} from "./policy.js";

export type { HumanDecision, MachineDecision } from "./policy.js";
export type { TokenVerifier, VerifiedIdentity, VerifiedToken } from "./identity.js";
export type { AccessClaims } from "./claims.js";

const verifiers = new Map<string, TokenVerifier>();

/**
 * One verifier per (team, audience). The JWKS cache lives in the HTTP adapter,
 * so two audiences on one team still share one key fetch.
 */
export function verifierFor(team: string, audience: string): TokenVerifier {
  const key = JSON.stringify([team, audience]);
  let verifier = verifiers.get(key);
  if (!verifier) {
    verifier = createAccessJwtVerifier({ teamDomain: team, audience });
    verifiers.set(key, verifier);
  }
  return verifier;
}

/** Test hook: forget memoised verifiers so a test can inject a different team. */
export function clearVerifierCache(): void {
  verifiers.clear();
}

export async function authenticateMachine(
  request: Request,
  config: ApprovalConfig,
  verify: TokenVerifier = verifierFor(config.team, config.machineAudience),
): Promise<MachineDecision> {
  const token = await verifyRequest(request, verify);
  if ("status" in token) return { ok: false, status: token.status };
  return machineIdentity({
    claims: token.claims,
    identity: token.identity,
    audience: config.machineAudience,
    callers: config.callers,
  });
}

export async function authenticateHuman(
  request: Request,
  config: ApprovalConfig,
  verify: TokenVerifier = verifierFor(config.team, config.humanAudience),
): Promise<HumanDecision> {
  const token = await verifyRequest(request, verify);
  if ("status" in token) return token;
  return humanIdentity({
    claims: token.claims,
    identity: token.identity,
    audience: config.humanAudience,
  });
}

async function verifyRequest(
  request: Request,
  verify: TokenVerifier,
): Promise<VerifiedToken | { status: 401 | 403 }> {
  const jwt = request.headers.get(JWT_HEADER)?.trim();
  if (!jwt) return { status: 401 };
  try {
    return await verify(jwt);
  } catch {
    // Authentication failures are deliberately indistinguishable.
    return { status: 403 };
  }
}
