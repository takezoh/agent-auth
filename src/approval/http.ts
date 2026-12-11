/**
 * The HTTP surface of the approval service.
 *
 *   GET  /approval/{id}                      the human decision page (human token)
 *   POST /approval/{id}                      the human decision (human token, CSRF, exact origin)
 *   PUT  /device/approvals/{id}              create (machine token)
 *   GET  /device/approvals/{id}/result       state (machine token)
 *   PUT  /device/approvals/{id}/result       result upload (machine token)
 *   POST /mcp                                MCP tools for request_approval / get_approval_status
 *
 * Every route answers 404 when the service is not fully configured, and when the
 * request does not arrive on the configured origin. The human page and the
 * machine API are on the same origin but never share an audience.
 */

import { authenticateHuman, authenticateMachine } from "../auth/index.js";
import type { ApprovalConfig } from "../config.js";
import { approvalConfig } from "../config.js";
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

  if (humanRoute) return humanRequest(request, config, namespace, id);
  return machineRequest(request, config, namespace, machineRoute?.[2] !== undefined, id);
}

async function humanRequest(
  request: Request,
  config: ApprovalConfig,
  namespace: DurableObjectNamespace,
  id: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") return empty(405);
  const human = await authenticateHuman(request, config);
  if ("status" in human) return empty(human.status);

  let body: string | undefined;
  if (request.method === "POST") {
    if (request.headers.get("origin") !== config.origin) return empty(403);
    if (mediaType(request) !== "application/x-www-form-urlencoded") return empty(415);
    body = await readBody(request, 1024);
    if (body === undefined) return empty(413);
  }
  const action = request.method === "GET" ? "view" : "decide";
  const response = await namespace.get(namespace.idFromName(id)).fetch(`https://approval.internal/${action}/${id}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { [HUMAN_HEADER]: human.subject },
    ...(body === undefined ? {} : { body }),
    redirect: "manual",
  });
  // A decision redirects to the page; keep the browser on this origin.
  return action === "decide" && response.status === 303
    ? new Response(null, { status: 303, headers: { location: `/approval/${id}` } })
    : response;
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
