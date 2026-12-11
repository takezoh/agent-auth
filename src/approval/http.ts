/**
 * The approval service's HTTP surface.
 *
 * The human channel (`human/channel.ts`) and the machine API are separate
 * modules with separate ports. This file only routes between them and the MCP
 * tools; it never decides which audience a caller belongs to.
 */

import { authenticateMachine } from "../auth/index.js";
import type { ApprovalConfig } from "../config.js";
import { approvalConfig } from "../config.js";
import { humanRequest, type HumanApprovalPort } from "../human/channel.js";
import { readBody } from "../http-body.js";
import { CALLER_HEADER, HUMAN_HEADER, MAX_BODY } from "./object.js";
import { completeRequest, createRequest, readResult } from "./api.js";
import { REQUEST_ID } from "./service.js";
import { mcpHttp } from "../mcp.js";

export async function approvalHttp(request: Request, url: URL, env: AgentAuthEnv): Promise<Response> {
  const reply = await serve(request, url, env).catch(() => new Response(null, { status: 503 }));
  const response = new Response(reply.body, reply);
  response.headers.set("cache-control", "no-store");
  if (!response.headers.has("referrer-policy")) response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("x-frame-options", "DENY");
  return response;
}

async function serve(request: Request, url: URL, env: AgentAuthEnv): Promise<Response> {
  const config = approvalConfig(env);
  const namespace = env.DEVICE_APPROVALS;
  if (!config || !namespace || url.origin !== config.origin) return empty(404);

  if (url.pathname === "/mcp") return mcpHttp(request, namespace, config);

  const humanRoute = /^\/approval\/([^/]+)$/.exec(url.pathname);
  const machineRoute = /^\/device\/approvals\/([^/]+)(\/result)?$/.exec(url.pathname);
  const id = humanRoute?.[1] ?? machineRoute?.[1];
  if (!id || !REQUEST_ID.test(id)) return empty(404);

  if (humanRoute) return humanRequest(request, config, humanPort(namespace), id);
  return machineRequest(request, config, namespace, machineRoute?.[2] !== undefined, id);
}

/** The production port: one Durable Object per request. */
export function humanPort(namespace: DurableObjectNamespace): HumanApprovalPort {
  const stub = (id: string) => namespace.get(namespace.idFromName(id));
  return {
    async view(id, subject) {
      const response = await stub(id).fetch(`https://approval.internal/view/${id}`, {
        headers: { [HUMAN_HEADER]: subject },
      });
      return response.status === 200
        ? { status: 200, html: await response.text() }
        : { status: response.status };
    },
    async decide(id, subject, csrf, choice) {
      const response = await stub(id).fetch(`https://approval.internal/decide/${id}`, {
        method: "POST",
        headers: { [HUMAN_HEADER]: subject },
        body: new URLSearchParams({ csrf, decision: choice }).toString(),
        redirect: "manual",
      });
      return response.status === 303
        ? { status: 303, location: response.headers.get("location") ?? `/approval/${id}` }
        : { status: response.status };
    },
  };
}

async function machineRequest(
  request: Request,
  config: ApprovalConfig,
  namespace: DurableObjectNamespace,
  resultRoute: boolean,
  id: string,
): Promise<Response> {
  const machine = await authenticateMachine(request, config);
  if (!machine.ok) return empty(machine.status);

  if (resultRoute && request.method === "GET") {
    const outcome = await readResult(namespace, machine.rule.clientId, id);
    return outcome.body === undefined
      ? empty(outcome.status)
      : Response.json(outcome.body, { status: 200 });
  }
  if (resultRoute && request.method === "PUT") {
    if (mediaType(request) !== "text/plain") return empty(415);
    const body = await readBody(request, MAX_BODY);
    if (body === undefined) return empty(413);
    return empty(await completeRequest(namespace, machine.rule.clientId, id, body));
  }
  if (!resultRoute && request.method === "PUT") {
    if (mediaType(request) !== "application/json") return empty(415);
    const body = await readBody(request, MAX_BODY);
    if (body === undefined) return empty(413);
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      return fail(400, "invalid_json", "Body is not JSON.");
    }
    const outcome = await createRequest(namespace, machine.rule, id, value);
    return outcome.ok
      ? Response.json({ approvalUrl: `${config.origin}/approval/${id}` }, { status: outcome.status })
      : fail(outcome.status, "approval_rejected", outcome.message ?? "Request rejected.");
  }
  return empty(405);
}

const mediaType = (request: Request) => request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
const empty = (status: number) => new Response(null, { status });
const fail = (status: number, code: string, message: string) =>
  Response.json({ ok: false, error: { code, message } }, { status });
