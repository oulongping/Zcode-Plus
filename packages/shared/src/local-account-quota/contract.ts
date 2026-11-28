/**
 * 本地账号服务额度协议。
 *
 * 数据由本地账号服务按账号与主组织下发；客户端只读展示，不作为请求鉴权依据。
 * 网关仍对每次请求独立执行额度校验。
 */
import { z } from "zod";

export const LOCAL_ACCOUNT_QUOTA_PERIODS = ["day", "week", "month"] as const;
export type LocalAccountQuotaPeriod = (typeof LOCAL_ACCOUNT_QUOTA_PERIODS)[number];

export interface LocalAccountQuotaLimits {
  /** 每分钟请求数；null 表示不限。 */
  rpmLimit: number | null;
  /** UTC 自然日 token 上限；null 表示不限。 */
  dailyTokenLimit: number | null;
  /** 周期口径跟随组织；无组织时默认 month。 */
  period: LocalAccountQuotaPeriod;
  periodTokenLimit: number | null;
  creditLimit: number | null;
}

export interface LocalAccountQuotaOrganization extends LocalAccountQuotaLimits {
  id: string;
  name: string | null;
}

export interface LocalAccountQuotaUsage {
  window: {
    period: LocalAccountQuotaPeriod;
    from: string;
    to: string;
  };
  periodTokens: number;
  periodCredits: number;
  dailyTokens: number;
}

export type LocalAccountQuotaUnavailableReason =
  | "unauthenticated"
  | "not-local-account"
  | "unavailable"
  | "invalid-payload";

export interface LocalAccountQuotaSnapshot {
  available: boolean;
  generatedAt: number;
  /** 不可用原因；仅 available=false 时存在。 */
  reason?: LocalAccountQuotaUnavailableReason;
  effective: LocalAccountQuotaLimits | null;
  personal: LocalAccountQuotaLimits | null;
  organization: LocalAccountQuotaOrganization | null;
  usage: LocalAccountQuotaUsage | null;
}

const quotaLimitsApiSchema = z.object({
  rpm_limit: z.number().nullable(),
  daily_token_limit: z.number().nullable(),
  period: z.enum(LOCAL_ACCOUNT_QUOTA_PERIODS),
  period_token_limit: z.number().nullable(),
  credit_limit: z.number().nullable(),
});

/** `GET /api/v1/me/quota` 的原始响应；仅 Host 侧解析，不进入客户端持久化。 */
export const localAccountQuotaResponseSchema = z.object({
  code: z.number(),
  msg: z.string().optional(),
  data: z.object({
    effective: quotaLimitsApiSchema,
    personal: quotaLimitsApiSchema.nullable(),
    organization: z
      .object({
        id: z.string(),
        name: z.string().nullable(),
        ...quotaLimitsApiSchema.shape,
      })
      .nullable(),
    usage: z.object({
      window: z.object({
        period: z.enum(LOCAL_ACCOUNT_QUOTA_PERIODS),
        from: z.string(),
        to: z.string(),
      }),
      period_tokens: z.number(),
      period_credits: z.number(),
      daily_tokens: z.number(),
    }),
  }),
});

export type LocalAccountQuotaResponse = z.infer<typeof localAccountQuotaResponseSchema>;
