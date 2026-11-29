import { BrowserWindow, dialog, shell, type MessageBoxOptions } from "electron";
import semver from "semver";
import {
  IS_PRIVATE_DEPLOYMENT,
  ZCODE_AUTO_UPDATE_ENABLED,
  ZCODE_PRODUCT_FLAVOR,
  ZCODE_VERSION,
  type Locale,
} from "@zcode/shared";
import { fetchRemoteClientConfig } from "../forceUpdateGuard.js";
import { logger } from "../logger.js";

const CLIENT_UPDATE_FIRST_CHECK_DELAY_MS = 5_000;
const CLIENT_UPDATE_POLL_INTERVAL_MS = 4 * 60 * 60 * 1000;

export interface ClientUpdateInfo {
  latestVersion: string;
  downloadUrl: string;
}

type ClientUpdateCheckResult =
  | { kind: "update"; info: ClientUpdateInfo }
  | { kind: "up-to-date" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string };

interface ClientUpdateNoticeOptions {
  locale: Locale;
  resolveEndpointOrigin: () => string | Promise<string>;
}

interface ClientUpdatePromptMessages {
  updateTitle: string;
  updateMessage: (version: string) => string;
  updateDetail: string;
  download: string;
  later: string;
  upToDateTitle: string;
  upToDateDetail: string;
  unavailableTitle: string;
  unavailableDetail: string;
  errorTitle: string;
  errorDetail: string;
  ok: string;
}

/**
 * 私有化构建在构建期关闭了 electron-updater，只能提示用户手动下载安装包。
 * 官方构建即使没有启用自动更新也保持原行为，避免向官方控制面发额外请求或改变 E2E 回执。
 */
export function shouldUseManualClientUpdate(): boolean {
  return (
    IS_PRIVATE_DEPLOYMENT && ZCODE_PRODUCT_FLAVOR === "production" && !ZCODE_AUTO_UPDATE_ENABLED
  );
}

function parseClientUpdateInfo(payload: unknown): ClientUpdateInfo | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }

  const envelope = payload as {
    code?: unknown;
    data?: {
      configs?: {
        clientUpdate?: unknown;
      };
    };
  };
  if (typeof envelope.code === "number" && envelope.code !== 0) {
    return null;
  }

  const raw = envelope.data?.configs?.clientUpdate;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as { latestVersion?: unknown; downloadUrl?: unknown };
  const latestVersion = typeof record.latestVersion === "string" ? record.latestVersion.trim() : "";
  const downloadUrl = typeof record.downloadUrl === "string" ? record.downloadUrl.trim() : "";
  if (!semver.valid(latestVersion)) {
    return null;
  }

  try {
    const url = new URL(downloadUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }
  } catch {
    return null;
  }

  return { latestVersion, downloadUrl };
}

function isNewerVersion(latestVersion: string): boolean {
  const currentVersion = semver.valid(ZCODE_VERSION);
  return Boolean(currentVersion && semver.gt(latestVersion, currentVersion));
}

async function checkClientUpdate(
  options: ClientUpdateNoticeOptions,
): Promise<ClientUpdateCheckResult> {
  try {
    const endpointOrigin = await options.resolveEndpointOrigin();
    const payload = await fetchRemoteClientConfig(endpointOrigin);
    const info = parseClientUpdateInfo(payload);
    if (!info) {
      return { kind: "unavailable" };
    }
    return isNewerVersion(info.latestVersion) ? { kind: "update", info } : { kind: "up-to-date" };
  } catch (error) {
    return { kind: "error", message: error instanceof Error ? error.message : String(error) };
  }
}

