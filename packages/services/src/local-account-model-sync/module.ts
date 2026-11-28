export const localAccountModelSyncModule = {
  id: "local-account-model-sync",
  requires: ["provider", "shared", "services"],
  provides: ["local-account-model-config-sync"],
  publicEntrypoints: ["contract.ts"],
} as const;
