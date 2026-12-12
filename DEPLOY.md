# Deploy

Agent Auth is deployed with the `cf` tool. The hostname, origin, audiences,
service-token client ids, app ids and version ids stay in the operator's local
configuration and are not stored in this repository.

## Operator configuration

`cloudflare.config.ts` reads
`${LOCALAPPDATA}/AgentRelay/deploy\agent-auth.json`:

```json
{ "domain": "<approval-host>", "origin": "https://<approval-host>" }
```

The values must match the Access application paths exactly.

## Secrets

Create a JSON file outside the repository:

```json
{
  "ACCESS_TEAM_DOMAIN": "<team>.cloudflareaccess.com",
  "ACCESS_AUD_MACHINE": "<device-app-audience>",
  "ACCESS_AUD_HUMAN": "<human-app-audience>",
  "AGENT_APPROVAL_CALLERS": "[{\"clientId\":\"<service-token-client-id>\",\"name\":\"<service-name>\"}]",
  "AGENT_AUTH_OTHER_AUDIENCES": "<consumer-audience>,<consumer-audience>"
}
```

`AGENT_APPROVAL_CALLERS` is the allowlist of machine callers. `tools` and
`approvers` are optional per-caller allowlists. `AGENT_AUTH_OTHER_AUDIENCES`
lists every consumer audience; the service refuses to start if one equals the
machine or human audience.

## Access

Two applications are required on `<approval-host>`:

| Paths | Policy | Audience |
|---|---|---|
| `/device/*` and `/mcp` | `non_identity`, any valid service token | `ACCESS_AUD_MACHINE` |
| `/approval/*` | owner login | `ACCESS_AUD_HUMAN` |

The machine audience may be the existing device Access application when the
caller registry names the service token. The human audience must be the
interactive application that admits the approvers.

## Deploy

```sh
npm ci
npm test
npm run typecheck
npx cf deploy --secrets-file <secrets.json>
```

The first deploy creates the `DeviceApproval` Durable Object namespace. Delete
the secrets file after the deploy.

## Verify

Use `<approval-host>` from the local configuration:

| Check | Expected |
|---|---|
| `GET /healthz` | 200, public |
| `GET /approval/<id>` without a session | login redirect |
| `GET /device/approvals/<id>/result` without a token | 403 |
| `POST /mcp` without a token | 403 |
| Create with a registered service token | 201 and an approval URL |
| Poll the same request with the same token | 200 `pending` |

The human decision needs an interactive Access session; the request's approver
must be that human token's `sub`, not its email.

## Rotation and rollback

- Rotate the machine Service Token in the Access application and update the
  caller's local secret; no code change is needed.
- Changing the host or an audience requires updating the Access applications,
  the local deploy config and the secrets together, then redeploying.
- Record the current deployment and version id locally. Restore the previous
  version through the dashboard or `cf`. Existing request records stay in the
  `DeviceApproval` namespace; the maximum retention is 24 hours.
