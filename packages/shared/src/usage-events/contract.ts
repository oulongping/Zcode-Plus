import { z } from "zod";

// 逐条 model_usage 事件（已完成）：供 Host 侧 usage 上传器增量拉取，
// 与 usage-stats 的聚合快照互不替代——聚合用于展示，事件用于上报。
// cursor = (sinceMs, sinceId) 复合游标：先按 coalesce(completed_at, started_at) 升序，
// 同一毫秒内再按 id 升序，保证"只追加、不回溯"的上传语义。
export const modelUsageEventSchema = z
  .object({
    id: z.string().min(1),
    sessionId: z.string().min(1),
    providerId: z.string().min(1),
    modelId: z.string().min(1),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    startedAt: z.string(),
    endedAt: z.string(),
  })
  .strict();
export type ModelUsageEvent = z.infer<typeof modelUsageEventSchema>;

export const modelUsageEventsQuerySchema = z
  .object({
    sinceMs: z.number().int().nonnegative().default(0),
    sinceId: z.string().default(""),
    limit: z.number().int().min(1).max(500).default(200),
  })
  .strict();
export type ModelUsageEventsQuery = z.infer<typeof modelUsageEventsQuerySchema>;

export const modelUsageEventsResultSchema = z
  .object({
    events: z.array(modelUsageEventSchema),
    nextSinceMs: z.number().int().nonnegative(),
    nextSinceId: z.string(),
    hasMore: z.boolean(),
  })
  .strict();
export type ModelUsageEventsResult = z.infer<typeof modelUsageEventsResultSchema>;
