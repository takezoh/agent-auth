# Agent Auth (human approval service)

This repository is the standalone Agent Auth service. It is deployed on its own
origin, with its own two Cloudflare Access applications, and other services
(the relay, MCP servers, bots) are its consumers. It has no dependency on the
relay.

One Cloudflare Worker that holds the **human-approval guarantee**. It is not an
identity provider: Cloudflare Access decides who a caller is, and this service
owns the approval record, the human decision page and the rules that make a
decision meaningful. A consuming service keeps its own Access checks for its own
routes and calls this service only for the human decision.

The service exists because the guarantee is the expensive part, not the Access
verification. A consumer that re-implements it can get one of these wrong: an
audience shared with a machine token, a decision that can be replayed, an
operation that changes after approval, a result another caller can overwrite, or
an approval link an LLM can open. All of those live in one Durable Object class
here, and are covered by the tests in `test/`.

## Routes

All routes answer 404 unless the audience pair, the origin and the caller
registry are valid, and unless the request arrives on the configured origin.

| Route | Caller | Authentication |
|---|---|---|
| `GET /healthz` | anyone | none |
| `POST /mcp` | a registered service | machine token (see below) |
| `PUT /device/approvals/{id}` | a registered service | machine token |
| `GET /device/approvals/{id}/result` | the same service | machine token |
| `PUT /device/approvals/{id}/result` | the same service | machine token |
| `GET /approval/{id}` | the designated human | human token |
| `POST /approval/{id}` | the designated human | human token + CSRF + exact origin |

The ID is `{13-digit Unix ms}-{32 lowercase hex}`; it carries its creation time,
so a request lives at most 15 minutes and is retained at most 24 hours after
that timestamp. Create, result and complete are idempotent: the caller chooses
the id, saves it before sending, and an identical retry is accepted while an
altered one is refused.

## What the service guarantees

- **The operation is frozen.** `tool`, `input`, `approver` and `expiresAt` are
  stored on create; an altered retry is `409`. `input` is shown to the human as
  an exact quoted string with invisible formatting escaped.
- **The approver is bound.** The designated Access subject is stored at create
  and compared to the authenticated human at decision time; another human gets
  `404`.
- **The human is a human.** The human token must carry the human-only audience
  exclusively, a verified email and a subject; a Service Token carries
  `common_name` and no email and is refused.
- **One decision.** The first valid form POST wins; later ones are `409`, and a
  denial stays terminal.
- **The browser channel is separate.** The decision is a form POST with the
  exact origin and a per-request CSRF value that only the page contains; create
  returns the URL and never the CSRF value.
- **The caller is bound.** Only the service that created a request can read its
  state or publish its result (`404` for any other caller).
- **The result is immutable.** The first upload wins; an identical retry is
  `200`, an altered one is `409`.
- **Everything is deleted.** A storage alarm removes the record at the retention
  deadline.

## What it does not guarantee

- **That the consumer checks the result before executing.** The consumer owns
  execution. This service provides a verifiable record, not enforcement.
- **That the executed operation matches the approved one.** The consumer must run
  the frozen `operation` from `approved`, never arguments re-sent by the caller.
  The client SDK below makes that the only path.
- **That an LLM on the same host cannot create requests or read its own
  results.** That is the intended role of the requesting side. What it cannot do
  is decide: the human page needs an interactive Access session.

## The MCP surface and what an LLM may reach

`POST /mcp` exposes exactly two tools:

- `request_approval` — `tool`, `input`, `approver`, optional `expires_in_seconds`,
  optional `request_id`. Returns `request_id`, `approval_url`, `expires_at`.
- `get_approval_status` — `request_id`. Returns `pending`, `approved` (with the
  frozen operation), `denied`, `expired` or `completed`.

There is no `decide` and no `complete` tool. The decision belongs to the human
page; the result upload belongs to the consumer's execution path. An LLM that
learns an `approval_url` still cannot open it without the human Access session.

## Using it from a service (minimal code)

`client/index.ts` is dependency-free and is the whole consumer side. The
important call is `executeApproved`: the tool and input come from the frozen
record, so the caller (or an LLM) can only choose an id.

```ts
import { ApprovalClient } from "./client/index.js";

const approvals = new ApprovalClient({
  origin: "https://<approval-host>",
  clientId: process.env.CF_ACCESS_CLIENT_ID!,
  clientSecret: process.env.CF_ACCESS_CLIENT_SECRET!,
});

// 1. Ask. Send the same requestId again to retry without a second request.
const { id, approvalUrl } = await approvals.create({
  tool: "repo.merge",
  input: JSON.stringify({ pr: 42 }),
  approver: "the-human-subject",
  expiresInSeconds: 300,
});
// 2. Give approvalUrl to the human.
// 3. Execute only from the frozen record.
const registry = {
  "repo.merge": async (input: string) => merge(JSON.parse(input)),
};
const outcome = await approvals.executeApproved(id, registry, (output) => JSON.stringify(output));
if (!outcome.executed) return { status: outcome.status };
```

`executeApproved` returns without executing while the status is not `approved`,
and refuses an expired operation (`expiresAt`). The registry is the consumer's
allowlist: an operation naming an unregistered tool throws rather than running
anything.

