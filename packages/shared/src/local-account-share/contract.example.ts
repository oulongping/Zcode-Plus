/**
 * shared-local-account-share 标准调用示例：解析一次 `/api/v1/me` 的分享字段。
 */
import { localAccountShareResponseSchema } from "./contract.js";

export function exampleParseLocalAccountShare(body: unknown): boolean {
  const parsed = localAccountShareResponseSchema.safeParse(body);
  return parsed.success && parsed.data.code === 0 && Boolean(parsed.data.data.deployment);
}
