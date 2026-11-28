/** 管理端概览与会话用量的聚合查询，避免页面路由重复拼装统计口径。 */
import { utcDateString } from "./quotas.mjs";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const DASHBOARD_DAYS = 7;
const DEFAULT_PAGE_SIZE = 20;

export function normalizeUsageFilters({ from, to, accountId, providerId, modelId, source } = {}) {
  const today = utcDateString();
  const defaultFrom = shiftUtcDate(today, -(DASHBOARD_DAYS - 1));
  return {
    from: DATE_PATTERN.test(String(from ?? "")) ? String(from) : defaultFrom,
    to: DATE_PATTERN.test(String(to ?? "")) ? String(to) : today,
    accountId: typeof accountId === "string" && accountId.trim() ? accountId.trim() : undefined,
    providerId: typeof providerId === "string" && providerId.trim() ? providerId.trim() : undefined,
    modelId: typeof modelId === "string" && modelId.trim() ? modelId.trim() : undefined,
    source: source === "gateway" || source === "client" ? source : undefined,
  };
}

function shiftUtcDate(date, days) {
  const time = Date.parse(`${date}T00:00:00.000Z`);
  return new Date(time + days * 86_400_000).toISOString().slice(0, 10);
}

function daysInclusive(from, to) {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  return Math.max(1, Math.round((end - start) / 86_400_000) + 1);
}

export async function collectDashboardData({ adminStore, usageStore }) {
  const today = utcDateString();
  const yesterday = shiftUtcDate(today, -1);
  const rangeFrom = shiftUtcDate(today, -(DASHBOARD_DAYS - 1));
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
    usageStore.summary({ from: today, to: today }),
    usageStore.summary({ from: yesterday, to: yesterday }),
    // 概览卡片把网关与客户端上报分开展示，避免把两类来源混成一个数。
    usageStore.summary({ from: today, to: today, source: "gateway" }),
    usageStore.summary({ from: today, to: today, source: "client" }),
    adminStore.listAuditLogs({ limit: 5 }),
    usageStore.getLatestReportedAt(),
    adminStore.getAccountCreatedCounts({ from: rangeFrom, to: today }),
    adminStore.getAssignmentGrowth({ from: rangeFrom, to: today }),
    adminStore.listDraftConfigs(3),
    adminStore.getRoleDailyUsage(today),
    adminStore.listStaleDisabledAccounts({ days: 7, limit: 3 }),
  ]);
  const createdByDate = new Map(createdCounts.map((row) => [row.date, row.count]));
  const createdInRange = createdCounts.reduce((total, row) => total + row.count, 0);
  let cumulative = Math.max(counts.accounts - createdInRange, 0);
  const accountGrowth = [];
  for (let index = 0; index < DASHBOARD_DAYS; index += 1) {
    const date = shiftUtcDate(rangeFrom, index);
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
  const previousTo = shiftUtcDate(normalized.from, -1);
  const previousFrom = shiftUtcDate(previousTo, -(span - 1));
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
