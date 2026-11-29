import type { ClientUpdateNoticeContract } from "./contract.js";

export function exampleClientUpdateNotice(
  contract: ClientUpdateNoticeContract,
  resolveEndpointOrigin: () => string | Promise<string>,
): void {
  if (!contract.shouldUseManualClientUpdate()) return;
  contract.startClientUpdateNotice({ locale: "zh-CN", resolveEndpointOrigin });
}
