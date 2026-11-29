/** 管理端概览与会话用量的聚合查询，避免页面路由重复拼装统计口径。 */
import {
  daysInclusive,
  formatDateInTimeZone,
  resolveAdminTimeZone,
  shiftDate,
} from "./admin-time.mjs";
import { utcDateString } from "./quotas.mjs";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const DASHBOARD_DAYS = 7;
const DEFAULT_PAGE_SIZE = 20;

export function normalizeUsageFilters({ from, to, accountId, providerId, modelId, source } = {}) {
  const timeZone = resolveAdminTimeZone();
  const today = formatDateInTimeZone(new Date(), timeZone);
  const defaultFrom = shiftDate(today, -(DASHBOARD_DAYS - 1));
  return {
    from: DATE_PATTERN.test(String(from ?? "")) ? String(from) : defaultFrom,
    to: DATE_PATTERN.test(String(to ?? "")) ? String(to) : today,
    accountId: typeof accountId === "string" && accountId.trim() ? accountId.trim() : undefined,
    providerId: typeof providerId === "string" && providerId.trim() ? providerId.trim() : undefined,
    modelId: typeof modelId === "string" && modelId.trim() ? modelId.trim() : undefined,
    source: source === "gateway" || source === "client" ? source : undefined,
    timeZone,
  };
}

export async function collectDashboardData({ adminStore, usageStore }) {
  const timeZone = resolveAdminTimeZone();
  const today = formatDateInTimeZone(new Date(), timeZone);
  const yesterday = shiftDate(today, -1);
  // 账号增长与配额日额度仍按 UTC 日界统计，避免改变既有额度语义。
  const utcToday = utcDateString();
  const utcRangeFrom = shiftDate(utcToday, -(DASHBOARD_DAYS - 1));
  const [
    counts,
    usageToday,
    usageYesterday,
    usageTodayGateway,
    usageTodayClient,
    recentAudit,
    lastUsageAt,
    createdCounts,
    assignmentGrowth,
    draftConfigs,
    roleUsageToday,
    staleDisabledAccounts,
  ] = await Promise.all([
    adminStore.getDashboardCounts(),
    usageStore.summary({ from: today, to: today, timeZone }),
    usageStore.summary({ from: yesterday, to: yesterday, timeZone }),
    // 概览卡片把网关与客户端上报分开展示，避免把两类来源混成一个数。
    usageStore.summary({ from: today, to: today, source: "gateway", timeZone }),
    usageStore.summary({ from: today, to: today, source: "client", timeZone }),
    adminStore.listAuditLogs({ limit: 5 }),
    usageStore.getLatestReportedAt(),
    adminStore.getAccountCreatedCounts({ from: utcRangeFrom, to: utcToday }),
    adminStore.getAssignmentGrowth({ from: utcRangeFrom, to: utcToday }),
    adminStore.listDraftConfigs(3),
    adminStore.getRoleDailyUsage(utcToday),
    adminStore.listStaleDisabledAccounts({ days: 7, limit: 3 }),
  ]);
  const createdByDate = new Map(createdCounts.map((row) => [row.date, row.count]));
  const createdInRange = createdCounts.reduce((total, row) => total + row.count, 0);
  let cumulative = Math.max(counts.accounts - createdInRange, 0);
  const accountGrowth = [];
  for (let index = 0; index < DASHBOARD_DAYS; index += 1) {
    const date = shiftDate(utcRangeFrom, index);
    cumulative += createdByDate.get(date) ?? 0;
    accountGrowth.push({ date, total: cumulative });
  }
  return {
    counts,
    usageToday,
    usageYesterday,
    usageTodayBySource: { gateway: usageTodayGateway, client: usageTodayClient },
    recentAudit,
    lastUsageAt,
    accountGrowth,
    assignmentGrowth,
    newAccountsThisWeek: createdInRange,
    draftConfigs,
    roleUsageToday,
    staleDisabledAccounts,
    timeZone,
  };
}

export async function collectUsageReport({ adminStore, usageStore, filters, options = {} }) {
  const normalized = normalizeUsageFilters(filters);
  const page = Math.max(1, Math.trunc(Number(options.page)) || 1);
  const pageSize = Math.min(
    Math.max(Math.trunc(Number(options.pageSize)) || DEFAULT_PAGE_SIZE, 1),
    100,
  );
  const span = daysInclusive(normalized.from, normalized.to);
  const previousTo = shiftDate(normalized.from, -1);
  const previousFrom = shiftDate(previousTo, -(span - 1));
  // 来源构成不受 source 筛选影响：即使只看客户端，也要能看到同区间网关的占比。
  const sourceScope = { ...normalized, source: undefined };
  const [
    summary,
    previousSummary,
    daily,
    users,
    models,
    events,
    totalEvents,
    roleUsageToday,
    gatewaySummary,
    clientSummary,
  ] = await Promise.all([
    usageStore.summary(normalized),
    usageStore.summary({ ...normalized, from: previousFrom, to: previousTo }),
    usageStore.daily(normalized),
    usageStore.byUser(normalized, 10),
    usageStore.byModel(normalized, 10),
    usageStore.events(normalized, pageSize, (page - 1) * pageSize),
    usageStore.countEvents(normalized),
    adminStore.getRoleDailyUsage(utcDateString()),
    usageStore.summary({ ...sourceScope, source: "gateway" }),
    usageStore.summary({ ...sourceScope, source: "client" }),
  ]);
  return {
    filters: normalized,
    summary,
    previousSummary,
    bySource: { gateway: gatewaySummary, client: clientSummary },
    daily,
    users,
    models,
    events,
    totalEvents,
    page,
    pageSize,
    roleUsageToday,
  };
}
