/**
 * local-account-feedback-ui 标准调用示例。
 */
import type { UseLocalAccountFeedbackLinkTokenResult } from "./contract.js";

export function exampleFeedbackLinkToken(result: UseLocalAccountFeedbackLinkTokenResult): void {
  void result.requestLinkToken().then((token) => {
    if (token) {
      // 调用方把 token 追加到反馈链接的 feedback_token 参数。
    }
  });
}
