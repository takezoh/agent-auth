// Ambient types for the Agent Auth Worker and `cloudflare:test`'s `env`.
//
// Every setting is optional so the Worker starts and refuses every request
// while the deployment is incomplete.

interface AgentAuthEnv {
  readonly DEVICE_APPROVALS?: DurableObjectNamespace;
  /** <team>.cloudflareaccess.com (no scheme). */
  readonly ACCESS_TEAM_DOMAIN?: string;
  /** AUD of the Access application in front of the machine API (Service Token). */
  readonly ACCESS_AUD_MACHINE?: string;
  /** AUD of the Access application in front of the human decision page. */
  readonly ACCESS_AUD_HUMAN?: string;
  /** Exact HTTPS origin of this service, e.g. https://<approval-host>. */
  readonly AGENT_AUTH_ORIGIN?: string;
  /** JSON array of registered machine callers (see README). */
  readonly AGENT_APPROVAL_CALLERS?: string;
  /** Comma-separated consumer audiences that must never equal ours. */
  readonly AGENT_AUTH_OTHER_AUDIENCES?: string;
}

interface Env extends AgentAuthEnv {}

declare namespace Cloudflare {
  interface Env extends AgentAuthEnv {}
}
