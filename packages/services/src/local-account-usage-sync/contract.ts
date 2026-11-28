/**
 * 本地账号用量上报模块的公开契约。
 *
 * 所有者：desktop-settings。类型与实现位于同目录 `sync.ts`；外部模块只通过本文件访问。
 * 注意：契约文件只做重导出，避免 contract ↔ sync 的类型循环（architecture check 会拒绝）。
 */
export type {
  LocalAccountUsageCursor,
  LocalAccountUsageCursorStore,
  LocalAccountUsageSync,
  LocalAccountUsageSyncOptions,
  LocalAccountUsageSyncResult,
} from "./sync.js";
export { createLocalAccountUsageSync } from "./sync.js";
export { createFileLocalAccountUsageCursorStore } from "./cursorStore.js";
