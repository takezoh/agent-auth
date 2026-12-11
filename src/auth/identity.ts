/** The result of verifying a token, and the port every verifier implements. */

import type { AccessClaims } from "./claims.js";

export interface VerifiedIdentity {
  clientId: string;
  via: "access-jwt";
  email?: string;
  subject?: string;
}

export interface VerifiedToken {
  identity: VerifiedIdentity;
  claims: AccessClaims;
}

export type TokenVerifier = (jwt: string) => Promise<VerifiedToken>;
