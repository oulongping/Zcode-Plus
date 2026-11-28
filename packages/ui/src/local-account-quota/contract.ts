/**
 * local-account-quota-ui 对外契约：设置页本地账号额度卡与读取 hook。
 */
import type { LocalAccountQuotaSnapshot } from "@zcode/shared";

export interface UseLocalAccountQuotaOptions {
  /** 为 false 时不发起读取；默认 true。 */
  enabled?: boolean;
}

export interface UseLocalAccountQuotaResult {
  /** 最近一次成功或不可用的快照；读取失败时保留上一份。 */
  snapshot: LocalAccountQuotaSnapshot | null;
  loading: boolean;
  error: string | null;
  refresh(): Promise<void>;
}
