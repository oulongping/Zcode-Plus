/**
 * 管理后端的业务服务：用户、角色、组织、模型配置推送、用量、审计与设置。
 * HTTP 层负责认证、CSRF 与权限校验；这里只做校验、事务编排与审计。
 */
import { AccountAlreadyExistsError, AccountNotFoundError } from "./errors.mjs";
import { hasPermission } from "./admin-store.mjs";
import { createAdminClientPackageOperations } from "./admin-client-packages-service.mjs";
import { createAdminClientUpdateOperations } from "./admin-client-update-service.mjs";
import { createAdminClientOperations } from "./admin-clients-service.mjs";
import { createAdminDeploymentLinkOperations } from "./admin-deployment-links-service.mjs";
import { createAdminFeedbackOperations } from "./admin-feedback-service.mjs";
import { createAdminPluginMarketplaceOperations } from "./admin-plugin-marketplace-service.mjs";
import { collectDashboardData, collectUsageReport, normalizeUsageFilters } from "./admin-usage.mjs";
import { formatSecretHint } from "./secrets.mjs";
import { validateModelConfig } from "./model-config-schema.mjs";
import { createQuotaService } from "./admin-quota.mjs";
import { formatDateInTimeZone, resolveAdminTimeZone, shiftDate } from "./admin-time.mjs";
import { normalizeUsername, verifyPassword } from "./passwords.mjs";

const ROLE_KEY_PATTERN = /^[a-z0-9._-]+$/u;

function requireTrimmed(value, label, maxLength = 200) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    throw new Error(`缺少${label}`);
  }
  if (text.length > maxLength) {
    throw new Error(`${label}不能超过 ${maxLength} 个字符`);
  }
  return text;
}

function normalizeOptionalNumber(value, label) {
  if (value === null || value === "" || value === undefined) {
    return null;
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) {
    throw new Error(`${label} 必须是非负整数或留空`);
  }
  return number;
}

