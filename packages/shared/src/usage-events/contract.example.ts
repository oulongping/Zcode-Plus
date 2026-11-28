/**
 * usage-events 标准调用示例：Host / CLI 都通过结果 schema 校验协议载荷。
 */
import { modelUsageEventsResultSchema, type ModelUsageEventsResult } from "./contract.js";

export function parseModelUsageEventsPage(payload: unknown): ModelUsageEventsResult {
  return modelUsageEventsResultSchema.parse(payload);
}
