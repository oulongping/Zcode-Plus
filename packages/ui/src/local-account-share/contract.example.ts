/**
 * local-account-share-ui 标准调用示例。
 */
import type { UseLocalAccountShareInfoResult } from "./contract.js";

export function exampleShareInfoAvailable(result: UseLocalAccountShareInfoResult): boolean {
  return result.info?.available === true;
}