export function createAdminService({
  accountStore,
  adminStore,
  modelConfigStore,
  usageStore,
  quotaStore,
  clientStore,
  secretCipher,
  feedbackStore,
  pluginMarketplace,
  objectStorage,
  pluginPackageStore,
}) {
  const quotaService = createQuotaService({ adminStore, quotaStore, usageStore });
  const audit = (
    actorId,
    action,
    { targetType = null, targetId = null, detail = null, ip = null } = {},
  ) => adminStore.insertAuditLog({ actorId, action, targetType, targetId, detail, ip });

  const findRolesByIds = async (roleIds) => {
    const roles = await adminStore.listRoles();
    const known = new Map(roles.map((role) => [role.id, role]));
    const normalized = [...new Set((roleIds ?? []).filter((id) => typeof id === "string" && id))];
    for (const id of normalized) {
      if (!known.has(id)) {
        throw new Error("包含不存在的角色");
      }
    }
    return normalized;
  };

  const clientOperations = createAdminClientOperations({ clientStore, audit });
  const clientPackageOperations = createAdminClientPackageOperations({
    adminStore,
    objectStorage,
    audit,
  });
  const clientUpdateOperations = createAdminClientUpdateOperations({
    adminStore,
    objectStorage,
    audit,
  });
  const feedbackOperations = createAdminFeedbackOperations({
    feedbackStore,
    adminStore,
    audit,
  });
  const pluginMarketplaceOperations = createAdminPluginMarketplaceOperations({
    settings: pluginMarketplace,
    objectStorage,
    pluginPackageStore,
    audit,
  });
  const deploymentLinkOperations = createAdminDeploymentLinkOperations({ adminStore, audit });

  const service = {
    ...clientOperations,
    ...clientPackageOperations,
    ...clientUpdateOperations,
    ...feedbackOperations,
    ...pluginMarketplaceOperations,
    ...deploymentLinkOperations,
    async verifyAdminCredentials(username, password, { ip } = {}) {
      const normalized = normalizeUsername(username);
      const account = normalized ? await accountStore.findByUsername(normalized) : null;
      const matches = await verifyPassword(typeof password === "string" ? password : "", account);
      if (!account || !matches) {
        await audit(null, "admin.login.failed", {
          targetType: "account",
          detail: { username: normalized },
          ip,
        });
        return null;
      }
      const access = await adminStore.getAccountAccess(account.id);
      if (!hasPermission(access, "admin.dashboard.read")) {
        await audit(account.id, "admin.login.denied", {
          targetType: "account",
          targetId: account.id,
          detail: { username: account.username },
          ip,
        });
        return null;
      }
      await accountStore.markLogin(account.id);
      await audit(account.id, "admin.login", {
        targetType: "account",
        targetId: account.id,
        ip,
      });
      return { account, access };
    },

    async getDashboard() {
      return collectDashboardData({ adminStore, usageStore });
    },

    async getNavCounts() {
      const [counts, feedbackCounts] = await Promise.all([
        adminStore.getDashboardCounts(),
        feedbackOperations.getFeedbackCounts().catch(() => ({ open: 0 })),
      ]);
      return {
        users: counts.accounts,
        roles: counts.roles,
        organizations: counts.organizations,
        modelConfigs: counts.modelConfigs,
        feedback: feedbackCounts.open ?? 0,
      };
    },

    async listUsers({ search = "", roleId = "", status = "", limit = 50, offset = 0 } = {}) {
      const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
      const safeOffset = Math.max(Number(offset) || 0, 0);
      const normalizedSearch = String(search ?? "").trim();
      const normalizedRoleId = String(roleId ?? "").trim();
      const normalizedStatus = status === "active" || status === "disabled" ? status : "";
      const timeZone = resolveAdminTimeZone();
      const today = formatDateInTimeZone(new Date(), timeZone);
      const weekAgo = shiftDate(today, -6);
      const [items, total, usageRows] = await Promise.all([
        adminStore.listUsers({
          search: normalizedSearch,
          roleId: normalizedRoleId,
          status: normalizedStatus,
          limit: safeLimit,
          offset: safeOffset,
        }),
        adminStore.countUsers({
          search: normalizedSearch,
          roleId: normalizedRoleId,
          status: normalizedStatus,
        }),
        usageStore.byUser({ from: weekAgo, to: today, timeZone }, 500),
      ]);
      // 用户列表展示近 7 天 token；只对有上报记录的账号补值，避免额外逐行查询。
      const usageByAccount = new Map(usageRows.map((row) => [row.accountId, row.totalTokens]));
      return {
        items: items.map((item) => ({ ...item, usage7d: usageByAccount.get(item.id) ?? 0 })),
        total,
        limit: safeLimit,
        offset: safeOffset,
      };
    },

    async getUserDetail(id) {
      const user = await adminStore.getUser(id);
      if (!user) {
        return null;
      }
      const [effective, usage, access] = await Promise.all([
        service.getUserEffectiveConfig(id),
        usageStore.summary({ accountId: id }),
        adminStore.getAccountAccess(id),
      ]);
      const quota = await quotaService.getUserQuota({ user, roles: access.roles });
      return { user, effective, usage, quota };
    },

    async setOrganizationQuota(id, input, actor, ip) {
      const saved = await quotaService.setOrganizationQuota(id, input);
      await audit(actor?.id ?? null, "organization.quota.update", {
        targetType: "organization",
        targetId: id,
        detail: input,
        ip,
      });
      return saved;
    },

    async setAccountQuota(id, input, actor, ip) {
      const saved = await quotaService.setAccountQuota(id, input);
      await audit(actor?.id ?? null, "user.quota.update", {
        targetType: "account",
        targetId: id,
        detail: input,
        ip,
      });
      return saved;
    },

    async createUser({ username, displayName, email, password, roleIds }, actor, ip) {
      const normalizedRoleIds = await findRolesByIds(roleIds);
      let account;
      try {
        account = await accountStore.createAccount({
          username,
          displayName,
          email,
          password,
          createdBy: actor?.id ?? null,
        });
      } catch (error) {
        if (error instanceof AccountAlreadyExistsError) {
          throw new Error("用户名已存在");
        }
        throw error;
      }
      if (normalizedRoleIds.length > 0) {
        await adminStore.setUserRoles(account.id, normalizedRoleIds);
      }
      await audit(actor?.id ?? null, "user.create", {
        targetType: "account",
        targetId: account.id,
        detail: { username: account.username, roleIds: normalizedRoleIds },
        ip,
      });
      return adminStore.getUser(account.id);
    },

    async updateUser(id, { displayName, email, roleIds }, actor, ip) {
      const existing = await adminStore.getUser(id);
      if (!existing) {
        throw new AccountNotFoundError(id);
      }
      let normalizedRoleIds = null;
      if (Array.isArray(roleIds)) {
        normalizedRoleIds = await findRolesByIds(roleIds);
      }
      const updated = await adminStore.updateUser(id, {
        displayName:
          displayName === undefined ? undefined : requireTrimmed(displayName, "显示名", 80),
        email,
      });
      if (normalizedRoleIds) {
        await adminStore.setUserRoles(id, normalizedRoleIds);
      }
      await audit(actor?.id ?? null, "user.update", {
        targetType: "account",
        targetId: id,
        detail: {
          username: existing.username,
          roleIds: normalizedRoleIds ?? undefined,
        },
        ip,
      });
      return normalizedRoleIds ? adminStore.getUser(id) : updated;
    },

    async resetUserPassword(id, password, actor, ip) {
      const user = await adminStore.getUser(id);
      if (!user) {
        throw new AccountNotFoundError(id);
      }
      await accountStore.updatePasswordById(id, password);
      await adminStore.revokeGatewayTokens(id);
      await adminStore.deleteAdminSessionsForAccount(id);
      await audit(actor?.id ?? null, "user.reset_password", {
        targetType: "account",
        targetId: id,
        detail: { username: user.username },
        ip,
      });
      return true;
    },

    async setUserDisabled(id, disabled, actor, ip) {
      const user = await adminStore.getUser(id);
      if (!user) {
        throw new AccountNotFoundError(id);
      }
      await accountStore.setDisabledById(id, disabled);
      if (disabled) {
        await adminStore.revokeGatewayTokens(id);
        await adminStore.deleteAdminSessionsForAccount(id);
      }
      await audit(actor?.id ?? null, disabled ? "user.disable" : "user.enable", {
        targetType: "account",
        targetId: id,
        detail: { username: user.username },
        ip,
      });
      return adminStore.getUser(id);
    },

    async revokeUserSessions(id, actor, ip) {
      const user = await adminStore.getUser(id);
      if (!user) {
        throw new AccountNotFoundError(id);
      }
      await accountStore.bumpTokenVersion(id);
      await adminStore.revokeGatewayTokens(id);
      await adminStore.deleteAdminSessionsForAccount(id);
      await audit(actor?.id ?? null, "session.revoke", {
        targetType: "account",
        targetId: id,
        detail: { username: user.username },
        ip,
      });
      return true;
    },

    async revokeUserGatewayTokens(id, actor, ip) {
      const count = await adminStore.revokeGatewayTokens(id);
      await audit(actor?.id ?? null, "gateway.tokens.revoke", {
        targetType: "account",
        targetId: id,
        detail: { revoked: count },
        ip,
      });
      return count;
    },

    async getUserEffectiveConfig(id) {
      const user = await adminStore.getUser(id);
      if (!user) {
        return null;
      }
      const access = await adminStore.getAccountAccess(id);
      const effective = await modelConfigStore.resolveEffectiveConfig({
        accountId: id,
        roleIds: access.roles.map((role) => role.id),
        organizationIds: access.organizations.map((organization) => organization.id),
      });
      return {
        user: {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          disabled: user.disabled,
        },
        roles: access.roles,
        organizations: access.organizations,
        effective,
      };
    },

    async listRoles() {
      return {
        roles: await adminStore.listRoles(),
        permissions: await adminStore.listPermissions(),
      };
    },
    async createRole({ roleKey, name, description }, actor, ip) {
      const key = requireTrimmed(roleKey, "角色标识", 64).toLowerCase();
      if (!ROLE_KEY_PATTERN.test(key)) {
        throw new Error("角色标识只能包含小写字母、数字、点、下划线和短横线");
      }
      let role;
      try {
        role = await adminStore.createRole({
          roleKey: key,
          name: requireTrimmed(name, "角色名称", 80),
          description,
        });
      } catch (error) {
        if (error?.code === "23505") {
          throw new Error("角色标识已存在");
        }
        throw error;
      }
      await audit(actor?.id ?? null, "role.create", {
        targetType: "role",
        targetId: role.id,
        detail: { roleKey: key },
        ip,
      });
      return role;
    },
    async updateRole(id, { name, description }, actor, ip) {
      const role = await adminStore.getRole(id);
      if (!role) {
        throw new Error("角色不存在");
      }
      if (role.isSystem) {
        throw new Error("系统角色不能修改名称");
      }
      const updated = await adminStore.updateRole(id, {
        name: requireTrimmed(name, "角色名称", 80),
        description,
      });
      await audit(actor?.id ?? null, "role.update", { targetType: "role", targetId: id, ip });
      return updated;
    },
    async deleteRole(id, actor, ip) {
      const deleted = await adminStore.deleteRole(id);
      if (deleted) {
        await audit(actor?.id ?? null, "role.delete", { targetType: "role", targetId: id, ip });
      }
      return deleted;
    },
    async setRolePermissions(id, permissionKeys, actor, ip) {
      const role = await adminStore.getRole(id);
      if (!role) {
        throw new Error("角色不存在");
      }
      if (role.roleKey === "admin") {
        throw new Error("管理员角色固定拥有全部权限");
      }
      const updated = await adminStore.setRolePermissions(id, permissionKeys ?? []);
      await audit(actor?.id ?? null, "role.permissions.update", {
        targetType: "role",
        targetId: id,
        detail: { permissions: updated.permissions },
        ip,
      });
      return updated;
    },
    async setRoleQuotas(id, { rpmLimit, dailyTokenLimit }, actor, ip) {
      const updated = await adminStore.setRoleQuotas(id, {
        rpmLimit: normalizeOptionalNumber(rpmLimit, "RPM 限额"),
        dailyTokenLimit: normalizeOptionalNumber(dailyTokenLimit, "日 token 限额"),
      });
      if (!updated) {
        throw new Error("角色不存在");
      }
      await audit(actor?.id ?? null, "role.quotas.update", {
        targetType: "role",
        targetId: id,
        detail: { rpmLimit: updated.rpmLimit, dailyTokenLimit: updated.dailyTokenLimit },
        ip,
      });
      return updated;
    },

    async listOrganizations() {
      return adminStore.listOrganizations();
    },
    async getOrganizationDetail(id) {
      const organization = await adminStore.getOrganization(id);
      if (!organization) {
        return null;
      }
      const {
        quota,
        memberQuotas,
        usage: quotaUsage,
      } = await quotaService.getOrganizationQuota(organization);
      return { ...organization, quota, memberQuotas, quotaUsage };
    },
    async createOrganization({ name, description, parentId }, actor, ip) {
      let organization;
      try {
        organization = await adminStore.createOrganization({
          name: requireTrimmed(name, "组织名称", 120),
          description,
          parentId: parentId || null,
        });
      } catch (error) {
        if (error?.code === "23505") {
          throw new Error("组织名称已存在");
        }
        throw error;
      }
      await audit(actor?.id ?? null, "organization.create", {
        targetType: "organization",
        targetId: organization.id,
        detail: { name: organization.name },
        ip,
      });
      return organization;
    },
    async updateOrganization(id, { name, description, parentId }, actor, ip) {
      if (parentId && parentId === id) {
        throw new Error("组织不能把自己设为上级");
      }
      const updated = await adminStore.updateOrganization(id, {
        name: requireTrimmed(name, "组织名称", 120),
        description,
        parentId: parentId || null,
      });
      if (!updated) {
        throw new Error("组织不存在");
      }
      await audit(actor?.id ?? null, "organization.update", {
        targetType: "organization",
        targetId: id,
        ip,
      });
      return updated;
    },
    async deleteOrganization(id, actor, ip) {
      const deleted = await adminStore.deleteOrganization(id);
      if (deleted) {
        // 组织额度只属于该组织；成员个人额度保留，避免删除组织时丢失个人配置。
        await quotaStore.deleteQuota("organization", id);
        await audit(actor?.id ?? null, "organization.delete", {
          targetType: "organization",
          targetId: id,
          ip,
        });
      }
      return deleted;
    },
    async setOrganizationMembers(id, members, actor, ip) {
      const organization = await adminStore.getOrganization(id);
      if (!organization) {
        throw new Error("组织不存在");
      }
      const normalized = (members ?? []).map((member) => ({
        accountId: String(member.accountId ?? ""),
        isPrimary: member.isPrimary === true,
      }));
      const updated = await adminStore.setOrganizationMembers(id, normalized);
      await audit(actor?.id ?? null, "organization.members.update", {
        targetType: "organization",
        targetId: id,
        detail: { memberCount: normalized.length },
        ip,
      });
      return updated;
    },
    async addOrganizationMembers(id, accountIds, actor, ip) {
      const organization = await adminStore.getOrganization(id);
      if (!organization) {
        throw new Error("组织不存在");
      }
      const ids = [
        ...new Set((accountIds ?? []).map((value) => String(value).trim()).filter(Boolean)),
      ];
      if (ids.length === 0) {
        throw new Error("请选择要添加的成员");
      }
      const updated = await adminStore.addOrganizationMembers(id, ids);
      await audit(actor?.id ?? null, "organization.members.add", {
        targetType: "organization",
        targetId: id,
        detail: { accountIds: ids },
        ip,
      });
      return updated;
    },
    async removeOrganizationMember(id, accountId, actor, ip) {
      const organization = await adminStore.getOrganization(id);
      if (!organization) {
        throw new Error("组织不存在");
      }
      const updated = await adminStore.removeOrganizationMember(id, accountId);
      await audit(actor?.id ?? null, "organization.members.remove", {
        targetType: "organization",
        targetId: id,
        detail: { accountId },
        ip,
      });
      return updated;
    },
    async setPrimaryOrganization(id, accountId, actor, ip) {
      const organization = await adminStore.getOrganization(id);
      if (!organization) {
        throw new Error("组织不存在");
      }
      const updated = await adminStore.setPrimaryOrganization(id, accountId);
      await audit(actor?.id ?? null, "organization.members.primary", {
        targetType: "organization",
        targetId: id,
        detail: { accountId },
        ip,
      });
      return updated;
    },
    async removeRoleMember(roleId, accountId, actor, ip) {
      const role = await adminStore.getRole(roleId);
      if (!role) {
        throw new Error("角色不存在");
      }
      if (role.roleKey === "admin") {
        throw new Error("管理员角色成员不能在这里移除");
      }
      const user = await adminStore.removeUserRole(accountId, roleId);
      await audit(actor?.id ?? null, "role.members.remove", {
        targetType: "role",
        targetId: roleId,
        detail: { accountId },
        ip,
      });
      return user;
    },

    async listModelConfigs() {
      const configs = await modelConfigStore.listConfigs();
      const secrets = await modelConfigStore.listProviderSecrets();
      const hints = new Map(secrets.map((secret) => [secret.providerId, secret.hint]));
      return configs.map((config) => ({
        ...config,
        providers: (config.configJson.providers ?? []).map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          enabled: provider.enabled !== false,
          modelCount: (provider.models ?? []).length,
          secretHint: hints.get(provider.providerId) ?? null,
        })),
      }));
    },
    async getModelConfigDetail(id) {
      const config = await modelConfigStore.getConfig(id);
      if (!config) {
        return null;
      }
      const [revisions, assignments, secrets] = await Promise.all([
        modelConfigStore.listRevisions(id),
        modelConfigStore.listAssignments(id),
        modelConfigStore.listProviderSecrets(),
      ]);
      const hints = new Map(secrets.map((secret) => [secret.providerId, secret.hint]));
      return {
        config,
        revisions,
        assignments,
        secrets: (config.configJson.providers ?? []).map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          hint: hints.get(provider.providerId) ?? null,
        })),
      };
    },
    async createModelConfig({ name, config }, actor, ip) {
      const normalized = validateModelConfig(config);
      const created = await modelConfigStore.createConfig({
        name: requireTrimmed(name, "配置名称", 120),
        configJson: normalized,
        createdBy: actor?.id ?? null,
      });
      await audit(actor?.id ?? null, "model_config.create", {
        targetType: "model_config",
        targetId: created.id,
        detail: { name: created.name },
        ip,
      });
      return created;
    },
    async updateModelConfig(id, { name, config }, actor, ip) {
      const normalized = config === undefined ? undefined : validateModelConfig(config);
      const updated = await modelConfigStore.updateConfig(id, {
        name: name === undefined ? undefined : requireTrimmed(name, "配置名称", 120),
        configJson: normalized,
      });
      if (!updated) {
        throw new Error("模型配置不存在");
      }
      await audit(actor?.id ?? null, "model_config.update", {
        targetType: "model_config",
        targetId: id,
        detail: { status: updated.status, revision: updated.revision },
        ip,
      });
      return updated;
    },
    async publishModelConfig(id, actor, ip) {
      const published = await modelConfigStore.publishConfig(id, actor?.id ?? null);
      if (!published) {
        throw new Error("模型配置不存在");
      }
      await audit(actor?.id ?? null, "model_config.publish", {
        targetType: "model_config",
        targetId: id,
        detail: { revision: published.revision },
        ip,
      });
      return published;
    },
    async archiveModelConfig(id, actor, ip) {
      const archived = await modelConfigStore.archiveConfig(id, actor?.id ?? null);
      if (!archived) {
        throw new Error("模型配置不存在");
      }
      await audit(actor?.id ?? null, "model_config.archive", {
        targetType: "model_config",
        targetId: id,
        ip,
      });
      return true;
    },
    async rollbackModelConfig(id, revision, actor, ip) {
      const targetRevision = Number(revision);
      if (!Number.isInteger(targetRevision) || targetRevision < 1) {
        throw new Error("缺少有效的 revision");
      }
      const rolled = await modelConfigStore.rollbackConfig(id, targetRevision, actor?.id ?? null);
      if (!rolled) {
        throw new Error("目标版本不存在");
      }
      await audit(actor?.id ?? null, "model_config.rollback", {
        targetType: "model_config",
        targetId: id,
        detail: { fromRevision: revision, toRevision: rolled.revision },
        ip,
      });
      return rolled;
    },
    async setModelProviderSecret(configId, providerId, secret, actor, ip) {
      const config = await modelConfigStore.getConfig(configId);
      if (!config) {
        throw new Error("模型配置不存在");
      }
      const provider = (config.configJson.providers ?? []).find(
        (item) => item.providerId === providerId,
      );
      if (!provider) {
        throw new Error("配置中不存在该供应商");
      }
      const normalizedSecret = requireTrimmed(secret, "上游 Key", 4096);
      const ciphertext = secretCipher.encrypt(normalizedSecret);
      const saved = await modelConfigStore.setProviderSecret({
        providerId,
        ciphertext,
        hint: formatSecretHint(normalizedSecret),
      });
      await audit(actor?.id ?? null, "model_secret.write", {
        targetType: "model_provider",
        targetId: providerId,
        detail: { configId, hint: saved.hint },
        ip,
      });
      return saved;
    },
    async createModelAssignment(configId, { targetType, targetId, priority }, actor, ip) {
      const assignment = await modelConfigStore.createAssignment({
        configId,
        targetType,
        targetId,
        priority: Number(priority) || 0,
        createdBy: actor?.id ?? null,
      });
      await audit(actor?.id ?? null, "model_config.assign", {
        targetType: "model_config",
        targetId: configId,
        detail: {
          assignmentId: assignment.id,
          targetType: assignment.targetType,
          targetId: assignment.targetId,
        },
        ip,
      });
      return assignment;
    },
    async revokeModelAssignment(id, actor, ip) {
      const revoked = await modelConfigStore.revokeAssignment(id, actor?.id ?? null);
      if (revoked) {
        await audit(actor?.id ?? null, "model_config.revoke", {
          targetType: "model_config_assignment",
          targetId: id,
          ip,
        });
      }
      return revoked;
    },
    async listActiveAssignments() {
      return modelConfigStore.listActiveAssignments();
    },

    async getUsageReport(filters, options) {
      return collectUsageReport({ adminStore, usageStore, filters, options });
    },
    async exportUsage(filters) {
      return usageStore.exportRows(normalizeUsageFilters(filters));
    },

    async listAudit({ limit = 50, offset = 0 } = {}) {
      const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
      const safeOffset = Math.max(Number(offset) || 0, 0);
      return adminStore.listAuditLogs({ limit: safeLimit, offset: safeOffset });
    },
    async countAudit() {
      return adminStore.countAuditLogs();
    },
    async getRetention() {
      return adminStore.getRetentionDays();
    },
    async setRetention({ audit: auditDaysInput, usage: usageDaysInput }, actor, ip) {
      const auditDays = Number(auditDaysInput);
      const usageDays = Number(usageDaysInput);
      for (const [label, value] of [
        ["审计保留天数", auditDays],
        ["用量保留天数", usageDays],
      ]) {
        if (!Number.isInteger(value) || value < 1 || value > 3650) {
          throw new Error(`${label} 必须是 1-3650 的整数`);
        }
      }
      const saved = await adminStore.setRetentionDays({ audit: auditDays, usage: usageDays });
      await audit(actor?.id ?? null, "settings.retention.update", { detail: saved, ip });
      return saved;
    },
    async purgeExpiredData() {
      const retention = await adminStore.getRetentionDays();
      await adminStore.purgeExpiredAuth();
      await adminStore.purgeAuditLogs(retention.audit);
      await usageStore.purgeUsage(retention.usage);
      return retention;
    },
  };

  return service;
}
