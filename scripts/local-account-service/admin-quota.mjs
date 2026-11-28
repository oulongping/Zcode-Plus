/**
 * 额度领域：组织额度池、个人分配、约束校验与用量聚合。
 *
 * 组织额度是池，个人额度从池中分配；网关只消费这里解析出的个人与组织额度事实。
 */
import { createId } from "./ids.mjs";
import {
  normalizeQuotaPeriod,
  resolveEffectiveQuotaLimits,
  resolvePeriodWindow,
  resolveQuotaLimits,
  utcDateString,
  validateOrganizationQuota,
  validatePersonalQuota,
} from "./quotas.mjs";

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : value ? String(value) : null;
}

function mapQuotaRow(row) {
  return {
    id: row.id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    rpmLimit: row.rpm_limit == null ? null : Number(row.rpm_limit),
    dailyTokenLimit: row.daily_token_limit == null ? null : Number(row.daily_token_limit),
    periodTokenLimit: row.period_token_limit == null ? null : Number(row.period_token_limit),
    period: row.period ?? "month",
    creditLimit: row.credit_limit == null ? null : Number(row.credit_limit),
    updatedAt: toIsoString(row.updated_at),
  };
}

export function createPostgresQuotaStore({ pool }) {
  if (!pool) {
    throw new Error("createPostgresQuotaStore 需要共享的 PostgreSQL 池");
  }
  return {
    async getQuota(subjectType, subjectId) {
      const result = await pool.query(
        `SELECT * FROM quotas WHERE subject_type = $1 AND subject_id = $2`,
        [subjectType, subjectId],
      );
      return result.rows[0] ? mapQuotaRow(result.rows[0]) : null;
    },
    async setQuota(subjectType, subjectId, quota, updatedBy = null) {
      const values = [
        quota?.rpmLimit ?? null,
        quota?.dailyTokenLimit ?? null,
        quota?.periodTokenLimit ?? null,
        quota?.period ?? "month",
        quota?.creditLimit ?? null,
      ];
      const hasLimit = values.slice(0, 3).some((value) => value != null) || values[4] != null;
      if (!hasLimit) {
        await pool.query(`DELETE FROM quotas WHERE subject_type = $1 AND subject_id = $2`, [
          subjectType,
          subjectId,
        ]);
        return null;
      }
      const result = await pool.query(
        `INSERT INTO quotas
          (id, subject_type, subject_id, rpm_limit, daily_token_limit,
           period_token_limit, period, credit_limit, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (subject_type, subject_id) DO UPDATE SET
           rpm_limit = EXCLUDED.rpm_limit,
           daily_token_limit = EXCLUDED.daily_token_limit,
           period_token_limit = EXCLUDED.period_token_limit,
           period = EXCLUDED.period,
           credit_limit = EXCLUDED.credit_limit,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()
         RETURNING *`,
        [createId("quota"), subjectType, subjectId, ...values, updatedBy],
      );
      return mapQuotaRow(result.rows[0]);
    },
    async deleteQuota(subjectType, subjectId) {
      await pool.query(`DELETE FROM quotas WHERE subject_type = $1 AND subject_id = $2`, [
        subjectType,
        subjectId,
      ]);
    },
    /** 组织成员的账号与个人额度，用于分配求和与约束校验。 */
    async listOrganizationMemberQuotas(organizationId) {
      const result = await pool.query(
        `SELECT a.id AS account_id, a.username, a.display_name,
                ao.is_primary,
                q.rpm_limit, q.daily_token_limit, q.period_token_limit,
                q.period, q.credit_limit
         FROM account_organizations ao
         JOIN accounts a ON a.id = ao.account_id
         LEFT JOIN quotas q ON q.subject_type = 'account' AND q.subject_id = a.id
         WHERE ao.organization_id = $1
         ORDER BY a.username ASC`,
        [organizationId],
      );
      return result.rows.map((row) => ({
        accountId: row.account_id,
        username: row.username,
        displayName: row.display_name,
        isPrimary: row.is_primary === true,
        rpmLimit: row.rpm_limit == null ? null : Number(row.rpm_limit),
        dailyTokenLimit: row.daily_token_limit == null ? null : Number(row.daily_token_limit),
        periodTokenLimit: row.period_token_limit == null ? null : Number(row.period_token_limit),
        period: row.period ?? "month",
        creditLimit: row.credit_limit == null ? null : Number(row.credit_limit),
      }));
    },
    async listOrganizationMemberAccountIds(organizationId) {
      const result = await pool.query(
        `SELECT account_id FROM account_organizations WHERE organization_id = $1`,
        [organizationId],
      );
      return result.rows.map((row) => row.account_id);
    },
  };
}

