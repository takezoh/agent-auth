/**
 * The human channel: the only path that can decide.
 *
 * It verifies a human token, checks the browser form (exact origin, form
 * content type) and delegates the record to a port. The port is the Durable
 * Object in production and a fake in the tests. Nothing here can create a
 * request or publish a result.
 */

import { authenticateHuman, verifierFor, type TokenVerifier } from "../auth/index.js";
import type { ApprovalConfig } from "../config.js";
import { readBody } from "../http-body.js";

export interface HumanApprovalPort {
  view(id: string, subject: string): Promise<{ status: number; html?: string }>;
  decide(id: string, subject: string, csrf: string, choice: string): Promise<{ status: number; location?: string }>;
}

export async function humanRequest(
  request: Request,
  config: ApprovalConfig,
  port: HumanApprovalPort,
  id: string,
  verify: TokenVerifier = verifierFor(config.team, config.humanAudience),
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") return empty(405);

  const human = await authenticateHuman(request, config, verify);
  if ("status" in human) return empty(human.status);

  if (request.method === "GET") {
    const outcome = await port.view(id, human.subject);
    return outcome.html === undefined
      ? empty(outcome.status)
      : new Response(outcome.html, {
          status: outcome.status,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
  }

  if (request.headers.get("origin") !== config.origin) return empty(403);
  if (mediaType(request) !== "application/x-www-form-urlencoded") return empty(415);
  const body = await readBody(request, 1024);
  if (body === undefined) return empty(413);

  const form = new URLSearchParams(body);
  const outcome = await port.decide(
    id,
    human.subject,
    form.get("csrf") ?? "",
    form.get("decision") ?? "",
  );
  return outcome.location === undefined
    ? empty(outcome.status)
    : new Response(null, { status: 303, headers: { location: outcome.location } });
}

const mediaType = (request: Request) => request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
const empty = (status: number) => new Response(null, { status });
