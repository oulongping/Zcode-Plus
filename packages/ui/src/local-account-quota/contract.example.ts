/**
 * local-account-quota-ui 标准调用示例。
 */
import type { UseLocalAccountQuotaResult } from "./contract.js";

export function exampleHasLocalAccountQuota(state: UseLocalAccountQuotaResult): boolean {
  return state.snapshot?.available === true;
}
