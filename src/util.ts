/** Small, dependency-free helpers shared by the approval surface. */

/** The header Cloudflare Access puts on a request that already passed the proxy. */
export const JWT_HEADER = "cf-access-jwt-assertion";

/** A human or machine identity label. Kept identical to the relay's rule. */
export const SUBJECT = /^[A-Za-z0-9._:@|-]{1,200}$/;

/** A tool name the requesting service can ask a human to approve. */
export const TOOL = /^[a-zA-Z0-9_.:-]{1,128}$/;

/** An Access service token client id. */
export const CLIENT_ID = /^[a-f0-9]{32}\.access$/;

/** A short, human-readable service name shown on the decision page. */
export const CALLER_NAME = /^[A-Za-z0-9 ._:/-]{1,64}$/;

/** Length-independent comparison, so a wrong secret leaks no timing hint. */
export function constantTimeEqual(a: string, b: string): boolean {
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function randomHex(bytes: number): string {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
