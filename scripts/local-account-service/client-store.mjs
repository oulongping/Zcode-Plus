/**
 * 客户端设备在线记录与设备封禁的 PostgreSQL 存储。
 *
 * 在线记录由认证后的客户端请求实时 upsert（设备 + 账号一行）；
 * 状态不落库，按管理端配置的活跃/空闲窗口在查询时计算，避免定时任务与状态回写。
 */
const DEFAULT_ACTIVE_MINUTES = 5;
const DEFAULT_IDLE_MINUTES = 30;
const MAX_ACTIVE_MINUTES = 1440;
const MAX_IDLE_MINUTES = 10_080;

function positiveInt(value, fallback, max) {
  const number = Math.trunc(Number(value));
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(number, max);
}

/** 允许设置页传字符串；idle 必须不小于 active，避免出现无法命中的状态区间。 */
export function normalizePresenceWindows(value = {}) {
  const activeMinutes = positiveInt(
    value.activeMinutes,
    DEFAULT_ACTIVE_MINUTES,
    MAX_ACTIVE_MINUTES,
  );
  const idleMinutes = Math.max(
    positiveInt(value.idleMinutes, DEFAULT_IDLE_MINUTES, MAX_IDLE_MINUTES),
    activeMinutes,
  );
  return { activeMinutes, idleMinutes };
}

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : value ? String(value) : null;
}

function buildDeviceScopeSql() {
  return `
    SELECT d.device_id, d.account_id, a.username, a.display_name,
           d.last_ip, d.platform, d.app_version, d.os_version,
           d.client_language, d.client_timezone,
           d.first_seen_at, d.last_seen_at, d.last_usage_reported_at,
           b.reason AS blocked_reason, b.blocked_at, b.blocked_by,
           CASE
             WHEN b.device_id IS NOT NULL THEN 'blocked'
             WHEN d.last_seen_at >= now() - ($1::int * interval '1 minute') THEN 'active'
             WHEN d.last_seen_at >= now() - ($2::int * interval '1 minute') THEN 'idle'
             ELSE 'offline'
           END AS status
    FROM client_devices d
    JOIN accounts a ON a.id = d.account_id
    LEFT JOIN client_blocked_devices b ON b.device_id = d.device_id`;
}

