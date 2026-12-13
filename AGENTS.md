# Agent Auth — instructions for coding agents

## What this repository is

One Cloudflare Worker that owns the **human-approval guarantee**: an immutable
operation, a human decision page behind its own Access application, a bound
approver, a single-shot decision, and a frozen record the consuming service
executes from. Cloudflare Access decides identity; this service is not an
identity provider. The relay and any other MCP service are consumers.

## Do not weaken these invariants

- The human token must prove the human-only Access audience **exclusively**, and
  carry a verified email and a subject. A Service Token (`common_name`, no email)
  must never decide.
- The machine token must prove the machine-only audience **exclusively** and
  name a registered caller. A human token must never act as a machine caller.
- The operation is immutable after create; an altered retry is `409`.
- The approver is bound at create; another human gets `404`.
- The decision is a single-shot form POST with the exact origin and a
  per-request CSRF value. Create must never return the CSRF value.
- Only the creating caller may read the state or publish the result.
- The first result wins; an altered result is `409`.
- The MCP tool surface must not expose `decide` or `complete`.
- A consumer executes the frozen `operation`, never arguments re-sent by a
  caller or an LLM.

If a change would relax one of these, stop and report it instead of implementing
it.

## Do not build contracts nobody uses

The owner is one person and every Agent here belongs to them; they join this
network on purpose. Design for that, not for an imagined third party.

- A field, flag, frame, role, status, endpoint or configuration value needs a
  caller today. If nothing reads it, delete it instead of specifying it.
- Prefer deletion, merging and reuse over a new abstraction. Two implementations
  of the same guarantee is one too many.
- No speculative extension points (version negotiation, compatibility layers,
  multi-tenant dimensions, per-call schemas) until a second real case exists.
- One mechanism per purpose: identity is Cloudflare Access, a human decision is
  Agent Auth, device identity is the relay's Access service token. Do not add a
  weaker parallel check.
- When a contract grows a second meaning, split the purpose, not the field count.

## Architecture rules

- **Pure rules** take data and return data; no clock, no network, no storage, no
  module-level mutable state. They live in `src/auth/claims.ts`,
  `src/auth/policy.ts`, `src/auth/verifier.ts`, `src/approval/service.ts` and
  `src/approval/state.ts` (the record state machine).
- **The human channel** is `src/human/channel.ts` over `HumanApprovalPort`; it
  can only view and decide. The machine channel (create/result/complete) is
  `src/approval/http.ts`. Neither may call the other's operations.
- **Side effects live at the boundary**: `src/auth/index.ts` (credential header
  and verifier call), `src/access-jwt.ts` (HTTPS JWKS, WebCrypto),
  `src/approval/object.ts` (Durable Object storage), `src/approval/http.ts` and
  `src/mcp.ts` (HTTP and JSON-RPC).
- **Ports are interfaces**: `KeySource`, `SignatureVerifier`, `Clock`,
  `TokenVerifier`. Add a port instead of calling `fetch`, `Date.now()` or
  `crypto` from a pure module.
- **Tests use fake ports.** Do not mock `globalThis.fetch` in new tests.
- `test/approval.spec.ts` is the end-to-end wiring test (real RS256, real
  Durable Object). Keep it; do not replace it with fakes. `test/state.spec.ts`
  and `test/human-channel.spec.ts` are the fake-port tests.

## Commands

```sh
npm ci
npm run lint
npm test
npm run typecheck
npm run test:demo   # the local consumer demo under scripts/
```

Deploy with `npx cf deploy --secrets-file <secrets.json>` from this directory.
`wrangler deploy` is not used; `cf` reads `cloudflare.config.ts`.

## Deployment constraints

- Two Access applications with distinct audiences: a Service Token application
  for machine callers and an interactive application for the human page. Both
  audiences must differ from each other and from every consumer's audiences
  (`AGENT_AUTH_OTHER_AUDIENCES`).
- `AGENT_AUTH_ORIGIN` must be the exact HTTPS origin (read from the local deploy config).
- The Durable Object class is `DeviceApproval`. Moving it to another Worker
  creates a new namespace; in-flight records cannot be migrated, so let them
  expire (at most 15 minutes).
- When you change the wire interface, update `README.md` and `client/index.ts`
  together.

## Scope

This service stores approvals and results. It does not execute tools and cannot
force a consumer to check the result. Do not add tool execution here.

## Never commit deployment values

Do not write account ids, resource ids, app ids, audiences, client ids, service
tokens, passwords, hostnames, domains, email addresses, version ids or commit
ids into source, tests, docs, commit messages or fixtures. Use the operator's
local configuration (outside the repository) for deployment values and
hostnames, Worker secrets for credentials, placeholders in docs
(`<relay-host>`, `<approval-host>`, `<audience>`, `<client-id>`,
`<version-id>`), and reserved test domains and synthetic ids in tests.

If a value reaches a commit, rewrite the history before pushing. A force push
that leaves the value in another branch or in the hosting provider's unreachable
objects has not removed it.

