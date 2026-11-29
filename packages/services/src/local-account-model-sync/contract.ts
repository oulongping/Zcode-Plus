/**
 * 本地账号管理端模型配置同步模块的公开契约。
 *
 * 所有者：desktop-settings。实现位于同目录 `sync.ts`；外部模块只通过本文件访问。
 */
import type { PersonalProviderConfigRepository } from "@zcode/provider";
import type { ApiClient, ZCodeJwtTokenResolver } from "@zcode/shared";

export type LocalAccountModelSyncResult =
  | { readonly result: "applied"; readonly revision: number; readonly modelCount: number }
  | { readonly result: "unchanged"; readonly revision: number }
  | { readonly result: "skipped"; readonly reason: string }
  | { readonly result: "unauthenticated" }
  | { readonly result: "disposed" };

export interface LocalAccountModelConfigSync {
  start(): void;
  stop(): void;
  sync(): Promise<LocalAccountModelSyncResult>;
}

export interface LocalAccountModelConfigSyncOptions {
  readonly apiClient: ApiClient;
  readonly resolveEndpointOrigin: () => string | Promise<string>;
  readonly loadZcodeJwtToken: ZCodeJwtTokenResolver;
  readonly personalRepository: PersonalProviderConfigRepository;
  readonly refreshProviders?: (reason: string) => Promise<unknown> | unknown;
  readonly intervalMs?: number;
  readonly now?: () => number;
}

export { createLocalAccountModelConfigSync } from "./sync.js";
export { createLocalAccountQuotaProvider } from "./quota.js";
export type { LocalAccountQuotaProvider, LocalAccountQuotaProviderOptions } from "./quota.js";
export { createLocalAccountShareProvider } from "./share.js";
export type { LocalAccountShareProvider, LocalAccountShareProviderOptions } from "./share.js";
export { createLocalAccountFeedbackProvider } from "./feedback.js";
export type {
  LocalAccountFeedbackKind,
  LocalAccountFeedbackNotification,
  LocalAccountFeedbackProvider,
  LocalAccountFeedbackProviderOptions,
  LocalAccountFeedbackStatus,
  LocalAccountFeedbackSubmission,
} from "./feedback.js";
