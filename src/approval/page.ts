/** The human decision page. Pure: a record and a status become HTML. */

import type { ApprovalRecord, Status } from "./state.js";

// Display exact input as a quoted string, with explicit escapes for invisible formatting code
// points and HTML metacharacters encoded for a text node.
export function show(value: string): string {
  return JSON.stringify(value)
    .replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, c => [...c].map(p => "\\u{" + p.codePointAt(0)?.toString(16) + "}").join(""))
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function approvalPage(record: ApprovalRecord, status: Status, id: string): Response {
  const { operation, caller, callerName, csrf } = record;
  const { tool, input, approver, expiresAt } = operation;
  const form = status === "pending" ? `<form method="post" action="/approval/${encodeURIComponent(id)}">
    <input type="hidden" name="csrf" value="${csrf}">
    <button name="decision" value="approved">Approve</button>
    <button name="decision" value="denied">Deny</button></form>` : "";
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Human approval</title><main><h1>Human approval</h1>
    <dl><dt>Status</dt><dd>${status}</dd>
    <dt>Requesting service</dt><dd>${show(callerName)} <small>(${show(caller)})</small></dd>
    <dt>Tool</dt><dd>${show(tool)}</dd><dt>Exact input (quoted)</dt><dd><pre dir="ltr">${show(input)}</pre></dd>
    <dt>Approver</dt><dd>${show(approver)}</dd><dt>Expiry (UTC)</dt><dd>${new Date(expiresAt).toISOString()}</dd></dl>
    ${form}</main></html>`, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      // A no-referrer document sends Origin: null on native form POSTs.
      "referrer-policy": "same-origin",
    },
  });
}
