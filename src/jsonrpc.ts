/**
 * The MCP surface (JSON-RPC over Streamable HTTP) for the approval tools.
 *
 * One JSON-RPC message per POST, answered with `application/json`. There is no
 * `decide` or `complete` tool: the decision belongs to the human page, and the
 * result upload belongs to the calling service's own execution path.
 */

export const MCP_PROTOCOL_VERSION = "2025-06-18";

export const SERVER_INFO = Object.freeze({ name: "agent-auth", version: "0.1.0", title: "Agent Auth" });

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

export type JsonRpcResponse = Record<string, unknown>;

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolResult {
  isError: boolean;
  structured: Record<string, unknown>;
  text: string;
}

export interface McpHandlers {
  tools: readonly ToolDefinition[];
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

/** Handle one JSON-RPC message; null for a notification that needs no answer. */
export async function handleJsonRpc(message: JsonRpcRequest, handlers: McpHandlers): Promise<JsonRpcResponse | null> {
  if (message.jsonrpc !== undefined && message.jsonrpc !== "2.0") {
    return rpcError(message.id ?? null, -32600, 'Invalid Request: jsonrpc must be "2.0"');
  }
  const method = message.method;
  const isNotification = message.id === undefined || message.id === null;
  if (typeof method !== "string") return rpcError(message.id ?? null, -32600, "Invalid Request: method");

  switch (method) {
    case "initialize":
      if (isNotification) return null;
      return rpcResult(message.id ?? null, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return isNotification ? null : rpcResult(message.id ?? null, {});
    case "tools/list":
      if (isNotification) return null;
      return rpcResult(message.id ?? null, { tools: handlers.tools });
    case "tools/call": {
      if (isNotification) return null;
      const params = message.params ?? {};
      const name = typeof params.name === "string" ? params.name : "";
      const args =
        params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const result = await handlers.callTool(name, args);
      return rpcResult(message.id ?? null, {
        content: [{ type: "text", text: result.text }],
        structuredContent: result.structured,
        isError: result.isError,
      });
    }
    default:
      return isNotification ? null : rpcError(message.id ?? null, -32601, `Method not found: ${method}`);
  }
}

export function rpcResult(id: JsonRpcId, result: Record<string, unknown>): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

export function rpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export function parseJsonRpcBody(body: string): { ok: true; message: JsonRpcRequest } | { ok: false; response: JsonRpcResponse } {
  if (body.trim() === "") return { ok: false, response: rpcError(null, -32700, "Parse error: empty body") };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, response: rpcError(null, -32700, "Parse error") };
  }
  if (Array.isArray(parsed)) return { ok: false, response: rpcError(null, -32600, "Batch requests are not supported") };
  if (!parsed || typeof parsed !== "object") return { ok: false, response: rpcError(null, -32600, "Invalid Request") };
  return { ok: true, message: parsed as JsonRpcRequest };
}
