import type { LocalAccountModelConfigSync } from "./contract.js";

/** 契约示例：调用方只启动/停止同步器，并可按需触发一次同步。 */
export async function runLocalAccountModelSyncExample(sync: LocalAccountModelConfigSync) {
  sync.start();
  const result = await sync.sync();
  sync.stop();
  return result;
}
