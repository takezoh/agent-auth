/**
 * Consumer-side approval client.
 *
 * A consuming service only needs this file (or these calls) to use the human
 * guarantee. The important property is `executeApproved`: the operation that
 * runs comes from the frozen record, never from arguments re-sent by the caller
 * (or by an LLM). The caller can only choose an id.
 *
 * Dependency-free on purpose: works in a Worker, in Node and in a script. The
 * service-token headers are consumed by Cloudflare Access in front of Agent
 * Auth; the Worker itself sees the signed JWT that Access attaches.
 */

export type ApprovalStatus = "pending" | "approved" | "denied" | "expired" | "completed";

export interface ApprovedOperation {
  readonly tool: string;
  readonly input: string;
  readonly approver: string;
  readonly expiresAt: number;
}

export interface ApprovalState {
  readonly status: ApprovalStatus;
  readonly operation?: ApprovedOperation;
  readonly result?: string;
}

export interface RequestOperation {
  readonly tool: string;
  readonly input: string;
  readonly approver: string;
  readonly expiresInSeconds?: number;
  /** Reuse the id from a previous attempt so a retry is idempotent. */
  readonly requestId?: string;
}

export interface ApprovalClientOptions {
  /** Exact HTTPS origin of Agent Auth, e.g. https://<approval-host>. */
  readonly origin: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** A tool the consumer is willing to run, keyed by the tool name in the record. */
export type ToolRegistry = Record<string, (input: string) => Promise<unknown> | unknown>;

export interface ExecutionOutcome {
  readonly status: ApprovalStatus;
  readonly executed: boolean;
  readonly output?: unknown;
}

export function newRequestId(now = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${now}-${hex}`;
}

export class ApprovalClient {
  private readonly origin: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: ApprovalClientOptions) {
    this.origin = options.origin;
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  /** Create a request. Returns the id and the URL the designated human must open. */
  async create(operation: RequestOperation): Promise<{ id: string; approvalUrl: string }> {
    const now = Date.now();
    const id = operation.requestId ?? newRequestId(now);
    const ttl = operation.expiresInSeconds ?? 300;
    const body = JSON.stringify({
      tool: operation.tool,
      input: operation.input,
      approver: operation.approver,
      expiresAt: now + ttl * 1000,
    });
    const response = await this.request(`/device/approvals/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body,
    });
    if (!response.ok) throw new Error(`Agent Auth refused the request (HTTP ${response.status}).`);
    const created = (await response.json()) as { approvalUrl?: unknown };
    if (typeof created.approvalUrl !== "string") throw new Error("Agent Auth returned no approval URL.");
    return { id, approvalUrl: created.approvalUrl };
  }

  /** Read the state of a request this client created. */
  async result(id: string): Promise<ApprovalState> {
    const response = await this.request(`/device/approvals/${id}/result`, { method: "GET" });
    if (response.status === 404 || response.status === 410) return { status: "expired" };
    if (!response.ok) throw new Error(`Agent Auth returned HTTP ${response.status}.`);
    return (await response.json()) as ApprovalState;
  }

  /** Store the result of an approved operation. Identical retries are accepted. */
  async complete(id: string, result: string): Promise<void> {
    const response = await this.request(`/device/approvals/${id}/result`, {
      method: "PUT",
      headers: { "content-type": "text/plain" },
      body: result,
    });
    if (!response.ok) throw new Error(`Agent Auth refused the result (HTTP ${response.status}).`);
  }

  /**
   * Execute an approved operation from its frozen record.
   *
   * The tool and input come from `result(id)`, not from the caller. An id that
   * is not approved executes nothing, and an expired approval executes nothing.
   */
  async executeApproved(id: string, registry: ToolRegistry, onResult?: (output: unknown) => string): Promise<ExecutionOutcome> {
    const state = await this.result(id);
    if (state.status !== "approved" || !state.operation) {
      return { status: state.status, executed: false };
    }
    if (Date.now() >= state.operation.expiresAt) {
      return { status: "expired", executed: false };
    }
    const tool = registry[state.operation.tool];
    if (!tool) throw new Error(`No registered tool for ${state.operation.tool}.`);
    const output = await tool(state.operation.input);
    if (onResult) await this.complete(id, onResult(output));
    return { status: "completed", executed: true, output };
  }

  private request(path: string, init: RequestInit): Promise<Response> {
    return this.fetcher(new URL(path, this.origin), {
      ...init,
      headers: {
        "cf-access-client-id": this.options.clientId,
        "cf-access-client-secret": this.options.clientSecret,
        ...(init.headers as Record<string, string> | undefined),
      },
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }
}
