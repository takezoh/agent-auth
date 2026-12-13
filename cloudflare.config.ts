import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bindings, defineConfig, exports as workerExports } from "cf/config";

const worker = "agent-auth";
const deploy = loadDeployConfig();

export default defineConfig(() => ({
  worker: {
    name: worker,
    entrypoint: "src/index.ts",
    compatibilityDate: "2026-08-22",
    workersDev: false,
    previewUrls: false,
    domains: [deploy.domain],
    exports: {
      DeviceApproval: workerExports.durableObject({ storage: "sqlite" }),
    },
    env: {
      DEVICE_APPROVALS: bindings.durableObject({ worker, exportName: "DeviceApproval" }),
      AGENT_AUTH_ORIGIN: bindings.text(deploy.origin),
      ACCESS_TEAM_DOMAIN: bindings.secret(),
      ACCESS_AUD_MACHINE: bindings.secret(),
      ACCESS_AUD_HUMAN: bindings.secret(),
      AGENT_AUTH_OTHER_AUDIENCES: bindings.secret(),
    },
  },
}));

interface DeployConfig {
  domain: string;
  origin: string;
}

/**
 * Deployment values stay out of git: the operator keeps them in
 * `.deploy/agent-auth.json`, which is gitignored. Credentials are Cloudflare's
 * and are never kept here.
 */
function loadDeployConfig(): DeployConfig {
  return JSON.parse(
    readFileSync(join(import.meta.dirname, ".deploy", "agent-auth.json"), "utf8"),
  ) as DeployConfig;
}
