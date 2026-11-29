/* eslint-disable max-lines -- 管理端存储按同一连接池聚合账号、RBAC、审计与设置；拆分会增加跨模块事务与初始化耦合。 */
/**
 * PostgreSQL 管理存储：管理员会话、RBAC、用户、组织、网关 token、审计与设置。
 * 表结构见 schema.sql（schema v2）。模型配置与用量分别见 model-config-store / usage-store。
 */
import { AccountNotFoundError } from "./errors.mjs";
import { createId } from "./ids.mjs";

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : value ? String(value) : null;
}

function mapSessionRow(row) {
  return {
    id: row.id,
    accountId: row.account_id,
    tokenHash: row.token_hash,
    csrfToken: row.csrf_token,
    userAgent: row.user_agent,
    ip: row.ip,
    createdAt: toIsoString(row.created_at),
    lastSeenAt: toIsoString(row.last_seen_at),
    expiresAt: toIsoString(row.expires_at),
    account: row.username
      ? {
          id: row.account_id,
          username: row.username,
          displayName: row.display_name,
          disabled: row.disabled === true,
        }
      : null,
  };
}

function mapUserRow(row) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email,
    disabled: row.disabled === true,
    tokenVersion: Number(row.token_version ?? 0),
    lastLoginAt: toIsoString(row.last_login_at),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    roles: Array.isArray(row.roles) ? row.roles : [],
    organizations: Array.isArray(row.organizations) ? row.organizations : [],
  };
}