## Architecture: pure rules, ports at the boundary

- `src/approval/state.ts` — the approval record's pure state machine (create, view, decide, complete, status, result).
- `src/human/channel.ts` — the human channel over a `HumanApprovalPort`; it can only view and decide.
- `src/auth/claims.ts` — pure JWT parsing and claim rules (iss, aud, exp, nbf, skew, exclusive audience).
- `src/auth/policy.ts` — pure identity decisions: `machineIdentity`, `humanIdentity`.
- `src/auth/verifier.ts` — verification composed over three ports: `KeySource`, `SignatureVerifier`, `Clock`.
- `src/auth/index.ts` — the boundary: reads the credential header, calls a `TokenVerifier`, applies the portrait policy.
- `src/access-jwt.ts` — the adapters: cached HTTPS JWKS with one refetch on an unknown kid, RS256 through WebCrypto.

The tests reflect that split. `claims`, `policy`, `verifier`, `access-jwt`, `authenticate`, `state` and `human-channel` run against fake ports (fake key source, fake signature verifier, fake clock, fake JWKS fetcher, fake `TokenVerifier`, fake `HumanApprovalPort`) and need no network, no real key and no mock of the global `fetch`. `approval.spec.ts` stays end-to-end — real RS256 keys, the real Durable Object, the real Worker — so the adapters are proven against the real crypto and storage.

## Configuration

Secrets (never in `wrangler.toml`):

| Name | Meaning |
|---|---|
| `ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com` |
| `ACCESS_AUD_MACHINE` | AUD of the Access application in front of machine callers (Service Token) |
| `ACCESS_AUD_HUMAN` | AUD of the Access application in front of the human decision page (interactive login) |
| `AGENT_APPROVAL_CALLERS` | JSON array of registered callers |
| `AGENT_AUTH_OTHER_AUDIENCES` | Comma-separated audiences of every consumer |

`[vars]`:

| Name | Meaning |
|---|---|
| `AGENT_AUTH_ORIGIN` | Exact HTTPS origin of this service |

A caller entry:

```json
{
  "clientId": "<32 hex>.access",
  "name": "ToolSmith",
  "tools": ["demo.record_text"],
  "approvers": ["<Access subject>"],
  "maxTtlSeconds": 900
}
```

`clientId` must be an Access service-token client id, and `name` is shown on the
decision page so the human can tell which service is asking. `tools` and
`approvers` are optional allowlists; when present they narrow what the caller may
request. `maxTtlSeconds` is capped at 900.

The service refuses to start (`404` on every route) if the machine and human
audiences are equal, if either appears in `AGENT_AUTH_OTHER_AUDIENCES`, or if the
origin is not an exact HTTPS origin. That prevents a token minted for a
consumer's route from being replayed here.

## Deployment

See [`DEPLOY.md`](DEPLOY.md) for the full procedure.

`cloudflare.config.ts` is the deployment configuration; `wrangler.toml` is the
local test configuration. The hostname and origin are read from
`${LOCALAPPDATA}/AgentRelay/deploygent-auth.json` and are not stored in this
repository.

```sh
npm ci
npm test && npm run typecheck
npx cf deploy --secrets-file <secrets.json>
```

Access reuses two existing applications instead of creating new ones:

| App | Domain paths | Policy | Value |
|---|---|---|---|
| device application | `<approval-host>/device/*`, `<approval-host>/mcp` | `non_identity`, `any_valid_service_token` | `ACCESS_AUD_MACHINE` |
| human application | `<approval-host>/approval/*` | `allow`, owner email | `ACCESS_AUD_HUMAN` |

`AGENT_AUTH_OTHER_AUDIENCES` lists the relay's MCP, Muse, Duet and Dots
audiences. The machine audience is the device Access app; the caller registry
still restricts it to the registered service-token client ids.

The secrets file is JSON:

```json
{
  "ACCESS_TEAM_DOMAIN": "<team>.cloudflareaccess.com",
  "ACCESS_AUD_MACHINE": "<device app AUD>",
  "ACCESS_AUD_HUMAN": "<human app AUD>",
  "AGENT_APPROVAL_CALLERS": "[{\"clientId\":\"<32 hex>.access\",\"name\":\"ToolSmith\"}]",
  "AGENT_AUTH_OTHER_AUDIENCES": "<mcp>,<muse>,<duet>,<dots>"
}
```

The Durable Object class is `DeviceApproval`; the first deploy creates it.
Changing the origin or an audience means updating both Access applications and
the secrets together.

Migrating from a host that ran the approval surface in the same Worker creates a
new Durable Object namespace: those records cannot be migrated, so in-flight
approvals expire at the switch. The lifetime is at most 15 minutes, so schedule
the switch and let the old records lapse.

The local demonstration client is `scripts/device-approval.mjs` in this
repository. It uses `AGENT_AUTH_ORIGIN`, `CF_ACCESS_CLIENT_ID`,
`CF_ACCESS_CLIENT_SECRET` and `AGENT_APPROVAL_STATE`; run its companion with
`npm run test:demo`.