function normalizeQuotaLimit(value, label, { integer = true } = {}) {
  if (value === null || value === "" || value === undefined) {
    return null;
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || (integer && !Number.isInteger(number))) {
    throw new Error(`${label} 必须是非负${integer ? "整数" : "数字"}或留空`);
  }
  return number;
}

export function normalizeQuotaInput(input = {}) {
  return {
    rpmLimit: normalizeQuotaLimit(input.rpmLimit, "RPM 限额"),
    dailyTokenLimit: normalizeQuotaLimit(input.dailyTokenLimit, "日 token 限额"),
    periodTokenLimit: normalizeQuotaLimit(input.periodTokenLimit, "周期 token 配额"),
    creditLimit: normalizeQuotaLimit(input.creditLimit, "周期积分配额", { integer: false }),
    period: normalizeQuotaPeriod(input.period),
  };
}

function primaryOrganizationId(user) {
  return user?.organizations?.find((organization) => organization.isPrimary)?.id ?? null;
}

export function createQuotaService({ adminStore, quotaStore, usageStore }) {
  const service = {
    /** 组织或个人在周期窗口内的 token / 积分 / 当日用量。 */
    async getQuotaUsage({ accountIds = [], period = "month" } = {}) {
      const window = resolvePeriodWindow(period);
      const [usage, dailyTokens] = await Promise.all([
        usageStore.getPeriodUsage(accountIds, window.from, window.to),
        usageStore.getDailyTotalTokensForAccounts(accountIds, utcDateString()),
      ]);
      return {
        window,
        periodTokens: usage.totalTokens,
        periodCredits: usage.credits,
        dailyTokens,
      };
    },

    /** 账号详情页与客户端拉取共用的额度快照。 */
    async getUserQuota({ user, roles }) {
      const personal = await quotaStore.getQuota("account", user.id);
      const organizationId = primaryOrganizationId(user);
      const organization = organizationId
        ? await quotaStore.getQuota("organization", organizationId)
        : null;
      const effective = resolveEffectiveQuotaLimits({
        roleLimits: resolveQuotaLimits(roles),
        personal,
        organization,
      });
      const usage = await service.getQuotaUsage({
        accountIds: [user.id],
        period: effective.period,
      });
      return { personal, organization, effective, usage, organizationId };
    },

    async getOrganizationQuota(organization) {
      const quota = await quotaStore.getQuota("organization", organization.id);
      const memberQuotas = await quotaStore.listOrganizationMemberQuotas(organization.id);
      const usage = await service.getQuotaUsage({
        accountIds: memberQuotas.map((member) => member.accountId),
        period: quota?.period ?? "month",
      });
      return { quota, memberQuotas, usage };
    },

    async setOrganizationQuota(id, input) {
      const organization = await adminStore.getOrganization(id);
      if (!organization) {
        throw new Error("组织不存在");
      }
      const quota = normalizeQuotaInput(input);
      const memberQuotas = await quotaStore.listOrganizationMemberQuotas(id);
      const constraintError = validateOrganizationQuota({
        organization: quota,
        memberQuotas: memberQuotas.map((member) => ({
          ...member,
          name: member.displayName || member.username,
        })),
      });
      if (constraintError) {
        throw new Error(constraintError);
      }
      return quotaStore.setQuota("organization", id, quota);
    },

    async setAccountQuota(id, input) {
      const user = await adminStore.getUser(id);
      if (!user) {
        throw new Error("用户不存在");
      }
      const quota = normalizeQuotaInput(input);
      const organizationId = primaryOrganizationId(user);
      const organizationQuota = organizationId
        ? await quotaStore.getQuota("organization", organizationId)
        : null;
      if (organizationQuota) {
        // 个人额度沿用主组织周期，避免不同周期无法比较。
        quota.period = organizationQuota.period;
        const members = await quotaStore.listOrganizationMemberQuotas(organizationId);
        const assigned = members
          .filter((member) => member.accountId !== id)
          .map((member) => ({
            name: member.displayName || member.username,
            periodTokenLimit: member.periodTokenLimit,
            creditLimit: member.creditLimit,
          }));
        const constraintError = validatePersonalQuota({
          personal: quota,
          organization: organizationQuota,
          assigned,
        });
        if (constraintError) {
          throw new Error(constraintError);
        }
      }
      return quotaStore.setQuota("account", id, quota);
    },
  };
  return service;
}
