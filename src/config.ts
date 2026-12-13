/**
 * Settings for Agent Auth. Pure: tests pass a plain object.
 *
 * The whole service is disabled (every route answers 404) until the audience
 * pair, the origin and at least one registered caller are valid. Validation is
 * strict on purpose: a typo in a caller id or an audience must fail closed, not
 * silently admit a wider caller.
 */


/** The maximum lifetime of a request, counted from the ID timestamp. */
export const MAX_TTL_SECONDS = 15 * 60;

/**
 * The machine caller of one request: the Access Service Token's client id. There
 * is no registry: the machine Access application and its policy are the
 * allowlist, so any token that reaches this service is the owner's.
 */
export interface CallerRule {
  readonly clientId: string;
  readonly name: string;
  readonly maxTtlSeconds: number;
}

export interface ApprovalConfig {
  readonly team: string;
  readonly machineAudience: string;
  readonly humanAudience: string;
  readonly origin: string;
}

/** The whole service is disabled (every route 404) until this returns a config. */
export function approvalConfig(env: AgentAuthEnv): ApprovalConfig | undefined {
  const team = env.ACCESS_TEAM_DOMAIN?.trim();
  const machineAudience = env.ACCESS_AUD_MACHINE?.trim();
  const humanAudience = env.ACCESS_AUD_HUMAN?.trim();
  if (!team || !machineAudience || !humanAudience) return;
  if (machineAudience === humanAudience) return;
  const foreign = (env.AGENT_AUTH_OTHER_AUDIENCES ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value !== "");
  if (foreign.includes(machineAudience) || foreign.includes(humanAudience)) return;
  const origin = exactHttpsOrigin(env.AGENT_AUTH_ORIGIN);
  if (!origin) return;
  return { team, machineAudience, humanAudience, origin };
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
