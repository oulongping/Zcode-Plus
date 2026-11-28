/**
 * shared-local-account-quota 标准调用示例：解析一次 `GET /api/v1/me/quota` 响应。
 */
import { localAccountQuotaResponseSchema } from "./contract.js";

export function exampleParseLocalAccountQuotaResponse(body: unknown): boolean {
  const parsed = localAccountQuotaResponseSchema.safeParse(body);
  return parsed.success && parsed.data.code === 0;
}
