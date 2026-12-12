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
      AGENT_APPROVAL_CALLERS: bindings.secret(),
      AGENT_AUTH_OTHER_AUDIENCES: bindings.secret(),
    },
  },
}));

interface DeployConfig {
  domain: string;
  origin: string;
}

/** Deployment values stay out of the repository; this file is local to the operator. */
function loadDeployConfig(): DeployConfig {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error("Deployment requires LOCALAPPDATA (the local deploy config)");
  return JSON.parse(
    readFileSync(join(localAppData, "AgentRelay", "deploy", "agent-auth.json"), "utf8"),
  ) as DeployConfig;
}
