import { bindings, defineConfig, exports as workerExports } from "cf/config";

const worker = "agent-auth";

export default defineConfig(() => ({
  worker: {
    name: worker,
    entrypoint: "src/index.ts",
    compatibilityDate: "2026-08-22",
    workersDev: false,
    previewUrls: false,
    domains: ["<approval-host>"],
    exports: {
      DeviceApproval: workerExports.durableObject({ storage: "sqlite" }),
    },
    env: {
      DEVICE_APPROVALS: bindings.durableObject({ worker, exportName: "DeviceApproval" }),
      AGENT_AUTH_ORIGIN: bindings.text("https://<approval-host>"),
      ACCESS_TEAM_DOMAIN: bindings.secret(),
      ACCESS_AUD_MACHINE: bindings.secret(),
      ACCESS_AUD_HUMAN: bindings.secret(),
      AGENT_APPROVAL_CALLERS: bindings.secret(),
      AGENT_AUTH_OTHER_AUDIENCES: bindings.secret(),
    },
  },
}));
