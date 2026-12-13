import { describe, expect, it } from "vitest";
import { approvalConfig } from "../src/config.js";
import { MACHINE_CLIENT_ID, OTHER_CLIENT_ID } from "./ids.js";

const base = {
  ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
  ACCESS_AUD_MACHINE: "machine-aud",
  ACCESS_AUD_HUMAN: "human-aud",
  AGENT_AUTH_ORIGIN: "https://approval.test",
};


describe("the service configuration", () => {
  it("is available with a complete, distinct configuration", () => {
    const config = approvalConfig(base as AgentAuthEnv);
    expect(config?.origin).toBe("https://approval.test");
    expect(config?.machineAudience).toBe("machine-aud");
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

});
