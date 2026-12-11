/**
 * Identity policy. Pure: the same token result always yields the same decision.
 *
 * The verifier proves that a token is signed by the team and carries the
 * audience; this module decides what that token is allowed to be. Keeping the
 * two apart is what lets the policy tests run with a fake verifier instead of a
 * real Access tenant.
 */

import type { CallerRule } from "../config.js";
import { SUBJECT } from "../util.js";
import { exclusiveAudience, type AccessClaims } from "./claims.js";
import type { VerifiedIdentity } from "./identity.js";

export type MachineDecision =
  | { ok: true; rule: CallerRule }
  | { ok: false; status: 401 | 403 };

export interface MachinePolicyInput {
  claims: AccessClaims;
  identity: VerifiedIdentity;
  /** The machine-only Access application's audience. */
  audience: string;
  callers: ReadonlyMap<string, CallerRule>;
}

export function machineIdentity(input: MachinePolicyInput): MachineDecision {
  const { claims, identity, audience, callers } = input;
  if (!exclusiveAudience(claims.aud, audience)) return machineDeny(403);
  // A user token (email) must never act as a machine caller.
  if (claims.email !== undefined) return machineDeny(403);
  const callerId = typeof claims.common_name === "string" ? claims.common_name : "";
  if (callerId === "" || callerId !== identity.clientId) return machineDeny(403);
  const rule = callers.get(callerId);
  if (!rule) return machineDeny(403);
  return { ok: true, rule };
}

export type HumanDecision = { subject: string } | { status: 401 | 403 };

export interface HumanPolicyInput {
  claims: AccessClaims;
  identity: VerifiedIdentity;
  /** The human-only Access application's audience. */
  audience: string;
}

export function humanIdentity(input: HumanPolicyInput): HumanDecision {
  const { claims, identity, audience } = input;
  if (!exclusiveAudience(claims.aud, audience)) return humanDeny();
  // A Service Token has common_name and no email; it can never decide.
  if (claims.common_name !== undefined) return humanDeny();
  if (!identity.email?.trim() || !identity.subject || !SUBJECT.test(identity.subject)) return humanDeny();
  return { subject: identity.subject };
}

function machineDeny(status: 401 | 403): { ok: false; status: 401 | 403 } {
  return { ok: false, status };
}

function humanDeny(): { status: 403 } {
  return { status: 403 };
}