function getPromptMessages(locale: Locale): ClientUpdatePromptMessages {
  if (locale === "zh-CN") {
    return {
      updateTitle: "发现新版本",
      updateMessage: (version) => `ZCode ${version} 已发布，当前版本 ${ZCODE_VERSION}。`,
      updateDetail:
        "点击“下载更新”将在浏览器中打开安装包下载地址。下载完成后请退出客户端并手动安装，重启后生效。",
      download: "下载更新",
      later: "稍后",
      upToDateTitle: "已是最新版本",
      upToDateDetail: `当前版本 ${ZCODE_VERSION} 已是最新版本。`,
      unavailableTitle: "未配置更新源",
      unavailableDetail: "当前部署未提供客户端安装包下载地址，请联系管理员获取最新版本。",
      errorTitle: "检查更新失败",
      errorDetail: "暂时无法连接自建控制面，请稍后重试。",
      ok: "确定",
    };
  }

  return {
    updateTitle: "Update available",
    updateMessage: (version) => `ZCode ${version} is available. Current version: ${ZCODE_VERSION}.`,
    updateDetail:
      "Select “Download update” to open the installer download page in your browser. Quit the client and install it manually, then restart to finish updating.",
    download: "Download update",
    later: "Later",
    upToDateTitle: "Up to date",
    upToDateDetail: `Version ${ZCODE_VERSION} is the latest version.`,
    unavailableTitle: "Update source not configured",
    unavailableDetail:
      "This deployment does not provide a client installer download URL. Contact your administrator for the latest version.",
    errorTitle: "Update check failed",
    errorDetail: "Cannot reach the self-hosted control plane right now. Try again later.",
    ok: "OK",
  };
}

function resolveParentWindow(preferred?: BrowserWindow | null): BrowserWindow | null {
  if (preferred && !preferred.isDestroyed()) {
    return preferred;
  }
  return (
    BrowserWindow.getFocusedWindow() ??
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ??
    null
  );
}

/** 后台轮询只在有可见窗口时提示，避免应用缩到托盘后突然弹窗。 */
function resolveVisibleWindow(): BrowserWindow | null {
  return (
    BrowserWindow.getFocusedWindow() ??
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.isVisible()) ??
    null
  );
}

async function showMessageBox(
  parentWindow: BrowserWindow | null,
  options: MessageBoxOptions,
): Promise<number> {
  const { response } =
    parentWindow && !parentWindow.isDestroyed()
      ? await dialog.showMessageBox(parentWindow, options)
      : await dialog.showMessageBox(options);
  return response;
}

async function promptForUpdate(
  info: ClientUpdateInfo,
  locale: Locale,
  preferredWindow?: BrowserWindow | null,
): Promise<void> {
  const messages = getPromptMessages(locale);
  const parentWindow = resolveParentWindow(preferredWindow);
  if (!parentWindow) {
    // 没有可见窗口时不打扰后台进程；下一轮轮询会再尝试。
    return;
  }

  logger.info(
    `[client-update] prompt update version=${info.latestVersion} current=${ZCODE_VERSION}`,
  );
  const response = await showMessageBox(parentWindow, {
    type: "info",
    buttons: [messages.download, messages.later],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    title: messages.updateTitle,
    message: messages.updateMessage(info.latestVersion),
    detail: messages.updateDetail,
  });
  if (response !== 0) {
    return;
  }

  try {
    logger.info(`[client-update] open download url version=${info.latestVersion}`);
    await shell.openExternal(info.downloadUrl);
  } catch (error) {
    logger.warn("[client-update] open download url failed", { error });
  }
}

let manualUpdateNoticeStarted = false;
let lastPromptedVersion: string | null = null;
let checkInFlight: Promise<ClientUpdateCheckResult> | null = null;
let availableClientUpdate: ClientUpdateInfo | null = null;
const availabilityListeners = new Set<(info: ClientUpdateInfo | null) => void>();

/** 当前可用的手动更新；renderer 菜单、标题栏和设置页用它展示常驻入口。 */
export function getClientUpdateNoticeState(): ClientUpdateInfo | null {
  return availableClientUpdate;
}

export function onClientUpdateNoticeChanged(
  listener: (info: ClientUpdateInfo | null) => void,
): () => void {
  availabilityListeners.add(listener);
  return () => {
    availabilityListeners.delete(listener);
  };
}