function buildFiltersSql(params, { status, accountId, search }) {
  const clauses = [];
  if (status === "active" || status === "idle" || status === "offline" || status === "blocked") {
    params.push(status);
    clauses.push(`t.status = $${params.length}`);
  }
  if (accountId) {
    params.push(accountId);
    clauses.push(`t.account_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    clauses.push(
      `(t.device_id ILIKE $${params.length} OR t.last_ip ILIKE $${params.length}
        OR t.username ILIKE $${params.length} OR t.display_name ILIKE $${params.length})`,
    );
  }
  return clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
}

function mapDeviceRow(row) {
  return {
    deviceId: row.device_id,
    accountId: row.account_id,
    username: row.username,
    displayName: row.display_name,
    ip: row.last_ip,
    platform: row.platform,
    appVersion: row.app_version,
    osVersion: row.os_version,
    clientLanguage: row.client_language,
    clientTimezone: row.client_timezone,
    firstSeenAt: toIsoString(row.first_seen_at),
    lastSeenAt: toIsoString(row.last_seen_at),
    lastUsageReportedAt: toIsoString(row.last_usage_reported_at),
    status: row.status,
    blockedReason: row.blocked_reason,
    blockedAt: toIsoString(row.blocked_at),
    blockedBy: row.blocked_by,
  };
}

export function createPostgresClientStore({ pool }) {
  if (!pool) {
    throw new Error("createPostgresClientStore 需要共享的 PostgreSQL pool");
  }

  return {
    async recordPresence(input) {
      const {
        accountId,
        deviceId,
        ip = null,
        platform = null,
        appVersion = null,
        osVersion = null,
        clientLanguage = null,
        clientTimezone = null,
        usageReported = false,
      } = input;
      await pool.query(
        `INSERT INTO client_devices
           (device_id, account_id, last_ip, platform, app_version, os_version,
            client_language, client_timezone, last_usage_reported_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
                 CASE WHEN $9 THEN now() ELSE NULL END)
         ON CONFLICT (device_id, account_id) DO UPDATE SET
           last_ip = COALESCE(EXCLUDED.last_ip, client_devices.last_ip),
           platform = COALESCE(EXCLUDED.platform, client_devices.platform),
           app_version = COALESCE(EXCLUDED.app_version, client_devices.app_version),
           os_version = COALESCE(EXCLUDED.os_version, client_devices.os_version),
           client_language = COALESCE(EXCLUDED.client_language, client_devices.client_language),
           client_timezone = COALESCE(EXCLUDED.client_timezone, client_devices.client_timezone),
           last_seen_at = now(),
           last_usage_reported_at = CASE
             WHEN $9 THEN now()
             ELSE client_devices.last_usage_reported_at
           END`,
        [
          deviceId,
          accountId,
          ip,
          platform,
          appVersion,
          osVersion,
          clientLanguage,
          clientTimezone,
          usageReported === true,
        ],
      );
    },

    async isDeviceBlocked(deviceId) {
      const result = await pool.query(`SELECT 1 FROM client_blocked_devices WHERE device_id = $1`, [
        deviceId,
      ]);
      return result.rowCount > 0;
    },

    async getPresenceWindows() {
      const result = await pool.query(
        `SELECT value FROM admin_settings WHERE key = 'client_presence'`,
      );
      return normalizePresenceWindows(result.rows[0]?.value ?? {});
    },

    async setPresenceWindows(value) {
      const windows = normalizePresenceWindows(value);
      await pool.query(
        `INSERT INTO admin_settings (key, value, updated_at)
         VALUES ('client_presence', $1::jsonb, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [JSON.stringify(windows)],
      );
      return windows;
    },

    async listDevices(filters = {}) {
      const windows = normalizePresenceWindows(filters);
      const limit = Math.min(Math.max(Math.trunc(Number(filters.limit)) || 20, 1), 200);
      const offset = Math.max(Math.trunc(Number(filters.offset)) || 0, 0);
      const params = [windows.activeMinutes, windows.idleMinutes];
      const where = buildFiltersSql(params, filters);
      params.push(limit, offset);
      const result = await pool.query(
        `SELECT * FROM (${buildDeviceScopeSql()}) t
         ${where}
         ORDER BY t.last_seen_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return result.rows.map(mapDeviceRow);
    },

    async countDevices(filters = {}) {
      const windows = normalizePresenceWindows(filters);
      const params = [windows.activeMinutes, windows.idleMinutes];
      const where = buildFiltersSql(params, filters);
      const result = await pool.query(
        `SELECT count(*)::int AS total FROM (${buildDeviceScopeSql()}) t ${where}`,
        params,
      );
      return Number(result.rows[0]?.total ?? 0);
    },

    async getSummary(filters = {}) {
      const windows = normalizePresenceWindows(filters);
      const result = await pool.query(
        `SELECT
           count(*)::int AS total,
           count(*) FILTER (WHERE b.device_id IS NOT NULL)::int AS blocked,
           count(*) FILTER (
             WHERE b.device_id IS NULL
               AND d.last_seen_at >= now() - ($1::int * interval '1 minute')
           )::int AS active,
           count(*) FILTER (
             WHERE b.device_id IS NULL
               AND d.last_seen_at < now() - ($1::int * interval '1 minute')
               AND d.last_seen_at >= now() - ($2::int * interval '1 minute')
           )::int AS idle,
           count(*) FILTER (
             WHERE b.device_id IS NULL
               AND d.last_seen_at < now() - ($2::int * interval '1 minute')
           )::int AS offline,
           count(*) FILTER (
             WHERE d.first_seen_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
           )::int AS new_today
         FROM client_devices d
         LEFT JOIN client_blocked_devices b ON b.device_id = d.device_id`,
        [windows.activeMinutes, windows.idleMinutes],
      );
      const row = result.rows[0] ?? {};
      return {
        total: Number(row.total ?? 0),
        active: Number(row.active ?? 0),
        idle: Number(row.idle ?? 0),
        offline: Number(row.offline ?? 0),
        blocked: Number(row.blocked ?? 0),
        newToday: Number(row.new_today ?? 0),
        ...windows,
      };
    },

    async removeDevice({ deviceId, accountId }) {
      const result = await pool.query(
        `DELETE FROM client_devices WHERE device_id = $1 AND account_id = $2`,
        [deviceId, accountId],
      );
      return result.rowCount;
    },

    async blockDevice({ deviceId, reason = null, blockedBy = null }) {
      await pool.query(
        `INSERT INTO client_blocked_devices (device_id, reason, blocked_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (device_id) DO UPDATE SET
           reason = EXCLUDED.reason,
           blocked_by = EXCLUDED.blocked_by,
           blocked_at = now()`,
        [deviceId, reason, blockedBy],
      );
    },

    async unblockDevice(deviceId) {
      await pool.query(`DELETE FROM client_blocked_devices WHERE device_id = $1`, [deviceId]);
    },
  };
}
