import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { MACHINE_CLIENT_ID, OTHER_CLIENT_ID } from "./test/ids.js";

/**
 * Tests run inside workerd (Miniflare) with the real Worker, Durable Object and
 * SQLite. Access is exercised against a mocked JWKS endpoint: the tests mint
 * RS256 tokens with the same key the mock publishes, so the verification path
 * (signature, iss, aud, exp, common_name, email) is the production one.
 */
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
          ACCESS_AUD_MACHINE: "test-aud-machine",
          ACCESS_AUD_HUMAN: "test-aud-human",
          AGENT_AUTH_ORIGIN: "https://approval.test",
          AGENT_AUTH_OTHER_AUDIENCES: "test-aud-device,test-aud-mcp",
          AGENT_APPROVAL_CALLERS: JSON.stringify([
            {
              clientId: MACHINE_CLIENT_ID,
              name: "ToolSmith",
              tools: ["demo.record_text"],
              approvers: ["recipient-subject"],
              maxTtlSeconds: 900,
            },
            {
              clientId: OTHER_CLIENT_ID,
              name: "Another service",
            },
          ]),
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.spec.ts"],
    fileParallelism: false,
  },
});
