import { describe, expect, it } from "vitest";
import { approvalConfig, MAX_TTL_SECONDS, parseCallers } from "../src/config.js";
import { MACHINE_CLIENT_ID, OTHER_CLIENT_ID } from "./ids.js";

const base = {
  ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
  ACCESS_AUD_MACHINE: "machine-aud",
  ACCESS_AUD_HUMAN: "human-aud",
  AGENT_AUTH_ORIGIN: "https://approval.test",
  AGENT_APPROVAL_CALLERS: JSON.stringify([{ clientId: MACHINE_CLIENT_ID, name: "ToolSmith" }]),
};

describe("the caller registry", () => {
  it("accepts a minimal entry and fills the default lifetime", () => {
    expect(parseCallers(base.AGENT_APPROVAL_CALLERS)).toEqual(
      new Map([[MACHINE_CLIENT_ID, { clientId: MACHINE_CLIENT_ID, name: "ToolSmith", maxTtlSeconds: MAX_TTL_SECONDS }]]),
    );
  });

  it("fails closed on an invalid entry", () => {
    const invalid = [
      "",
      "not json",
      "[]",
      JSON.stringify([{ clientId: "short", name: "x" }]),
      JSON.stringify([{ clientId: MACHINE_CLIENT_ID, name: "" }]),
      JSON.stringify([{ clientId: MACHINE_CLIENT_ID, name: "x", tools: [] }]),
      JSON.stringify([{ clientId: MACHINE_CLIENT_ID, name: "x", tools: ["bad tool"] }]),
      JSON.stringify([{ clientId: MACHINE_CLIENT_ID, name: "x", approvers: ["has space"] }]),
      JSON.stringify([{ clientId: MACHINE_CLIENT_ID, name: "x", maxTtlSeconds: 0 }]),
      JSON.stringify([{ clientId: MACHINE_CLIENT_ID, name: "x", maxTtlSeconds: MAX_TTL_SECONDS + 1 }]),
      JSON.stringify([
        { clientId: MACHINE_CLIENT_ID, name: "a" },
        { clientId: MACHINE_CLIENT_ID, name: "b" },
      ]),
    ];
    for (const raw of invalid) expect(parseCallers(raw)).toBeUndefined();
  });
});

describe("the service configuration", () => {
  it("is available with a complete, distinct configuration", () => {
    const config = approvalConfig(base as AgentAuthEnv);
    expect(config?.origin).toBe("https://approval.test");
    expect(config?.callers.has(MACHINE_CLIENT_ID)).toBe(true);
  });

  it("refuses an audience collision with a consumer", () => {
    expect(approvalConfig({
      ...base,
      ACCESS_AUD_MACHINE: "relay-device-aud",
      AGENT_AUTH_OTHER_AUDIENCES: "relay-device-aud",
    } as AgentAuthEnv)).toBeUndefined();
  });

  it("refuses a shared machine and human audience", () => {
    expect(approvalConfig({ ...base, ACCESS_AUD_HUMAN: "machine-aud" } as AgentAuthEnv)).toBeUndefined();
  });

  it("refuses a non-exact origin", () => {
    expect(approvalConfig({ ...base, AGENT_AUTH_ORIGIN: "http://approval.test" } as AgentAuthEnv)).toBeUndefined();
    expect(approvalConfig({ ...base, AGENT_AUTH_ORIGIN: "https://approval.test/" } as AgentAuthEnv)).toBeUndefined();
  });

  it("is available for a second caller", () => {
    const config = approvalConfig({
      ...base,
      AGENT_APPROVAL_CALLERS: JSON.stringify([
        { clientId: MACHINE_CLIENT_ID, name: "ToolSmith" },
        { clientId: OTHER_CLIENT_ID, name: "Another", tools: ["x.y"], approvers: ["someone"] },
      ]),
    } as AgentAuthEnv);
    expect(config?.callers.get(OTHER_CLIENT_ID)?.tools).toEqual(["x.y"]);
  });
});
