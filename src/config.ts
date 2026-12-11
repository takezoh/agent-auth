/**
 * Settings for Agent Auth. Pure: tests pass a plain object.
 *
 * The whole service is disabled (every route answers 404) until the audience
 * pair, the origin and at least one registered caller are valid. Validation is
 * strict on purpose: a typo in a caller id or an audience must fail closed, not
 * silently admit a wider caller.
 */

import { CALLER_NAME, CLIENT_ID, SUBJECT, TOOL } from "./util.js";

/** The maximum lifetime of a request, counted from the ID timestamp. */
export const MAX_TTL_SECONDS = 15 * 60;

/** One machine principal allowed to create and read approval requests. */
export interface CallerRule {
  readonly clientId: string;
  readonly name: string;
  /** When set, only these tool names may be requested. */
  readonly tools?: readonly string[];
  /** When set, only these Access subjects may be the designated approver. */
  readonly approvers?: readonly string[];
  /** A per-caller cap below MAX_TTL_SECONDS. */
  readonly maxTtlSeconds: number;
}

export interface ApprovalConfig {
  readonly team: string;
  readonly machineAudience: string;
  readonly humanAudience: string;
  readonly origin: string;
  readonly callers: ReadonlyMap<string, CallerRule>;
}

export function parseCallers(raw: string | undefined): Map<string, CallerRule> | undefined {
  if (raw === undefined || raw.trim() === "") return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 64) return;

  const callers = new Map<string, CallerRule>();
  for (const item of parsed) {
    if (item === null || typeof item !== "object") return;
    const value = item as Record<string, unknown>;
    if (typeof value.clientId !== "string" || !CLIENT_ID.test(value.clientId)) return;
    if (callers.has(value.clientId)) return;
    if (typeof value.name !== "string" || !CALLER_NAME.test(value.name)) return;

    const tools = stringList(value.tools, TOOL);
    if (tools === false) return;
    const approvers = stringList(value.approvers, SUBJECT);
    if (approvers === false) return;

    let maxTtlSeconds = MAX_TTL_SECONDS;
    if (value.maxTtlSeconds !== undefined) {
      const ttl = value.maxTtlSeconds;
      if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL_SECONDS) return;
      maxTtlSeconds = ttl;
    }

    callers.set(value.clientId, {
      clientId: value.clientId,
      name: value.name,
      ...(tools === undefined ? {} : { tools }),
      ...(approvers === undefined ? {} : { approvers }),
      maxTtlSeconds,
    });
  }
  return callers;
}

/** `undefined` for an absent list, `false` for an invalid one, otherwise the list. */
function stringList(raw: unknown, pattern: RegExp): string[] | undefined | false {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 64) return false;
  if (raw.some((value) => typeof value !== "string" || !pattern.test(value))) return false;
  return raw as string[];
}

export function approvalConfig(env: AgentAuthEnv): ApprovalConfig | undefined {
  const team = env.ACCESS_TEAM_DOMAIN?.trim();
  const machineAudience = env.ACCESS_AUD_MACHINE?.trim();
  const humanAudience = env.ACCESS_AUD_HUMAN?.trim();
  const callers = parseCallers(env.AGENT_APPROVAL_CALLERS);
  if (!team || !machineAudience || !humanAudience || !callers) return;
  if (machineAudience === humanAudience) return;

  // A consumer audience must never be accepted here. Otherwise a token minted
  // for a consumer's own route could be replayed against this service.
  const foreign = (env.AGENT_AUTH_OTHER_AUDIENCES ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value !== "");
  if (foreign.includes(machineAudience) || foreign.includes(humanAudience)) return;

  const origin = exactHttpsOrigin(env.AGENT_AUTH_ORIGIN);
  if (!origin) return;

  return { team, machineAudience, humanAudience, origin, callers };
}

/** The normalised origin, or undefined unless the value is already an exact HTTPS origin. */
export function exactHttpsOrigin(raw: string | undefined): string | undefined {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && url.origin === raw) return url.origin;
  } catch {
    // Invalid configuration disables the service.
  }
}
