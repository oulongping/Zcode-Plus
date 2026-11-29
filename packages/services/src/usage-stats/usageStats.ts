import type {
  AppUsageRequest,
  AppUsageSnapshot,
  CodingPlanUsageRequest,
  CodingPlanUsageSnapshot,
  CodingPlanRegularTpsRequest,
  CodingPlanResetOpportunityRequest,
  CodingPlanResetOpportunityResult,
  CodingPlanResetScopeRequest,
  CodingPlanResetStatusSnapshot,
  CodingPlanResetUseRequest,
  CodingPlanResetUseResult,
  LocalAccountQuotaSnapshot,
  LocalAccountShareInfo,
  UsageEntitlementRequest,
  UsageEntitlementSnapshot,
  UsageStatsRequest,
  UsageStatsSnapshot,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "../descriptors.js";
import type {
  LocalAccountFeedbackNotification,
  LocalAccountFeedbackSubmission,
} from "../local-account-model-sync/contract.js";

export interface IUsageStatsService {
  getAppUsageSnapshot(request: AppUsageRequest): Promise<AppUsageSnapshot>;
  getCodingPlanUsageSnapshot(request: CodingPlanUsageRequest): Promise<CodingPlanUsageSnapshot>;
  /**
   * 本地账号服务的账号/组织额度快照，仅设置页只读展示。
   * 可选：不提供本地账号能力的环境（官方账号/BigModel/Z.ai）不实现该方法。
   */
  getLocalAccountQuota?(): Promise<LocalAccountQuotaSnapshot>;
  /** 本地账号部署地址与注册开关，供分享面板只读展示。 */
  getLocalAccountShareInfo?(): Promise<LocalAccountShareInfo>;
  /** 打开自建反馈页前的短时效 link token；失败时客户端降级为匿名反馈链接。 */
  getLocalAccountFeedbackLinkToken?(): Promise<string>;
  /** 当前账号未读的反馈状态变更；轮询失败返回空数组。 */
  getLocalAccountFeedbackNotifications?(): Promise<LocalAccountFeedbackNotification[]>;
  /** 当前账号提交的反馈列表；不可用时返回空数组。 */
  getLocalAccountFeedbackSubmissions?(): Promise<LocalAccountFeedbackSubmission[]>;
  /** 标记反馈通知已读；返回实际更新条数。 */
  markLocalAccountFeedbackNotificationsRead?(ids: string[]): Promise<number>;
  getCodingPlanRegularTps?(request: CodingPlanRegularTpsRequest): Promise<number | undefined>;
  getCodingPlanResetStatus(
    request: CodingPlanResetScopeRequest,
  ): Promise<CodingPlanResetStatusSnapshot>;
  requestCodingPlanResetOpportunity(
    request: CodingPlanResetOpportunityRequest,
  ): Promise<CodingPlanResetOpportunityResult>;
  useCodingPlanReset(request: CodingPlanResetUseRequest): Promise<CodingPlanResetUseResult>;
  markCodingPlanResetHistoryRead(request: CodingPlanResetScopeRequest): Promise<void>;
  getSnapshot(request: UsageStatsRequest): Promise<UsageStatsSnapshot>;
  getEntitlementSnapshot(request?: UsageEntitlementRequest): Promise<UsageEntitlementSnapshot>;
}

export const IUsageStatsService = createServiceDescriptor<IUsageStatsService>(
  ServiceChannels.UsageStats,
);
