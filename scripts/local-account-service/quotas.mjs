/**
 * 网关配额的纯函数规则。
 *
 * 角色额度按「多个角色取最宽松限额」保留兼容；组织额度是总额度池，
 * 个人额度从池中分配并受组织额度硬约束。所有空值（NULL）表示该项不限。
 */

function widest(values) {
  if (values.length === 0) {
    return null;
  }
  if (values.some((value) => value == null)) {
    return null;
  }
  return Math.max(...values);
}

export function resolveQuotaLimits(roles = []) {
  return {
    rpmLimit: widest(roles.map((role) => role.rpmLimit ?? role.rpm_limit ?? null)),
    dailyTokenLimit: widest(
      roles.map((role) => role.dailyTokenLimit ?? role.daily_token_limit ?? null),
    ),
  };
}

export const QUOTA_PERIODS = Object.freeze(["day", "week", "month"]);

export function normalizeQuotaPeriod(value) {
  return QUOTA_PERIODS.includes(value) ? value : "month";
}

export function utcDateString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function utcDate(year, monthIndex, day) {
  return new Date(Date.UTC(year, monthIndex, day));
}

/** UTC 自然周期窗口，返回闭区间 YYYY-MM-DD。 */
export function resolvePeriodWindow(period, now = new Date()) {
  const normalized = normalizeQuotaPeriod(period);
  const today = utcDate(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (normalized === "day") {
    const date = utcDateString(today);
    return { period: normalized, from: date, to: date };
  }
  if (normalized === "week") {
    // ISO 周：周一为起点。
    const weekday = (today.getUTCDay() + 6) % 7;
    const from = utcDate(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - weekday);
    const to = utcDate(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + 6);
    return { period: normalized, from: utcDateString(from), to: utcDateString(to) };
  }
  const from = utcDate(today.getUTCFullYear(), today.getUTCMonth(), 1);
  const to = utcDate(today.getUTCFullYear(), today.getUTCMonth() + 1, 0);
  return { period: normalized, from: utcDateString(from), to: utcDateString(to) };
}

/** 多个限额取最严格值；null 表示不限，不参与收紧。 */
export function strictestLimit(...values) {
  const defined = values.filter((value) => value != null);
  return defined.length > 0 ? Math.min(...defined) : null;
}

export function toOptionalQuotaNumber(value) {
  if (value == null || value === "") {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

/**
 * 合并角色、个人与组织额度。
 *
 * - rpm / 日 token：个人配置优先，未配置回退角色；组织额度再收紧。
 * - 周期 token / 积分：只有个人与组织提供，取最严格值。
 * - 周期类型跟随组织；无组织时沿用个人值（默认 month）。
 */
export function resolveEffectiveQuotaLimits({ roleLimits, personal, organization } = {}) {
  const personalRpm = personal?.rpmLimit ?? null;
  const personalDaily = personal?.dailyTokenLimit ?? null;
  const baseRpm = personalRpm ?? roleLimits?.rpmLimit ?? null;
  const baseDaily = personalDaily ?? roleLimits?.dailyTokenLimit ?? null;
  const period = normalizeQuotaPeriod(organization?.period ?? personal?.period);
  return {
    rpmLimit: strictestLimit(baseRpm, organization?.rpmLimit ?? null),
    dailyTokenLimit: strictestLimit(baseDaily, organization?.dailyTokenLimit ?? null),
    period,
    periodTokenLimit: strictestLimit(
      personal?.periodTokenLimit ?? null,
      organization?.periodTokenLimit ?? null,
    ),
    creditLimit: strictestLimit(personal?.creditLimit ?? null, organization?.creditLimit ?? null),
  };
}

/**
 * 网关按模型定价折算积分；未配置定价的模型不计积分。
 *
 * 缓存命中的输入 token 不计积分：OpenAI `cached_tokens`、DeepSeek
 * `prompt_cache_hit_tokens` 都是输入 token 的子集，计价前需从输入中扣除。
 */
export function computeUsageCredits(usage, pricing) {
  const inputPrice = toOptionalQuotaNumber(pricing?.inputPerMillionCredits);
  const outputPrice = toOptionalQuotaNumber(pricing?.outputPerMillionCredits);
  if (inputPrice == null && outputPrice == null) {
    return 0;
  }
  const inputTokens = Math.max(Number(usage?.inputTokens ?? 0) || 0, 0);
  const cachedInputTokens = Math.max(Number(usage?.cachedInputTokens ?? 0) || 0, 0);
  const billableInputTokens = Math.max(inputTokens - cachedInputTokens, 0);
  const outputTokens = Math.max(Number(usage?.outputTokens ?? 0) || 0, 0);
  const credits =
    (billableInputTokens / 1_000_000) * (inputPrice ?? 0) +
    (outputTokens / 1_000_000) * (outputPrice ?? 0);
  return credits > 0 ? Math.round(credits * 1_000_000) / 1_000_000 : 0;
}

const QUOTA_FIELD_LABELS = Object.freeze({
  rpmLimit: "每分钟请求数",
  dailyTokenLimit: "每日 token 上限",
  periodTokenLimit: "周期 token 配额",
  creditLimit: "周期积分配额",
});

const POOLED_QUOTA_FIELDS = Object.freeze(["periodTokenLimit", "creditLimit"]);

function sumAssigned(field, assigned = [], personalValue = null) {
  let total = 0;
  for (const item of assigned) {
    const value = item?.[field];
    if (value != null) {
      total += Number(value);
    }
  }
  return total + (personalValue == null ? 0 : Number(personalValue));
}

/**
 * 校验个人额度是否满足组织池约束。
 *
 * 单项不得超过组织额度；周期 token 与积分是池，成员分配之和不得超过组织额度。
 * RPM 是共享速率，只校验单项上限，不对成员分配求和。
 */
export function validatePersonalQuota({ personal, organization, assigned = [] } = {}) {
  if (!organization) {
    return null;
  }
  for (const field of Object.keys(QUOTA_FIELD_LABELS)) {
    const personalValue = personal?.[field] ?? null;
    const organizationValue = organization?.[field] ?? null;
    if (personalValue != null && organizationValue != null && personalValue > organizationValue) {
      return `个人${QUOTA_FIELD_LABELS[field]}不能高于组织额度（${organizationValue}）`;
    }
  }
  for (const field of POOLED_QUOTA_FIELDS) {
    const organizationValue = organization?.[field] ?? null;
    const personalValue = personal?.[field] ?? null;
    if (organizationValue == null) {
      continue;
    }
    const total = sumAssigned(field, assigned, personalValue);
    if (total > organizationValue) {
      return `成员${QUOTA_FIELD_LABELS[field]}分配之和（${total}）超过组织额度（${organizationValue}）`;
    }
  }
  return null;
}

/** 校验组织额度调整后仍能容纳现有成员分配。 */
export function validateOrganizationQuota({ organization, memberQuotas = [] } = {}) {
  for (const member of memberQuotas) {
    const error = validatePersonalQuota({
      personal: member,
      organization,
      assigned: [],
    });
    if (error) {
      return `成员「${member?.name ?? member?.accountId ?? "未知"}」${error}`;
    }
  }
  for (const field of POOLED_QUOTA_FIELDS) {
    const organizationValue = organization?.[field] ?? null;
    if (organizationValue == null) {
      continue;
    }
    const total = sumAssigned(field, memberQuotas);
    if (total > organizationValue) {
      return `现有成员${QUOTA_FIELD_LABELS[field]}分配之和（${total}）超过组织额度（${organizationValue}）`;
    }
  }
  return null;
}

export function createRpmLimiter(options = {}) {
  const now = options.now ?? Date.now;
  const windowMs = options.windowMs ?? 60_000;
  const hits = new Map();

  const prune = (current) => {
    for (const [key, timestamps] of hits) {
      const kept = timestamps.filter((stamp) => current - stamp < windowMs);
      if (kept.length === 0) {
        hits.delete(key);
      } else {
        hits.set(key, kept);
      }
    }
  };

  return {
    count(key) {
      const current = now();
      prune(current);
      return (hits.get(key) ?? []).length;
    },
    record(key) {
      const current = now();
      const timestamps = (hits.get(key) ?? []).filter((stamp) => current - stamp < windowMs);
      timestamps.push(current);
      hits.set(key, timestamps);
    },
  };
}
