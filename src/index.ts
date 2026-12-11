/**
 * Agent Auth Worker entry.
 *
 *   GET  /healthz                     health, no authentication
 *   POST /mcp                         machine token -> request_approval / get_approval_status
 *   PUT  /device/approvals/{id}       machine token -> create
 *   GET  /device/approvals/{id}/result
 *   PUT  /device/approvals/{id}/result
 *   GET  /approval/{id}               human token -> decision page
 *   POST /approval/{id}               human token + CSRF + exact origin -> decide
 *
 * Authentication is Cloudflare Access. The machine application and the human
 * application have separate audiences; neither token works on the other path.
 * The service holds the whole human-approval guarantee so a consumer does not
 * have to re-implement it. See README.md.
 */

import { approvalHttp } from "./approval/http.js";

export { DeviceApproval } from "./approval/object.js";

const VERSION = "0.1.0";

export default {
  async fetch(request: Request, env: AgentAuthEnv, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") {
      return request.method === "GET"
        ? json({ ok: true, service: "agent-auth", version: VERSION, now: new Date().toISOString() }, 200)
        : json({ ok: false, error: { code: "method_not_allowed", message: "Use GET /healthz." } }, 405);
    }
    if (
      url.pathname === "/mcp" ||
      url.pathname.startsWith("/approval/") ||
      url.pathname.startsWith("/device/approvals/")
    ) {
      return approvalHttp(request, url, env);
    }
    return json({ ok: false, error: { code: "not_found", message: `No route for ${url.pathname}.` } }, 404);
  },
};

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