function mapRoleRow(row) {
  return {
    id: row.id,
    roleKey: row.role_key,
    name: row.name,
    description: row.description,
    isSystem: row.is_system === true,
    rpmLimit: row.rpm_limit == null ? null : Number(row.rpm_limit),
    dailyTokenLimit: row.daily_token_limit == null ? null : Number(row.daily_token_limit),
    userCount: row.user_count == null ? 0 : Number(row.user_count),
    permissions: Array.isArray(row.permissions) ? row.permissions : [],
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapOrganizationRow(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    parentId: row.parent_id,
    memberCount: row.member_count == null ? 0 : Number(row.member_count),
    childCount: row.child_count == null ? 0 : Number(row.child_count),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

export function hasPermission(access, permission) {
  if (!access) {
    return false;
  }
  if (access.isAdmin) {
    return true;
  }
  return Array.isArray(access.permissions) && access.permissions.includes(permission);
}

export function createPostgresAdminStore({ pool }) {
  if (!pool) {
    throw new Error("createPostgresAdminStore 需要共享的 PostgreSQL pool");
  }

  const setSetting = async (key, value) => {
    await pool.query(
      `INSERT INTO admin_settings (key, value, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
    return value;
  };

  return {
    async createAdminSession({ accountId, tokenHash, csrfToken, userAgent, ip, ttlMs }) {
      const id = createId("sess");
      const result = await pool.query(
        `INSERT INTO admin_sessions
          (id, account_id, token_hash, csrf_token, user_agent, ip, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + ($7::bigint * interval '1 millisecond'))
         RETURNING *`,
        [id, accountId, tokenHash, csrfToken, userAgent ?? null, ip ?? null, ttlMs],
      );
      return mapSessionRow(result.rows[0]);
    },
    async findAdminSession(tokenHash, nowMs = Date.now()) {
      const result = await pool.query(
        `SELECT s.*, a.username, a.display_name, a.disabled
         FROM admin_sessions s JOIN accounts a ON a.id = s.account_id
         WHERE s.token_hash = $1 AND s.expires_at > $2`,
        [tokenHash, new Date(nowMs)],
      );
      return result.rows[0] ? mapSessionRow(result.rows[0]) : null;
    },
    async touchAdminSession(id, lastSeenAt, expiresAt) {
      await pool.query(
        `UPDATE admin_sessions SET last_seen_at = $2, expires_at = $3 WHERE id = $1`,
        [id, lastSeenAt, expiresAt],
      );
    },
    async deleteAdminSession(id) {
      await pool.query(`DELETE FROM admin_sessions WHERE id = $1`, [id]);
    },
    async deleteAdminSessionsForAccount(accountId) {
      await pool.query(`DELETE FROM admin_sessions WHERE account_id = $1`, [accountId]);
    },

    async listPermissions() {
      const result = await pool.query(
        `SELECT permission_key, description FROM permissions ORDER BY permission_key`,
      );
      return result.rows.map((row) => ({
        key: row.permission_key,
        description: row.description,
      }));
    },
    async listRoles() {
      const result = await pool.query(
        `SELECT r.*,
                (SELECT count(*)::int FROM user_roles ur WHERE ur.role_id = r.id) AS user_count,
                COALESCE((SELECT array_agg(rp.permission_key ORDER BY rp.permission_key)
                          FROM role_permissions rp WHERE rp.role_id = r.id), '{}') AS permissions
         FROM roles r ORDER BY r.is_system DESC, r.role_key ASC`,
      );
      return result.rows.map(mapRoleRow);
    },
    async getRole(id) {
      const result = await pool.query(
        `SELECT r.*,
                (SELECT count(*)::int FROM user_roles ur WHERE ur.role_id = r.id) AS user_count,
                COALESCE((SELECT array_agg(rp.permission_key ORDER BY rp.permission_key)
                          FROM role_permissions rp WHERE rp.role_id = r.id), '{}') AS permissions
         FROM roles r WHERE r.id = $1`,
        [id],
      );
      return result.rows[0] ? mapRoleRow(result.rows[0]) : null;
    },
    async createRole({ roleKey, name, description }) {
      const result = await pool.query(
        `INSERT INTO roles (id, role_key, name, description, is_system)
         VALUES ($1, $2, $3, $4, FALSE)
         RETURNING *`,
        [createId("role"), roleKey, name, description ?? null],
      );
      return mapRoleRow(result.rows[0]);
    },
    async updateRole(id, { name, description }) {
      const result = await pool.query(
        `UPDATE roles SET name = $2, description = $3, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, name, description ?? null],
      );
      return result.rows[0] ? mapRoleRow(result.rows[0]) : null;
    },
    async deleteRole(id) {
      const role = await this.getRole(id);
      if (!role) {
        return false;
      }
      if (role.isSystem) {
        throw new Error("系统角色不能删除");
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE model_config_assignments
           SET revoked_at = now()
           WHERE target_type = 'role' AND target_id = $1 AND revoked_at IS NULL`,
          [id],
        );
        await client.query(`DELETE FROM roles WHERE id = $1`, [id]);
        await client.query("COMMIT");
        return true;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async setRolePermissions(roleId, permissionKeys) {
      const keys = [...new Set(permissionKeys.filter((key) => typeof key === "string" && key))];
      const known = await pool.query(
        `SELECT permission_key FROM permissions WHERE permission_key = ANY($1::text[])`,
        [keys],
      );
      const knownKeys = known.rows.map((row) => row.permission_key);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`DELETE FROM role_permissions WHERE role_id = $1`, [roleId]);
        for (const key of knownKeys) {
          await client.query(
            `INSERT INTO role_permissions (role_id, permission_key) VALUES ($1, $2)
             ON CONFLICT DO NOTHING`,
            [roleId, key],
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getRole(roleId);
    },
    async setRoleQuotas(roleId, { rpmLimit, dailyTokenLimit }) {
      const result = await pool.query(
        `UPDATE roles SET rpm_limit = $2, daily_token_limit = $3, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [roleId, rpmLimit, dailyTokenLimit],
      );
      return result.rows[0] ? mapRoleRow(result.rows[0]) : null;
    },
    async getAccountAccess(accountId) {
      const rolesResult = await pool.query(
        `SELECT r.id, r.role_key, r.name, r.is_system, r.rpm_limit, r.daily_token_limit
         FROM user_roles ur JOIN roles r ON r.id = ur.role_id
         WHERE ur.user_id = $1 ORDER BY r.role_key ASC`,
        [accountId],
      );
      const permissionsResult = await pool.query(
        `SELECT DISTINCT rp.permission_key
         FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id
         WHERE ur.user_id = $1 ORDER BY rp.permission_key ASC`,
        [accountId],
      );
      const organizations = await this.listAccountOrganizations(accountId);
      const roles = rolesResult.rows.map((row) => ({
        id: row.id,
        roleKey: row.role_key,
        name: row.name,
        isSystem: row.is_system === true,
        rpmLimit: row.rpm_limit == null ? null : Number(row.rpm_limit),
        dailyTokenLimit: row.daily_token_limit == null ? null : Number(row.daily_token_limit),
      }));
      return {
        roles,
        permissions: permissionsResult.rows.map((row) => row.permission_key),
        isAdmin: roles.some((role) => role.roleKey === "admin"),
        organizations,
        primaryOrganizationId:
          organizations.find((organization) => organization.isPrimary)?.id ?? null,
      };
    },

    async listUsers({ search = "", roleId = "", status = "", limit = 50, offset = 0 } = {}) {
      const disabled = status === "disabled" ? true : status === "active" ? false : null;
      const result = await pool.query(
        `SELECT a.id, a.username, a.display_name, a.email, a.disabled, a.token_version,
                a.last_login_at, a.created_at, a.updated_at,
                COALESCE(json_agg(json_build_object('id', r.id, 'roleKey', r.role_key, 'name', r.name)
                                  ORDER BY r.role_key) FILTER (WHERE r.id IS NOT NULL), '[]') AS roles,
                COALESCE((SELECT json_agg(json_build_object('id', o.id, 'name', o.name, 'isPrimary', ao.is_primary)
                                          ORDER BY o.name)
                          FROM account_organizations ao
                          JOIN organizations o ON o.id = ao.organization_id
                          WHERE ao.account_id = a.id), '[]') AS organizations
         FROM accounts a
         LEFT JOIN user_roles ur ON ur.user_id = a.id
         LEFT JOIN roles r ON r.id = ur.role_id
         WHERE ($1 = '' OR a.username ILIKE '%' || $1 || '%' OR a.display_name ILIKE '%' || $1 || '%')
           AND ($2 = '' OR EXISTS (
             SELECT 1 FROM user_roles ur2 WHERE ur2.user_id = a.id AND ur2.role_id = $2
           ))
           AND ($3::boolean IS NULL OR a.disabled = $3)
         GROUP BY a.id
         ORDER BY a.created_at ASC
         LIMIT $4 OFFSET $5`,
        [search, roleId, disabled, limit, offset],
      );
      return result.rows.map(mapUserRow);
    },
    async countUsers({ search = "", roleId = "", status = "" } = {}) {
      const disabled = status === "disabled" ? true : status === "active" ? false : null;
      const result = await pool.query(
        `SELECT count(*)::int AS count FROM accounts a
         WHERE ($1 = '' OR a.username ILIKE '%' || $1 || '%' OR a.display_name ILIKE '%' || $1 || '%')
           AND ($2 = '' OR EXISTS (
             SELECT 1 FROM user_roles ur2 WHERE ur2.user_id = a.id AND ur2.role_id = $2
           ))
           AND ($3::boolean IS NULL OR a.disabled = $3)`,
        [search, roleId, disabled],
      );
      return Number(result.rows[0]?.count ?? 0);
    },
    async getUser(id) {
      const result = await pool.query(
        `SELECT a.id, a.username, a.display_name, a.email, a.disabled, a.token_version,
                a.last_login_at, a.created_at, a.updated_at,
                COALESCE(json_agg(json_build_object('id', r.id, 'roleKey', r.role_key, 'name', r.name)
                                  ORDER BY r.role_key) FILTER (WHERE r.id IS NOT NULL), '[]') AS roles
         FROM accounts a
         LEFT JOIN user_roles ur ON ur.user_id = a.id
         LEFT JOIN roles r ON r.id = ur.role_id
         WHERE a.id = $1
         GROUP BY a.id`,
        [id],
      );
      if (!result.rows[0]) {
        return null;
      }
      return {
        ...mapUserRow(result.rows[0]),
        organizations: await this.listAccountOrganizations(id),
      };
    },
    async updateUser(id, { displayName, email }) {
      const fields = [];
      const values = [];
      if (displayName !== undefined) {
        values.push(displayName);
        fields.push(`display_name = $${values.length}`);
      }
      if (email !== undefined) {
        values.push(email || null);
        fields.push(`email = $${values.length}`);
      }
      if (fields.length === 0) {
        return this.getUser(id);
      }
      values.push(id);
      const result = await pool.query(
        `UPDATE accounts SET ${fields.join(", ")}, updated_at = now()
         WHERE id = $${values.length} RETURNING id`,
        values,
      );
      if (!result.rows[0]) {
        throw new AccountNotFoundError(id);
      }
      return this.getUser(id);
    },
    async setUserRoles(userId, roleIds) {
      const ids = [...new Set(roleIds.filter((id) => typeof id === "string" && id))];
      if (ids.length > 0) {
        const known = await pool.query(`SELECT id FROM roles WHERE id = ANY($1::text[])`, [ids]);
        if (known.rowCount !== ids.length) {
          throw new Error("包含不存在的角色");
        }
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`DELETE FROM user_roles WHERE user_id = $1`, [userId]);
        for (const roleId of ids) {
          await client.query(
            `INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [userId, roleId],
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getUser(userId);
    },
    async removeUserRole(userId, roleId) {
      await pool.query(`DELETE FROM user_roles WHERE user_id = $1 AND role_id = $2`, [
        userId,
        roleId,
      ]);
      return this.getUser(userId);
    },

    async listOrganizations() {
      const result = await pool.query(
        `SELECT o.*,
                (SELECT count(*)::int FROM account_organizations ao
                 WHERE ao.organization_id = o.id) AS member_count,
                (SELECT count(*)::int FROM organizations c WHERE c.parent_id = o.id) AS child_count
         FROM organizations o ORDER BY o.name ASC`,
      );
      return result.rows.map(mapOrganizationRow);
    },
    async getOrganization(id) {
      const result = await pool.query(
        `SELECT o.*,
                (SELECT count(*)::int FROM account_organizations ao
                 WHERE ao.organization_id = o.id) AS member_count,
                (SELECT count(*)::int FROM organizations c WHERE c.parent_id = o.id) AS child_count
         FROM organizations o WHERE o.id = $1`,
        [id],
      );
      if (!result.rows[0]) {
        return null;
      }
      const members = await pool.query(
        `SELECT ao.account_id, ao.is_primary, a.username, a.display_name
         FROM account_organizations ao JOIN accounts a ON a.id = ao.account_id
         WHERE ao.organization_id = $1 ORDER BY a.username ASC`,
        [id],
      );
      return {
        ...mapOrganizationRow(result.rows[0]),
        members: members.rows.map((row) => ({
          accountId: row.account_id,
          username: row.username,
          displayName: row.display_name,
          isPrimary: row.is_primary === true,
        })),
      };
    },
    async createOrganization({ name, description, parentId }) {
      const result = await pool.query(
        `INSERT INTO organizations (id, name, description, parent_id)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [createId("org"), name, description ?? null, parentId ?? null],
      );
      return mapOrganizationRow(result.rows[0]);
    },
    async updateOrganization(id, { name, description, parentId }) {
      const result = await pool.query(
        `UPDATE organizations
         SET name = $2, description = $3, parent_id = $4, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, name, description ?? null, parentId ?? null],
      );
      return result.rows[0] ? mapOrganizationRow(result.rows[0]) : null;
    },
    async deleteOrganization(id) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE model_config_assignments
           SET revoked_at = now()
           WHERE target_type = 'organization' AND target_id = $1 AND revoked_at IS NULL`,
          [id],
        );
        const result = await client.query(`DELETE FROM organizations WHERE id = $1`, [id]);
        await client.query("COMMIT");
        return result.rowCount > 0;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async setOrganizationMembers(organizationId, members) {
      const normalized = members
        .filter((member) => member && typeof member.accountId === "string" && member.accountId)
        .map((member) => ({ accountId: member.accountId, isPrimary: member.isPrimary === true }));
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`DELETE FROM account_organizations WHERE organization_id = $1`, [
          organizationId,
        ]);
        for (const member of normalized) {
          if (member.isPrimary) {
            await client.query(
              `UPDATE account_organizations SET is_primary = FALSE
               WHERE account_id = $1 AND organization_id <> $2 AND is_primary`,
              [member.accountId, organizationId],
            );
          }
          await client.query(
            `INSERT INTO account_organizations (account_id, organization_id, is_primary)
             VALUES ($1, $2, $3)
             ON CONFLICT (account_id, organization_id) DO UPDATE SET is_primary = EXCLUDED.is_primary`,
            [member.accountId, organizationId, member.isPrimary],
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getOrganization(organizationId);
    },
    async addOrganizationMembers(organizationId, accountIds) {
      const ids = [...new Set((accountIds ?? []).filter((id) => typeof id === "string" && id))];
      for (const accountId of ids) {
        await pool.query(
          `INSERT INTO account_organizations (account_id, organization_id, is_primary)
           VALUES ($1, $2, FALSE) ON CONFLICT (account_id, organization_id) DO NOTHING`,
          [accountId, organizationId],
        );
      }
      return this.getOrganization(organizationId);
    },
    async removeOrganizationMember(organizationId, accountId) {
      await pool.query(
        `DELETE FROM account_organizations WHERE organization_id = $1 AND account_id = $2`,
        [organizationId, accountId],
      );
      return this.getOrganization(organizationId);
    },
    async setPrimaryOrganization(organizationId, accountId) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE account_organizations SET is_primary = FALSE
           WHERE account_id = $1 AND is_primary`,
          [accountId],
        );
        const result = await client.query(
          `UPDATE account_organizations SET is_primary = TRUE
           WHERE account_id = $1 AND organization_id = $2`,
          [accountId, organizationId],
        );
        if (result.rowCount === 0) {
          throw new Error("该账号不是组织成员");
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getOrganization(organizationId);
    },
    async listAccountOrganizations(accountId) {
      const result = await pool.query(
        `SELECT o.id, o.name, ao.is_primary
         FROM account_organizations ao JOIN organizations o ON o.id = ao.organization_id
         WHERE ao.account_id = $1 ORDER BY o.name ASC`,
        [accountId],
      );
      return result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        isPrimary: row.is_primary === true,
      }));
    },

    async createGatewayToken({ accountId, tokenHash, ttlMs }) {
      await pool.query(
        `DELETE FROM gateway_tokens
         WHERE account_id = $1 AND (expires_at <= now() OR revoked_at IS NOT NULL)`,
        [accountId],
      );
      const id = createId("gwt");
      const result = await pool.query(
        `INSERT INTO gateway_tokens (id, account_id, token_hash, expires_at)
         VALUES ($1, $2, $3, now() + ($4::bigint * interval '1 millisecond'))
         RETURNING id, account_id, expires_at`,
        [id, accountId, tokenHash, ttlMs],
      );
      return {
        id: result.rows[0].id,
        accountId: result.rows[0].account_id,
        expiresAt: toIsoString(result.rows[0].expires_at),
      };
    },
    async findGatewayToken(tokenHash, nowMs = Date.now()) {
      const result = await pool.query(
        `SELECT gt.id, gt.account_id, gt.expires_at, a.username, a.display_name, a.disabled
         FROM gateway_tokens gt JOIN accounts a ON a.id = gt.account_id
         WHERE gt.token_hash = $1 AND gt.revoked_at IS NULL AND gt.expires_at > $2`,
        [tokenHash, new Date(nowMs)],
      );
      if (!result.rows[0] || result.rows[0].disabled === true) {
        return null;
      }
      return {
        id: result.rows[0].id,
        accountId: result.rows[0].account_id,
        username: result.rows[0].username,
        displayName: result.rows[0].display_name,
        expiresAt: toIsoString(result.rows[0].expires_at),
      };
    },
    async revokeGatewayTokens(accountId) {
      const result = await pool.query(
        `UPDATE gateway_tokens SET revoked_at = now()
         WHERE account_id = $1 AND revoked_at IS NULL`,
        [accountId],
      );
      return result.rowCount;
    },
    async revokeGatewayToken(id) {
      const result = await pool.query(
        `UPDATE gateway_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
        [id],
      );
      return result.rowCount > 0;
    },
    async purgeExpiredAuth() {
      await pool.query(`DELETE FROM admin_sessions WHERE expires_at <= now()`);
      await pool.query(
        `DELETE FROM gateway_tokens WHERE expires_at <= now() OR revoked_at IS NOT NULL`,
      );
    },

    async insertAuditLog({
      actorId = null,
      action,
      targetType = null,
      targetId = null,
      detail = null,
      ip = null,
    }) {
      const result = await pool.query(
        `INSERT INTO audit_logs (actor_id, action, target_type, target_id, detail_json, ip)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [actorId, action, targetType, targetId, detail == null ? null : JSON.stringify(detail), ip],
      );
      return Number(result.rows[0]?.id ?? 0);
    },
    async listAuditLogs({ limit = 50, offset = 0 } = {}) {
      const result = await pool.query(
        `SELECT l.id, l.actor_id, a.username AS actor_username, l.action, l.target_type,
                l.target_id, l.detail_json, l.ip, l.created_at
         FROM audit_logs l LEFT JOIN accounts a ON a.id = l.actor_id
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset],
      );
      return result.rows.map((row) => ({
        id: Number(row.id),
        actorId: row.actor_id,
        actorUsername: row.actor_username,
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        detail: row.detail_json,
        ip: row.ip,
        createdAt: toIsoString(row.created_at),
      }));
    },
    async countAuditLogs() {
      const result = await pool.query(`SELECT count(*)::int AS total FROM audit_logs`);
      return Number(result.rows[0]?.total ?? 0);
    },
    async purgeAuditLogs(days) {
      const result = await pool.query(
        `DELETE FROM audit_logs WHERE created_at < now() - ($1::int * interval '1 day')`,
        [days],
      );
      return result.rowCount;
    },

    async getSettings() {
      const result = await pool.query(`SELECT key, value FROM admin_settings`);
      const settings = {};
      for (const row of result.rows) {
        settings[row.key] = row.value;
      }
      return settings;
    },
    async getClientPackageMetadata(objectKey) {
      const result = await pool.query(
        `SELECT object_key, size, sha512_base64, etag, computed_at
         FROM client_package_metadata WHERE object_key = $1`,
        [objectKey],
      );
      const row = result.rows[0];
      return row
        ? {
            objectKey: row.object_key,
            size: Number(row.size),
            sha512Base64: row.sha512_base64,
            etag: row.etag ?? "",
            computedAt: toIsoString(row.computed_at),
          }
        : null;
    },
    async upsertClientPackageMetadata({ objectKey, size, sha512Base64, etag = "" }) {
      const result = await pool.query(
        `INSERT INTO client_package_metadata (object_key, size, sha512_base64, etag, computed_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (object_key) DO UPDATE SET
           size = EXCLUDED.size,
           sha512_base64 = EXCLUDED.sha512_base64,
           etag = EXCLUDED.etag,
           computed_at = now()
         RETURNING object_key, size, sha512_base64, etag, computed_at`,
        [objectKey, size, sha512Base64, etag],
      );
      const row = result.rows[0];
      return {
        objectKey: row.object_key,
        size: Number(row.size),
        sha512Base64: row.sha512_base64,
        etag: row.etag ?? "",
        computedAt: toIsoString(row.computed_at),
      };
    },
    async deleteClientPackageMetadata(objectKey) {
      await pool.query(`DELETE FROM client_package_metadata WHERE object_key = $1`, [objectKey]);
    },
    async getRetentionDays() {
      const settings = await this.getSettings();
      const retention = settings.retention_days ?? {};
      return {
        audit: Number(retention.audit ?? 180),
        usage: Number(retention.usage ?? 180),
      };
    },
    async setRetentionDays({ audit, usage }) {
      await setSetting("retention_days", { audit, usage });
      return { audit, usage };
    },
    setSetting,
    async getDashboardCounts() {
      const result = await pool.query(
        `SELECT
           (SELECT count(*)::int FROM accounts) AS accounts,
           (SELECT count(*)::int FROM accounts WHERE disabled) AS disabled_accounts,
           (SELECT count(*)::int FROM roles) AS roles,
           (SELECT count(*)::int FROM organizations) AS organizations,
           (SELECT count(*)::int FROM model_configs) AS model_configs,
           (SELECT count(*)::int FROM model_configs WHERE status = 'published') AS published_configs,
           (SELECT count(*)::int FROM model_configs WHERE status = 'draft') AS draft_configs,
           (SELECT count(*)::int FROM model_config_assignments WHERE revoked_at IS NULL) AS active_assignments,
           (SELECT count(*)::int FROM accounts a WHERE EXISTS (
              SELECT 1 FROM model_config_assignments mca
              WHERE mca.revoked_at IS NULL AND (
                mca.target_type = 'global'
                OR (mca.target_type = 'user' AND mca.target_id = a.id)
                OR (mca.target_type = 'role' AND EXISTS (
                  SELECT 1 FROM user_roles ur WHERE ur.role_id = mca.target_id AND ur.user_id = a.id
                ))
                OR (mca.target_type = 'organization' AND EXISTS (
                  SELECT 1 FROM account_organizations ao
                  WHERE ao.organization_id = mca.target_id AND ao.account_id = a.id
                ))
              )
           )) AS coverage_users`,
      );
      const row = result.rows[0] ?? {};
      return {
        accounts: Number(row.accounts ?? 0),
        disabledAccounts: Number(row.disabled_accounts ?? 0),
        roles: Number(row.roles ?? 0),
        organizations: Number(row.organizations ?? 0),
        modelConfigs: Number(row.model_configs ?? 0),
        publishedConfigs: Number(row.published_configs ?? 0),
        draftConfigs: Number(row.draft_configs ?? 0),
        activeAssignments: Number(row.active_assignments ?? 0),
        coverageUsers: Number(row.coverage_users ?? 0),
      };
    },
    async getAccountCreatedCounts({ from, to }) {
      const result = await pool.query(
        `SELECT to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS date,
                count(*)::int AS count
         FROM accounts
         WHERE (created_at AT TIME ZONE 'UTC') >= $1::date
           AND (created_at AT TIME ZONE 'UTC') < ($2::date + interval '1 day')
         GROUP BY (created_at AT TIME ZONE 'UTC')::date
         ORDER BY date ASC`,
        [from, to],
      );
      return result.rows.map((row) => ({ date: row.date, count: Number(row.count ?? 0) }));
    },
    async getAssignmentGrowth({ from, to }) {
      const result = await pool.query(
        `SELECT to_char(day::date, 'YYYY-MM-DD') AS date, count(a.id)::int AS total
         FROM generate_series($1::date, $2::date, interval '1 day') AS day
         LEFT JOIN model_config_assignments a
           ON a.created_at < day + interval '1 day'
          AND (a.revoked_at IS NULL OR a.revoked_at >= day + interval '1 day')
         GROUP BY day
         ORDER BY day ASC`,
        [from, to],
      );
      return result.rows.map((row) => ({ date: row.date, total: Number(row.total ?? 0) }));
    },
    async listDraftConfigs(limit = 3) {
      const result = await pool.query(
        `SELECT id, name, updated_at FROM model_configs
         WHERE status = 'draft'
         ORDER BY updated_at DESC
         LIMIT $1`,
        [limit],
      );
      return result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        updatedAt: toIsoString(row.updated_at),
      }));
    },
    async listStaleDisabledAccounts({ days = 7, limit = 3 } = {}) {
      const [items, total] = await Promise.all([
        pool.query(
          `SELECT username, display_name, updated_at FROM accounts
           WHERE disabled AND updated_at < now() - ($1::int * interval '1 day')
           ORDER BY updated_at ASC
           LIMIT $2`,
          [days, limit],
        ),
        pool.query(
          `SELECT count(*)::int AS total FROM accounts
           WHERE disabled AND updated_at < now() - ($1::int * interval '1 day')`,
          [days],
        ),
      ]);
      return {
        items: items.rows.map((row) => ({
          username: row.username,
          displayName: row.display_name,
          disabledAt: toIsoString(row.updated_at),
        })),
        total: Number(total.rows[0]?.total ?? 0),
      };
    },
    async getRoleDailyUsage(date) {
      const result = await pool.query(
        `SELECT r.id, r.name, r.daily_token_limit,
                COALESCE(sum(ud.total_tokens), 0)::bigint AS used_tokens
         FROM roles r
         LEFT JOIN user_roles ur ON ur.role_id = r.id
         LEFT JOIN usage_daily ud ON ud.account_id = ur.user_id AND ud.usage_date = $1::date
         WHERE r.daily_token_limit IS NOT NULL
         GROUP BY r.id, r.name, r.daily_token_limit
         ORDER BY r.name ASC`,
        [date],
      );
      return result.rows.map((row) => ({
        roleId: row.id,
        name: row.name,
        dailyTokenLimit: Number(row.daily_token_limit),
        usedTokens: Number(row.used_tokens ?? 0),
      }));
    },
  };
}
