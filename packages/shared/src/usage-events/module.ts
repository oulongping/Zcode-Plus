/**
 * usage-events 模块清单（architecture-governance managed 模块）。
 * 层：contract。逐条已完成 model_usage 事件协议；Host 上报按复合游标增量读取。
 */
export const usageEventsModule = {
  id: "usage-events",
  requires: [],
  provides: ["usage-events"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
