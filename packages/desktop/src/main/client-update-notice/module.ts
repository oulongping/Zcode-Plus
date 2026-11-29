/**
 * client-update-notice 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const clientUpdateNoticeModule = {
  id: "client-update-notice",
  requires: ["desktop", "shared"],
  provides: ["client-update-notice"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
