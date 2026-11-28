/**
 * 本地账号分享信息（私有化部署）。
 *
 * 只包含部署地址与注册开关；不包含邀请关系、奖励或任何账号状态。
 */
import { z } from "zod";

export type LocalAccountShareUnavailableReason =
  | "unauthenticated"
  | "not-local-account"
  | "unavailable"
  | "invalid-payload";

export interface LocalAccountShareInfo {
  available: boolean;
  generatedAt: number;
  reason?: LocalAccountShareUnavailableReason;
  /** 本地账号服务部署地址（含协议与端口）。 */
  origin: string | null;
  registrationEnabled: boolean;
  /** 服务端开放网页注册时的邀请链接。 */
  registrationUrl: string | null;
}

/** `GET /api/v1/me` 中与分享相关的字段；Host 侧只解析这一部分。 */
export const localAccountShareResponseSchema = z.object({
  code: z.number(),
  msg: z.string().optional(),
  data: z.object({
    deployment: z
      .object({
        origin: z.string(),
        registration_enabled: z.boolean(),
        registration_url: z.string(),
      })
      .optional(),
  }),
});
