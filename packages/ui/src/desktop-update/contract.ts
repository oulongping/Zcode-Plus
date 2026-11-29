import type { UpdateStatePayload, ZCodeProductFlavor } from "@zcode/shared";

/**
 * desktop-update 对外契约：只读 main 发布的更新快照，不拥有更新状态。
 * 私有化手动更新通过 UpdateStatePayload.manualDownloadUrl 区分于自动更新。
 */
export interface DesktopUpdateMenuState {
  visible: boolean;
  disabled: boolean;
  labelId: string;
  labelValues?: Record<string, string>;
  checkForUpdates: () => void;
}

export interface DesktopUpdateContract {
  /** 产品身份为 production 时才露出更新入口；Preview 始终隐藏。 */
  shouldShowDesktopUpdateEntry(flavor?: ZCodeProductFlavor): boolean;
  /** 仅手动更新状态返回 HTTP(S) 下载地址；自动更新返回 null。 */
  getManualUpdateDownloadUrl(state: UpdateStatePayload | null): string | null;
  /** 订阅 main 的唯一更新快照；Web 或非桌面返回 null。 */
  useDesktopUpdateState(enabled: boolean): UpdateStatePayload | null;
  /** 帮助菜单 / Windows 标题栏菜单共用；手动更新时点击直接打开下载地址。 */
  useDesktopUpdateMenu(isDesktop: boolean): DesktopUpdateMenuState;
}
