/**
 * 模型配置、发布版本、推送分配与上游 Key 摘要的 PostgreSQL 存储。
 * 推送优先级：user > organization > role > global；同一目标同时只有一条生效分配。
 */
import { createId } from "./ids.mjs";

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : value ? String(value) : null;
}

function mapConfigRow(row) {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    revision: Number(row.revision ?? 0),
    configJson: row.config_json,
    createdBy: row.created_by,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    activeAssignments: Number(row.active_assignments ?? 0),
  };
}

function mapAssignmentRow(row) {
  return {
    id: row.id,
    configId: row.config_id,
    configName: row.config_name,
    configStatus: row.config_status,
    configRevision: row.config_revision == null ? null : Number(row.config_revision),
    targetType: row.target_type,
    targetId: row.target_id,
    targetLabel: row.target_label,
    priority: Number(row.priority ?? 0),
    createdBy: row.created_by,
    createdAt: toIsoString(row.created_at),
    revokedAt: toIsoString(row.revoked_at),
    revokedBy: row.revoked_by,
  };
}

const ASSIGNMENT_TARGET_EXISTS_SQL = {
  user: `SELECT 1 FROM accounts WHERE id = $1`,
  role: `SELECT 1 FROM roles WHERE id = $1`,
  organization: `SELECT 1 FROM organizations WHERE id = $1`,
};

const ASSIGNMENT_LABEL_SQL = `
  CASE a.target_type
    WHEN 'user' THEN (SELECT display_name FROM accounts WHERE id = a.target_id)
    WHEN 'role' THEN (SELECT name FROM roles WHERE id = a.target_id)
    WHEN 'organization' THEN (SELECT name FROM organizations WHERE id = a.target_id)
    ELSE '全部用户'
  END`;

const LAYER_RANK = { user: 4, organization: 3, role: 2, global: 1 };

