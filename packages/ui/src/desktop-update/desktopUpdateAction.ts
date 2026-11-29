import {
  DesktopCommandIds,
  IS_PRIVATE_DEPLOYMENT,
  ZCODE_AUTO_UPDATE_ENABLED,
  type IPlatformService,
  type UpdateStatePayload,
} from "@zcode/shared";
import { getManualUpdateDownloadUrl } from "./desktopUpdateMenu.js";

export type DesktopUpdatePrimaryAction =
  | "manual-download"
  | "download"
  | "install"
  | "open-window"
  | "check";

function openUpdateWindowOrCheck(platform: IPlatformService): Promise<unknown> {
  if (platform.openUpdateStatusWindow) {
    return platform.openUpdateStatusWindow();
  }
  return platform.executeDesktopCommand(DesktopCommandIds.CheckForUpdates);
}

/**
 * 标题栏、帮助菜单和设置页共用的更新主操作。
 * 私有化自动更新：一次点击开始下载，main 在下载完成后自动安装重启。
 */
export async function runDesktopUpdatePrimaryAction(
  platform: IPlatformService,
  state: UpdateStatePayload | null,
): Promise<DesktopUpdatePrimaryAction> {
  const manualDownloadUrl = getManualUpdateDownloadUrl(state);
  if (manualDownloadUrl) {
    await platform.openExternal(manualDownloadUrl);
    return "manual-download";
  }

  switch (state?.kind) {
    case "update-available":
      if (IS_PRIVATE_DEPLOYMENT && ZCODE_AUTO_UPDATE_ENABLED) {
        await platform.downloadUpdate();
        return "download";
      }
      await openUpdateWindowOrCheck(platform);
      return "open-window";
    case "download-progress":
      await openUpdateWindowOrCheck(platform);
      return "open-window";
    case "update-downloaded":
      if (IS_PRIVATE_DEPLOYMENT && ZCODE_AUTO_UPDATE_ENABLED) {
        await platform.quitAndInstallUpdate();
        return "install";
      }
      await openUpdateWindowOrCheck(platform);
      return "open-window";
    default:
      await platform.executeDesktopCommand(DesktopCommandIds.CheckForUpdates);
      return "check";
  }
}
