/**
 * The MCP tools a consuming service (or its LLM) may call.
 *
 * `request_approval` creates a request for one exact operation and returns the
 * URL a human must open. `get_approval_status` reads the state of the caller's
 * own request. Neither tool can decide: the human page is a separate channel.
 *
 * The LLM can call these two tools directly, which is why the caller registry
 * narrows the tools and approvers it may name. The execution side must use the
 * frozen `operation` returned on approval, never arguments re-sent by the LLM.
 */

import { authenticateMachine } from "./auth/index.js";
import { createRequest, readResult } from "./approval/api.js";
import { createdFromId, newRequestId } from "./approval/service.js";
import type { ApprovalConfig, CallerRule } from "./config.js";
import { readBody } from "./http-body.js";
import { handleJsonRpc, parseJsonRpcBody, type ToolDefinition, type ToolResult } from "./jsonrpc.js";

const MAX_MCP_BODY = 64 * 1024;
const DEFAULT_TTL_SECONDS = 5 * 60;

const TOOLS: readonly ToolDefinition[] = [
  {
    name: "request_approval",
    title: "Request human approval",
    description:
      "Ask a designated human to approve one exact operation. Returns the request id and the URL the human must open. " +
      "Send the same request_id and operation again to retry without creating a second request.",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "Tool identifier the request is for." },
        input: { type: "string", description: "Exact input shown to the human, up to 8192 UTF-16 code units." },
        approver: { type: "string", description: "Access subject of the designated human." },
        expires_in_seconds: { type: "integer", minimum: 1, maximum: 900, description: "Lifetime, default 300." },
        request_id: {
          type: "string",
          description: "Optional id from a previous attempt, so a retry is idempotent. Otherwise generated.",
        },
      },
      required: ["tool", "input", "approver"],
    },
  },
  {
    name: "get_approval_status",
    title: "Get approval status",
    description:
      "Return pending, approved, denied, expired or completed for a request the caller created. " +
      "Only approved includes the immutable operation, and only completed includes the stored result.",
    inputSchema: {
      type: "object",
      properties: { request_id: { type: "string", description: "The request id." } },
      required: ["request_id"],
    },
  },
];

export async function mcpHttp(
  request: Request,
  namespace: DurableObjectNamespace,
  config: ApprovalConfig,
): Promise<Response> {
  const machine = await authenticateMachine(request, config);
  if (!machine.ok) return new Response(null, { status: machine.status });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  if (mediaType(request) !== "application/json") return new Response(null, { status: 415 });
  const body = await readBody(request, MAX_MCP_BODY);
  if (body === undefined) return new Response(null, { status: 413 });

  const parsed = parseJsonRpcBody(body);
  if (!parsed.ok) return Response.json(parsed.response);

  const response = await handleJsonRpc(parsed.message, {
    tools: TOOLS,
    callTool: (name, args) => callTool(name, args, namespace, machine.rule, config),
  });
  return response === null ? new Response(null, { status: 202 }) : Response.json(response);
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  namespace: DurableObjectNamespace,
  rule: CallerRule,
  config: ApprovalConfig,
): Promise<ToolResult> {
  if (name === "request_approval") {
    const now = Date.now();
    const id = typeof args.request_id === "string" ? args.request_id : newRequestId(now);
    const created = createdFromId(id) ?? now;
    const ttl = ttlSeconds(rule, args.expires_in_seconds);
    const operation = {
      tool: args.tool,
      input: args.input,
      approver: args.approver,
      expiresAt: created + ttl * 1000,
    };
    const outcome = await createRequest(namespace, rule, id, operation, now);
    return outcome.ok
      ? okResult({
          request_id: id,
          approval_url: `${config.origin}/approval/${id}`,
          expires_at: created + ttl * 1000,
        })
      : errorResult(outcome.status, outcome.message ?? "Approval request rejected.");
  }

  if (name === "get_approval_status") {
    if (typeof args.request_id !== "string") return errorResult(400, "request_id is required.");
    const outcome = await readResult(namespace, rule.clientId, args.request_id);
    return outcome.status === 200 && outcome.body
      ? okResult(outcome.body)
      : errorResult(outcome.status, `No approval request for this caller (HTTP ${outcome.status}).`);
  }

  return errorResult(404, `Unknown tool: ${name}`);
}

function ttlSeconds(rule: CallerRule, raw: unknown): number {
  const requested =
    typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_TTL_SECONDS;
  return Math.min(requested, rule.maxTtlSeconds);
}

function okResult(structured: Record<string, unknown>): ToolResult {
  return { isError: false, structured, text: JSON.stringify(structured) };
}

function errorResult(status: number, message: string): ToolResult {
  const structured = { error: { status, message } };
  return { isError: true, structured, text: JSON.stringify(structured) };
}

const mediaType = (request: Request) => request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
