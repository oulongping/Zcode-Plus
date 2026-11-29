import type { BrowserWindow } from "electron";
import type { Locale } from "@zcode/shared";

/** 启动检查与手动检查共用的控制面参数；origin 延迟到真正请求前才解析。 */
export interface ClientUpdateNoticeOptions {
  locale: Locale;
  resolveEndpointOrigin: () => string | Promise<string>;
}

export interface ClientUpdateNoticeState {
  latestVersion: string;
  downloadUrl: string;
}

export interface ClientUpdateManualCheckOptions extends ClientUpdateNoticeOptions {
  /** 手动入口来源窗口；不传或已销毁时回退当前聚焦窗口。 */
  parentWindow?: BrowserWindow | null;
}

export interface ClientUpdateNoticeContract {
  /** 只有私有化生产构建且自动更新关闭时返回 true；官方构建不注册本模块。 */
  shouldUseManualClientUpdate(): boolean;
  /** 注册启动延迟检查与每 4 小时轮询；重复调用幂等。 */
  startClientUpdateNotice(options: ClientUpdateNoticeOptions): void;
  /** 立即检查一次并展示结果对话框；供帮助菜单「检查更新」使用。 */
  checkClientUpdateManually(options: ClientUpdateManualCheckOptions): Promise<void>;
  /** 当前可用更新；renderer 菜单、标题栏与设置页据此展示常驻入口。 */
  getClientUpdateNoticeState(): ClientUpdateNoticeState | null;
  /** 订阅可用更新变化；清除或发现新版本时通知。 */
  onClientUpdateNoticeChanged(listener: (info: ClientUpdateNoticeState | null) => void): () => void;
}