export function createPostgresModelConfigStore({ pool }) {
  if (!pool) {
    throw new Error("createPostgresModelConfigStore 需要共享的 PostgreSQL pool");
  }

  const getConfig = async (id) => {
    const result = await pool.query(
      `SELECT c.*,
              (SELECT count(*)::int FROM model_config_assignments a
               WHERE a.config_id = c.id AND a.revoked_at IS NULL) AS active_assignments
       FROM model_configs c WHERE c.id = $1`,
      [id],
    );
    return result.rows[0] ? mapConfigRow(result.rows[0]) : null;
  };

  return {
    async listConfigs() {
      const result = await pool.query(
        `SELECT c.*,
                (SELECT count(*)::int FROM model_config_assignments a
                 WHERE a.config_id = c.id AND a.revoked_at IS NULL) AS active_assignments
         FROM model_configs c ORDER BY c.updated_at DESC`,
      );
      return result.rows.map(mapConfigRow);
    },
    getConfig,
    async createConfig({ name, configJson, createdBy }) {
      const result = await pool.query(
        `INSERT INTO model_configs (id, name, status, revision, config_json, created_by)
         VALUES ($1, $2, 'draft', 0, $3::jsonb, $4) RETURNING *`,
        [createId("cfg"), name, JSON.stringify(configJson), createdBy ?? null],
      );
      return mapConfigRow(result.rows[0]);
    },
    async updateConfig(id, { name, configJson }) {
      const current = await getConfig(id);
      if (!current) {
        return null;
      }
      if (current.status === "archived") {
        throw new Error("已归档的配置不能修改");
      }
      const nextJson = configJson ?? current.configJson;
      const changed = JSON.stringify(nextJson) !== JSON.stringify(current.configJson);
      const nextStatus = changed && current.status === "published" ? "draft" : current.status;
      const result = await pool.query(
        `UPDATE model_configs
         SET name = $2, status = $3, config_json = $4::jsonb, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, name ?? current.name, nextStatus, JSON.stringify(nextJson)],
      );
      return mapConfigRow(result.rows[0]);
    },
    async publishConfig(id, publishedBy) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const current = await client.query(`SELECT * FROM model_configs WHERE id = $1 FOR UPDATE`, [
          id,
        ]);
        if (!current.rows[0]) {
          await client.query("ROLLBACK");
          return null;
        }
        if (current.rows[0].status === "archived") {
          throw new Error("已归档的配置不能发布");
        }
        const nextRevision = Number(current.rows[0].revision) + 1;
        await client.query(
          `INSERT INTO model_config_revisions (id, config_id, revision, config_json, published_by)
           VALUES ($1, $2, $3, $4::jsonb, $5)`,
          [
            createId("rev"),
            id,
            nextRevision,
            JSON.stringify(current.rows[0].config_json),
            publishedBy,
          ],
        );
        await client.query(
          `UPDATE model_configs
           SET status = 'published', revision = $2, updated_at = now()
           WHERE id = $1`,
          [id, nextRevision],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return getConfig(id);
    },
    async archiveConfig(id, revokedBy) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query(
          `UPDATE model_configs SET status = 'archived', updated_at = now()
           WHERE id = $1 RETURNING id`,
          [id],
        );
        if (!result.rows[0]) {
          await client.query("ROLLBACK");
          return null;
        }
        await client.query(
          `UPDATE model_config_assignments SET revoked_at = now(), revoked_by = $2
           WHERE config_id = $1 AND revoked_at IS NULL`,
          [id, revokedBy ?? null],
        );
        await client.query("COMMIT");
        return true;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async rollbackConfig(id, targetRevision, publishedBy) {
      const target = await pool.query(
        `SELECT revision, config_json FROM model_config_revisions
         WHERE config_id = $1 AND revision = $2`,
        [id, targetRevision],
      );
      if (!target.rows[0]) {
        return null;
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const current = await client.query(`SELECT * FROM model_configs WHERE id = $1 FOR UPDATE`, [
          id,
        ]);
        if (!current.rows[0]) {
          await client.query("ROLLBACK");
          return null;
        }
        if (current.rows[0].status === "archived") {
          throw new Error("已归档的配置不能回滚");
        }
        const nextRevision = Number(current.rows[0].revision) + 1;
        await client.query(
          `INSERT INTO model_config_revisions (id, config_id, revision, config_json, published_by)
           VALUES ($1, $2, $3, $4::jsonb, $5)`,
          [
            createId("rev"),
            id,
            nextRevision,
            JSON.stringify(target.rows[0].config_json),
            publishedBy,
          ],
        );
        await client.query(
          `UPDATE model_configs
           SET status = 'published', revision = $2, config_json = $3::jsonb, updated_at = now()
           WHERE id = $1`,
          [id, nextRevision, JSON.stringify(target.rows[0].config_json)],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return getConfig(id);
    },
    async listRevisions(configId) {
      const result = await pool.query(
        `SELECT r.id, r.revision, r.published_by, r.published_at, a.username AS published_username
         FROM model_config_revisions r
         LEFT JOIN accounts a ON a.id = r.published_by
         WHERE r.config_id = $1 ORDER BY r.revision DESC`,
        [configId],
      );
      return result.rows.map((row) => ({
        id: row.id,
        revision: Number(row.revision),
        publishedBy: row.published_by,
        publishedUsername: row.published_username,
        publishedAt: toIsoString(row.published_at),
      }));
    },

    async listAssignments(configId) {
      const result = await pool.query(
        `SELECT a.*, c.name AS config_name, c.status AS config_status, c.revision AS config_revision,
                ${ASSIGNMENT_LABEL_SQL} AS target_label
         FROM model_config_assignments a JOIN model_configs c ON c.id = a.config_id
         WHERE a.config_id = $1
         ORDER BY a.revoked_at NULLS FIRST, a.created_at DESC`,
        [configId],
      );
      return result.rows.map(mapAssignmentRow);
    },
    async listActiveAssignments() {
      const result = await pool.query(
        `SELECT a.*, c.name AS config_name, c.status AS config_status, c.revision AS config_revision,
                ${ASSIGNMENT_LABEL_SQL} AS target_label
         FROM model_config_assignments a JOIN model_configs c ON c.id = a.config_id
         WHERE a.revoked_at IS NULL
         ORDER BY c.name ASC, a.target_type ASC`,
      );
      return result.rows.map(mapAssignmentRow);
    },
    async createAssignment({ configId, targetType, targetId, priority = 0, createdBy }) {
      const config = await getConfig(configId);
      if (!config) {
        throw new Error("模型配置不存在");
      }
      if (config.status !== "published") {
        throw new Error("只有已发布的配置才能推送");
      }
      const normalizedTarget = targetType === "global" ? null : targetId;
      if (targetType !== "global") {
        const checkSql = ASSIGNMENT_TARGET_EXISTS_SQL[targetType];
        if (!checkSql) {
          throw new Error(`不支持的推送目标类型：${targetType}`);
        }
        if (!normalizedTarget) {
          throw new Error("缺少推送目标 ID");
        }
        const found = await pool.query(checkSql, [normalizedTarget]);
        if (!found.rows[0]) {
          throw new Error("推送目标不存在");
        }
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE model_config_assignments SET revoked_at = now(), revoked_by = $3
           WHERE target_type = $1 AND COALESCE(target_id, '') = $2 AND revoked_at IS NULL`,
          [targetType, normalizedTarget ?? "", createdBy ?? null],
        );
        const result = await client.query(
          `INSERT INTO model_config_assignments
            (id, config_id, target_type, target_id, priority, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
          [createId("asg"), configId, targetType, normalizedTarget, priority, createdBy ?? null],
        );
        await client.query("COMMIT");
        return {
          ...mapAssignmentRow(result.rows[0]),
          configName: config.name,
          configStatus: config.status,
          configRevision: config.revision,
        };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async revokeAssignment(id, revokedBy) {
      const result = await pool.query(
        `UPDATE model_config_assignments SET revoked_at = now(), revoked_by = $2
         WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
        [id, revokedBy ?? null],
      );
      return Boolean(result.rows[0]);
    },
    async resolveEffectiveConfig({ accountId, roleIds = [], organizationIds = [] }) {
      const result = await pool.query(
        `SELECT a.id AS assignment_id, a.config_id, a.target_type, a.target_id, a.priority,
                a.created_at AS assignment_created_at,
                c.name AS config_name, c.status, c.revision, c.config_json,
                rev.revision AS last_revision, rev.config_json AS last_config_json
         FROM model_config_assignments a
         JOIN model_configs c ON c.id = a.config_id
         LEFT JOIN LATERAL (
           SELECT r.revision, r.config_json FROM model_config_revisions r
           WHERE r.config_id = c.id ORDER BY r.revision DESC LIMIT 1
         ) rev ON TRUE
         WHERE a.revoked_at IS NULL
           AND c.status <> 'archived'
           AND (
             a.target_type = 'global'
             OR (a.target_type = 'user' AND a.target_id = $1)
             OR (a.target_type = 'role' AND a.target_id = ANY($2::text[]))
             OR (a.target_type = 'organization' AND a.target_id = ANY($3::text[]))
           )`,
        [accountId, roleIds, organizationIds],
      );
      const candidates = [];
      for (const row of result.rows) {
        let revision = null;
        let configJson = null;
        if (row.status === "published") {
          revision = Number(row.revision);
          configJson = row.config_json;
        } else if (row.status === "draft" && row.last_revision != null) {
          revision = Number(row.last_revision);
          configJson = row.last_config_json;
        }
        candidates.push({
          assignmentId: row.assignment_id,
          configId: row.config_id,
          configName: row.config_name,
          configStatus: row.status,
          targetType: row.target_type,
          targetId: row.target_id,
          priority: Number(row.priority ?? 0),
          createdAt: toIsoString(row.assignment_created_at),
          revision,
          configJson,
          deliverable: revision != null && configJson != null,
        });
      }
      candidates.sort((left, right) => {
        const layerDelta = (LAYER_RANK[right.targetType] ?? 0) - (LAYER_RANK[left.targetType] ?? 0);
        if (layerDelta !== 0) {
          return layerDelta;
        }
        if (right.priority !== left.priority) {
          return right.priority - left.priority;
        }
        return String(right.createdAt).localeCompare(String(left.createdAt));
      });
      const selected = candidates.find((candidate) => candidate.deliverable);
      if (!selected) {
        return null;
      }
      return {
        assignment: {
          id: selected.assignmentId,
          configId: selected.configId,
          targetType: selected.targetType,
          targetId: selected.targetId,
          priority: selected.priority,
          createdAt: selected.createdAt,
        },
        config: {
          id: selected.configId,
          name: selected.configName,
          status: selected.configStatus,
        },
        revision: selected.revision,
        configJson: selected.configJson,
        chain: candidates.map((candidate) => ({
          assignmentId: candidate.assignmentId,
          configId: candidate.configId,
          configName: candidate.configName,
          targetType: candidate.targetType,
          targetId: candidate.targetId,
          priority: candidate.priority,
          revision: candidate.revision,
          deliverable: candidate.deliverable,
          selected: candidate === selected,
        })),
      };
    },

    async setProviderSecret({ providerId, ciphertext, hint }) {
      const result = await pool.query(
        `INSERT INTO model_provider_secrets (id, provider_id, secret_ciphertext, secret_hint)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (provider_id) DO UPDATE
           SET secret_ciphertext = EXCLUDED.secret_ciphertext,
               secret_hint = EXCLUDED.secret_hint,
               updated_at = now()
         RETURNING provider_id, secret_hint, updated_at`,
        [createId("sec"), providerId, ciphertext, hint],
      );
      return {
        providerId: result.rows[0].provider_id,
        hint: result.rows[0].secret_hint,
        updatedAt: toIsoString(result.rows[0].updated_at),
      };
    },
    async getProviderSecret(providerId) {
      const result = await pool.query(
        `SELECT provider_id, secret_ciphertext, secret_hint FROM model_provider_secrets
         WHERE provider_id = $1`,
        [providerId],
      );
      if (!result.rows[0]) {
        return null;
      }
      return {
        providerId: result.rows[0].provider_id,
        ciphertext: result.rows[0].secret_ciphertext,
        hint: result.rows[0].secret_hint,
      };
    },
    async listProviderSecrets() {
      const result = await pool.query(
        `SELECT provider_id, secret_hint, updated_at FROM model_provider_secrets
         ORDER BY provider_id ASC`,
      );
      return result.rows.map((row) => ({
        providerId: row.provider_id,
        hint: row.secret_hint,
        updatedAt: toIsoString(row.updated_at),
      }));
    },
  };
}
