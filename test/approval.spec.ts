import { createExecutionContext, env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearAccessJwksCache } from "../src/access-jwt.js";
import { MACHINE_CLIENT_ID, OTHER_CLIENT_ID } from "./ids.js";

const origin = "https://approval.test";
const team = "https://team.cloudflareaccess.com";
const machineAud = "test-aud-machine";
const humanAud = "test-aud-human";
const approver = "recipient-subject";

const algorithm = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
};
const originalFetch = globalThis.fetch;
let signingKey: CryptoKey;

function base64url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (n) => String.fromCharCode(n)).join(""))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signClaims(claims: Record<string, unknown>): Promise<string> {
  const encode = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const signingInput = `${encode({ alg: "RS256", kid: "test-key" })}.${encode(claims)}`;
  const signature = await crypto.subtle.sign(algorithm, signingKey, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64url(new Uint8Array(signature))}`;
}

function machineJwt(service = MACHINE_CLIENT_ID, aud: string | string[] = machineAud): Promise<string> {
  return signClaims({
    iss: team, aud, sub: "service-" + service, common_name: service,
    exp: Math.floor(Date.now() / 1000) + 300,
  });
}

function humanJwt(subject = approver, aud: string | string[] = humanAud, extra: Record<string, unknown> = {}): Promise<string> {
  return signClaims({
    iss: team, aud, sub: subject, email: "owner@example.test",
    exp: Math.floor(Date.now() / 1000) + 300, ...extra,
  });
}

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
  if (!("privateKey" in pair)) throw new Error("Expected a key pair");
  signingKey = pair.privateKey;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  clearAccessJwksCache();
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === team + "/cdn-cgi/access/certs") return Response.json({ keys: [{ ...jwk, kid: "test-key" }] });
    return originalFetch(input, init);
  };
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  clearAccessJwksCache();
});

async function request(path: string, init: RequestInit = {}, overrides: Partial<AgentAuthEnv> = {}): Promise<Response> {
  const worker = (await import("../src/index.js")).default;
  return worker.fetch(new Request(origin + path, init), { ...env, ...overrides } as AgentAuthEnv, createExecutionContext());
}

const auth = (jwt: string) => ({ "cf-access-jwt-assertion": jwt });

function newId(created = Date.now()): string {
  return `${created}-${crypto.randomUUID().replaceAll("-", "")}`;
}

async function fixture(created = Date.now(), lifetime = 30_000) {
  const id = newId(created);
  const operation = {
    tool: "demo.record_text",
    input: "<test>\n& exact",
    approver,
    expiresAt: created + lifetime,
  };
  return {
    id,
    operation,
    allocate: (jwt?: string, body: unknown = operation) => request("/device/approvals/" + id, {
      method: "PUT",
      headers: { ...(jwt ? auth(jwt) : {}), "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    page: (jwt?: string) => request("/approval/" + id, { headers: jwt ? auth(jwt) : {} }),
    result: (jwt?: string) => request("/device/approvals/" + id + "/result", { headers: jwt ? auth(jwt) : {} }),
    complete: (body: string, jwt?: string) => request("/device/approvals/" + id + "/result", {
      method: "PUT",
      headers: { ...(jwt ? auth(jwt) : {}), "content-type": "text/plain" },
      body,
    }),
    decide: (csrf: string, decision: string, jwt?: string, from: string | null = origin) => request("/approval/" + id, {
      method: "POST",
      headers: {
        ...(jwt ? auth(jwt) : {}),
        "content-type": "application/x-www-form-urlencoded",
        ...(from === null ? {} : { origin: from }),
      },
      body: new URLSearchParams({ csrf, decision }),
    }),
  };
}

function csrfFrom(html: string): string {
  const csrf = /name="csrf" value="([a-f0-9]{64})"/.exec(html)?.[1];
  if (!csrf) throw new Error("Expected a decision form");
  return csrf;
}

describe("machine authentication", () => {
  it("accepts only a registered service token with the machine-only audience", async () => {
    const f = await fixture();
    expect((await f.allocate()).status).toBe(401);
    expect((await f.allocate(await humanJwt())).status).toBe(403);
    expect((await f.allocate(await signClaims({
      iss: team, aud: machineAud, sub: "x", common_name: MACHINE_CLIENT_ID, email: "owner@example.test",
      exp: Math.floor(Date.now() / 1000) + 300,
    }))).status).toBe(403);
    expect((await f.allocate(await machineJwt("11111111111111111111111111111111.access"))).status).toBe(403);
    expect((await f.allocate(await machineJwt(MACHINE_CLIENT_ID, [machineAud, humanAud]))).status).toBe(403);
    expect((await f.allocate(await machineJwt(MACHINE_CLIENT_ID, "test-aud-device"))).status).toBe(403);
    expect((await f.allocate(await machineJwt())).status).toBe(201);
  });

  it("keeps one request invisible to the other registered caller", async () => {
    const f = await fixture();
    expect((await f.allocate(await machineJwt())).status).toBe(201);
    expect((await f.result(await machineJwt(OTHER_CLIENT_ID))).status).toBe(404);
    expect((await f.allocate(await machineJwt(OTHER_CLIENT_ID))).status).toBe(404);
  });
});

describe("the approval record", () => {
  it("binds the exact operation and answers a retry", async () => {
    const f = await fixture();
    const created = await f.allocate(await machineJwt());
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ approvalUrl: `${origin}/approval/${f.id}` });
    expect((await f.allocate(await machineJwt())).status).toBe(200);
    expect((await f.allocate(await machineJwt(), { ...f.operation, input: "changed" })).status).toBe(409);
  });

  it("shows the exact input, the requesting service and only the designated human", async () => {
    const f = await fixture();
    await f.allocate(await machineJwt());
    expect((await f.page()).status).toBe(401);
    expect((await f.page(await machineJwt())).status).toBe(403);
    expect((await f.page(await humanJwt("another-subject"))).status).toBe(404);
    expect((await f.page(await humanJwt(approver, humanAud, { common_name: MACHINE_CLIENT_ID }))).status).toBe(403);
    expect((await f.page(await humanJwt(approver, [humanAud, machineAud]))).status).toBe(403);

    const page = await f.page(await humanJwt());
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain('"&lt;test&gt;\\n&amp; exact"');
    expect(html).toContain("ToolSmith");
    expect((await f.result(await machineJwt())).status).toBe(200);
    expect(await (await f.result(await machineJwt())).json()).toEqual({ status: "pending" });
  });

  it("decides once, with CSRF and the exact origin", async () => {
    const f = await fixture();
    await f.allocate(await machineJwt());
    const csrf = csrfFrom(await (await f.page(await humanJwt())).text());
    expect((await f.decide(csrf, "approved", await humanJwt(), "https://elsewhere.test")).status).toBe(403);
    expect((await f.decide(csrf, "approved", await humanJwt(), null)).status).toBe(403);
    expect((await f.decide("wrong", "approved", await humanJwt())).status).toBe(403);
    expect((await f.decide(csrf, "approved", await humanJwt(), origin)).status).toBe(303);
    expect((await f.decide(csrf, "denied", await humanJwt(), origin)).status).toBe(409);
    expect(await (await f.result(await machineJwt())).json()).toEqual({ status: "approved", operation: f.operation });
    expect((await f.complete("dummy result", await machineJwt(OTHER_CLIENT_ID))).status).toBe(404);
    expect((await f.complete("dummy result", await machineJwt())).status).toBe(201);
    expect((await f.complete("dummy result", await machineJwt())).status).toBe(200);
    expect((await f.complete("changed", await machineJwt())).status).toBe(409);
    expect(await (await f.result(await machineJwt())).json()).toEqual({ status: "completed", result: "dummy result" });
  });

  it("keeps a denial terminal and refuses a result", async () => {
    const f = await fixture();
    await f.allocate(await machineJwt());
    const csrf = csrfFrom(await (await f.page(await humanJwt())).text());
    expect((await f.decide(csrf, "denied", await humanJwt(), origin)).status).toBe(303);
    expect((await f.decide(csrf, "approved", await humanJwt(), origin)).status).toBe(409);
    expect((await f.complete("fake", await machineJwt())).status).toBe(409);
    expect(await (await f.result(await machineJwt())).json()).toEqual({ status: "denied" });
  });

  it("applies the caller's tool, approver and lifetime limits", async () => {
    const limited = await fixture();
    expect((await limited.allocate(await machineJwt(), { ...limited.operation, tool: "other.tool" })).status).toBe(403);
    expect((await limited.allocate(await machineJwt(), { ...limited.operation, approver: "someone-else" })).status).toBe(403);
    expect((await limited.allocate(await machineJwt(), {
      ...limited.operation, expiresAt: limited.operation.expiresAt + 20 * 60_000,
    })).status).toBe(400);

    const roomy = await fixture();
    expect((await roomy.allocate(await machineJwt(OTHER_CLIENT_ID), { ...roomy.operation, approver: "someone-else" })).status).toBe(201);
  });

  it("expires a request and bounds the id to the retention window", async () => {
    const f = await fixture(Date.now(), 1000);
    expect((await f.allocate(await machineJwt())).status).toBe(201);
    const csrf = csrfFrom(await (await f.page(await humanJwt())).text());
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await (await f.result(await machineJwt())).json()).toEqual({ status: "expired" });
    expect((await (await f.page(await humanJwt())).text()).toLowerCase()).not.toContain("<form");
    expect((await f.decide(csrf, "approved", await humanJwt(), origin)).status).toBe(410);

    const old = await fixture(Date.now() - 86_400_000);
    expect((await old.allocate(await machineJwt())).status).toBe(410);
  });

  it("serves nothing while the registry or origin is unset", async () => {
    const f = await fixture();
    expect((await request("/device/approvals/" + f.id + "/result", {
      headers: auth(await machineJwt()),
    }, { AGENT_APPROVAL_CALLERS: undefined })).status).toBe(404);
    expect((await request("/approval/" + f.id, {
      headers: auth(await humanJwt()),
    }, { AGENT_AUTH_ORIGIN: undefined })).status).toBe(404);
  });
});

describe("the MCP tool surface", () => {
  async function rpc(method: string, params: Record<string, unknown>, jwt?: string): Promise<Response> {
    return request("/mcp", {
      method: "POST",
      headers: { ...(jwt ? auth(jwt) : {}), "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  }

  it("requires the machine token", async () => {
    expect((await rpc("tools/list", {}, await humanJwt())).status).toBe(403);
    expect((await rpc("tools/list", {})).status).toBe(401);
  });

  it("lists the two non-decision tools and round-trips a request", async () => {
    const jwt = await machineJwt();
    const listed = await rpc("tools/list", {}, jwt);
    expect(listed.status).toBe(200);
    const tools = (await listed.json() as { result: { tools: { name: string }[] } }).result.tools.map((tool) => tool.name);
    expect(tools).toEqual(["request_approval", "get_approval_status"]);

    const asked = await rpc("tools/call", {
      name: "request_approval",
      arguments: { tool: "demo.record_text", input: "from mcp", approver, expires_in_seconds: 60 },
    }, jwt);
    expect(asked.status).toBe(200);
    const structured = (await asked.json() as {
      result: { isError: boolean; structuredContent: { request_id: string; approval_url: string } };
    }).result;
    expect(structured.isError).toBe(false);
    expect(structured.structuredContent.approval_url).toBe(`${origin}/approval/${structured.structuredContent.request_id}`);

    const status = await rpc("tools/call", {
      name: "get_approval_status",
      arguments: { request_id: structured.structuredContent.request_id },
    }, jwt);
    expect((await status.json() as {
      result: { structuredContent: Record<string, unknown> };
    }).result.structuredContent).toEqual({ status: "pending" });

    const hidden = await rpc("tools/call", {
      name: "get_approval_status",
      arguments: { request_id: structured.structuredContent.request_id },
    }, await machineJwt(OTHER_CLIENT_ID));
    expect((await hidden.json() as { result: { isError: boolean } }).result.isError).toBe(true);
  });

  it("refuses a tool outside the caller's registry", async () => {
    const refused = await rpc("tools/call", {
      name: "request_approval",
      arguments: { tool: "other.tool", input: "x", approver },
    }, await machineJwt());
    expect((await refused.json() as { result: { isError: boolean } }).result.isError).toBe(true);
  });
});
