import type { UpdateStatePayload } from "@zcode/shared";
import type { DesktopUpdateContract } from "./contract.js";

export function exampleDesktopUpdate(
  contract: DesktopUpdateContract,
  isDesktop: boolean,
  state: UpdateStatePayload | null,
): void {
  if (!isDesktop || !contract.shouldShowDesktopUpdateEntry()) {
    return;
  }
  const downloadUrl = contract.getManualUpdateDownloadUrl(state);
  if (downloadUrl) {
    // 调用方通过 platform.openExternal(downloadUrl) 打开系统浏览器。
  }
}
