/**
 * local-account-usage-sync 模块清单（architecture-governance managed 模块）。
 * 层：app。Host 侧把本地 Agent 的已完成 model_usage 事件增量上报给本地账号服务。
 * 修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const localAccountUsageSyncModule = {
  id: "local-account-usage-sync",
  requires: ["services", "shared"],
  provides: ["local-account-usage-sync"],
  publicEntrypoints: ["contract.ts"],
} as const;
