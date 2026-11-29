/**
 * ui-plugin-assets 模块清单（architecture-governance managed 模块）。
 * 层：ui。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const uiPluginAssetsModule = {
  id: "ui-plugin-assets",
  requires: ["shared", "ui"],
  provides: ["ui-plugin-assets"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
