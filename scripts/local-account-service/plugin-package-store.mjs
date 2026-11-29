/** 内部插件包元数据：文件在 MinIO，本表用于管理端列表和删除。 */
function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : String(value ?? "");
}

function mapRow(row) {
  return {
    id: String(row.id),
    objectKey: row.object_key,
    fileName: row.file_name,
    contentType: row.content_type ?? "application/octet-stream",
    size: Number(row.size ?? 0),
    sha256: row.sha256,
    createdAt: toIsoString(row.created_at),
  };
}

export function createPostgresPluginPackageStore({ pool }) {
  return {
    async list({ limit = 200 } = {}) {
      const result = await pool.query(
        `SELECT * FROM plugin_packages ORDER BY created_at DESC, id DESC LIMIT $1`,
        [Math.min(Math.max(Number(limit) || 200, 1), 500)],
      );
      return result.rows.map(mapRow);
    },
    async create(input) {
      const result = await pool.query(
        `INSERT INTO plugin_packages
           (object_key, file_name, content_type, size, sha256, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          input.objectKey,
          input.fileName,
          input.contentType,
          input.size,
          input.sha256,
          input.createdBy ?? null,
        ],
      );
      return mapRow(result.rows[0]);
    },
    async get(id) {
      const result = await pool.query(`SELECT * FROM plugin_packages WHERE id = $1`, [id]);
      return result.rows[0] ? mapRow(result.rows[0]) : null;
    },
    async getByObjectKey(objectKey) {
      const result = await pool.query(`SELECT * FROM plugin_packages WHERE object_key = $1`, [
        objectKey,
      ]);
      return result.rows[0] ? mapRow(result.rows[0]) : null;
    },
    async remove(id) {
      const result = await pool.query(`DELETE FROM plugin_packages WHERE id = $1 RETURNING id`, [
        id,
      ]);
      return Boolean(result.rows[0]);
    },
  };
}

export function createMemoryPluginPackageStore() {
  const rows = [];
  let nextId = 1;
  return {
    async list({ limit = 200 } = {}) {
      return rows
        .slice()
        .sort((left, right) => right.id.localeCompare(left.id, "en", { numeric: true }))
        .slice(0, limit)
        .map((row) => ({ ...row }));
    },
    async create(input) {
      const record = {
        id: String(nextId),
        objectKey: input.objectKey,
        fileName: input.fileName,
        contentType: input.contentType,
        size: input.size,
        sha256: input.sha256,
        createdAt: new Date().toISOString(),
      };
      nextId += 1;
      rows.push(record);
      return { ...record };
    },
    async get(id) {
      const record = rows.find((row) => row.id === String(id));
      return record ? { ...record } : null;
    },
    async getByObjectKey(objectKey) {
      const record = rows.find((row) => row.objectKey === objectKey);
      return record ? { ...record } : null;
    },
    async remove(id) {
      const index = rows.findIndex((row) => row.id === String(id));
      if (index < 0) return false;
      rows.splice(index, 1);
      return true;
    },
  };
}