function setAvailableClientUpdate(info: ClientUpdateInfo | null) {
  if (
    availableClientUpdate?.latestVersion === info?.latestVersion &&
    availableClientUpdate?.downloadUrl === info?.downloadUrl
  ) {
    return;
  }
  availableClientUpdate = info;
  for (const listener of availabilityListeners) {
    listener(info);
  }
}

/** 检查结果统一更新常驻状态；网络错误保留上一次已知更新，避免入口闪烁消失。 */
function applyCheckResult(result: ClientUpdateCheckResult) {
  if (result.kind === "update") {
    setAvailableClientUpdate(result.info);
    return;
  }
  if (result.kind === "up-to-date" || result.kind === "unavailable") {
    setAvailableClientUpdate(null);
  }
}

function runClientUpdateCheck(
  options: ClientUpdateNoticeOptions,
): Promise<ClientUpdateCheckResult> {
  if (!checkInFlight) {
    checkInFlight = checkClientUpdate(options).finally(() => {
      checkInFlight = null;
    });
  }
  return checkInFlight;
}

/** 启动后延迟检查并每 4 小时轮询；同一版本每个进程只自动提示一次。 */
export function startClientUpdateNotice(options: ClientUpdateNoticeOptions): void {
  if (!shouldUseManualClientUpdate() || manualUpdateNoticeStarted) {
    return;
  }
  manualUpdateNoticeStarted = true;

  const check = async () => {
    const result = await runClientUpdateCheck(options);
    if (result.kind === "error") {
      logger.warn(`[client-update] check failed: ${result.message}`);
      return;
    }
    applyCheckResult(result);
    if (result.kind !== "update" || lastPromptedVersion === result.info.latestVersion) {
      return;
    }
    const parentWindow = resolveVisibleWindow();
    if (!parentWindow) {
      return;
    }

    logger.info(
      `[client-update] update available version=${result.info.latestVersion} current=${ZCODE_VERSION}`,
    );
    lastPromptedVersion = result.info.latestVersion;
    await promptForUpdate(result.info, options.locale, parentWindow);
  };

  const initialTimer = setTimeout(() => void check(), CLIENT_UPDATE_FIRST_CHECK_DELAY_MS);
  initialTimer.unref?.();
  const pollTimer = setInterval(() => void check(), CLIENT_UPDATE_POLL_INTERVAL_MS);
  pollTimer.unref?.();
  logger.info("[client-update] manual update notice scheduled");
}

/** 帮助菜单「检查更新」在自动更新关闭时的手动入口。 */
export async function checkClientUpdateManually(options: {
  locale: Locale;
  parentWindow?: BrowserWindow | null;
  resolveEndpointOrigin: () => string | Promise<string>;
}): Promise<void> {
  if (!shouldUseManualClientUpdate()) {
    return;
  }

  const result = await runClientUpdateCheck(options);
  logger.info(`[client-update] manual check result=${result.kind}`);
  applyCheckResult(result);
  if (result.kind === "update") {
    await promptForUpdate(result.info, options.locale, options.parentWindow);
    return;
  }

  const messages = getPromptMessages(options.locale);
  if (result.kind === "up-to-date") {
    await showMessageBox(resolveParentWindow(options.parentWindow), {
      type: "info",
      buttons: [messages.ok],
      defaultId: 0,
      noLink: true,
      title: messages.upToDateTitle,
      message: messages.upToDateTitle,
      detail: messages.upToDateDetail,
    });
    return;
  }
  if (result.kind === "unavailable") {
    await showMessageBox(resolveParentWindow(options.parentWindow), {
      type: "info",
      buttons: [messages.ok],
      defaultId: 0,
      noLink: true,
      title: messages.unavailableTitle,
      message: messages.unavailableTitle,
      detail: messages.unavailableDetail,
    });
    return;
  }

  logger.warn(`[client-update] manual check failed: ${result.message}`);
  await showMessageBox(resolveParentWindow(options.parentWindow), {
    type: "error",
    buttons: [messages.ok],
    defaultId: 0,
    noLink: true,
    title: messages.errorTitle,
    message: messages.errorTitle,
    detail: messages.errorDetail,
  });
}
