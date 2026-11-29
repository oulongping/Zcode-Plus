/** 用量事件与按日聚合的 PostgreSQL 存储。 */
function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : value ? String(value) : null;
}

function toNumber(value) {
  return Number(value ?? 0);
}

function toCount(value) {
  const number = Math.trunc(Number(value ?? 0));
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function toTimestamp(value) {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function normalizeEvent(event) {
  const inputTokens = toCount(event.inputTokens);
  const outputTokens = toCount(event.outputTokens);
  const totalTokens = Math.max(inputTokens + outputTokens, toCount(event.totalTokens));
  const source = event.source === "gateway" ? "gateway" : "client";
  const credits = Number(event.credits);
  return {
    accountId: event.accountId,
    sessionId: event.sessionId || "unknown",
    requestId: event.requestId ?? null,
    source,
    providerId: event.providerId || "unknown",
    modelId: event.modelId || "unknown",
    inputTokens,
    outputTokens,
    totalTokens,
    toolCalls: toCount(event.toolCalls),
    // 积分只由网关按模型定价计算；客户端上报不接受调用方传入的积分，防止伪造。
    credits: source === "gateway" && Number.isFinite(credits) && credits > 0 ? credits : 0,
    estimated: event.estimated === true,
    statusCode:
      event.statusCode == null || !Number.isFinite(Number(event.statusCode))
        ? null
        : Number(event.statusCode),
    latencyMs:
      event.latencyMs == null || !Number.isFinite(Number(event.latencyMs))
        ? null
        : Number(event.latencyMs),
    startedAt: toTimestamp(event.startedAt),
    endedAt: toTimestamp(event.endedAt),
    idempotencyKey: event.idempotencyKey,
  };
}

function normalizeTimeZone(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    return "UTC";
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: text });
    return text;
  } catch {
    return "UTC";
  }
}

function buildFilters(filters = {}, alias = "") {
  const { from, to, accountId, providerId, modelId, source } = filters;
  const clauses = [];
  const values = [];
  let timeZoneParam = null;
  if (from || to || filters.requireTimeZone) {
    values.push(normalizeTimeZone(filters.timeZone));
    timeZoneParam = `$${values.length}`;
  }
  if (from) {
    values.push(from);
    clauses.push(
      `(${alias}reported_at AT TIME ZONE ${timeZoneParam}::text) >= $${values.length}::date`,
    );
  }
  if (to) {
    values.push(to);
    clauses.push(
      `(${alias}reported_at AT TIME ZONE ${timeZoneParam}::text) < ($${values.length}::date + interval '1 day')`,
    );
  }
  if (accountId) {
    values.push(accountId);
    clauses.push(`${alias}account_id = $${values.length}`);
  }
  if (providerId) {
    values.push(providerId);
    clauses.push(`${alias}provider_id = $${values.length}`);
  }
  if (modelId) {
    values.push(modelId);
    clauses.push(`${alias}model_id = $${values.length}`);
  }
  if (source === "gateway" || source === "client") {
    values.push(source);
    clauses.push(`${alias}source = $${values.length}`);
  }
  return {
    where: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "",
    values,
    timeZoneParam,
  };
}

export function createPostgresUsageStore({ pool }) {
  if (!pool) {
    throw new Error("createPostgresUsageStore 需要共享的 PostgreSQL pool");
  }

  return {
    async recordUsageEvents(rawEvents) {
      const events = rawEvents.map(normalizeEvent);
      let accepted = 0;
      let duplicates = 0;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const event of events) {
          const inserted = await client.query(
            `INSERT INTO usage_events
              (account_id, session_id, request_id, source, provider_id, model_id,
               input_tokens, output_tokens, total_tokens, tool_calls, credits, estimated,
               status_code, latency_ms, started_at, ended_at, idempotency_key)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
             ON CONFLICT (idempotency_key) DO NOTHING
             RETURNING id`,
            [
              event.accountId,
              event.sessionId,
              event.requestId,
              event.source,
              event.providerId,
              event.modelId,
              event.inputTokens,
              event.outputTokens,
              event.totalTokens,
              event.toolCalls,
              event.credits,
              event.estimated,
              event.statusCode,
              event.latencyMs,
              event.startedAt,
              event.endedAt,
              event.idempotencyKey,
            ],
          );
          if (!inserted.rows[0]) {
            duplicates += 1;
            continue;
          }
          accepted += 1;
          const reference = event.startedAt ?? event.endedAt;
          const usageDate = reference
            ? new Date(reference).toISOString().slice(0, 10)
            : new Date().toISOString().slice(0, 10);
          await client.query(
            `INSERT INTO usage_daily
              (account_id, usage_date, provider_id, model_id,
               input_tokens, output_tokens, total_tokens, tool_calls, credits)
             VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (account_id, usage_date, provider_id, model_id) DO UPDATE SET
               input_tokens = usage_daily.input_tokens + EXCLUDED.input_tokens,
               output_tokens = usage_daily.output_tokens + EXCLUDED.output_tokens,
               total_tokens = usage_daily.total_tokens + EXCLUDED.total_tokens,
               tool_calls = usage_daily.tool_calls + EXCLUDED.tool_calls,
               credits = usage_daily.credits + EXCLUDED.credits,
               updated_at = now()`,
            [
              event.accountId,
              usageDate,
              event.providerId,
              event.modelId,
              event.inputTokens,
              event.outputTokens,
              event.totalTokens,
              event.toolCalls,
              event.credits,
            ],
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return { accepted, duplicates };
    },
    async getDailyTotalTokens(accountId, date) {
      const result = await pool.query(
        `SELECT COALESCE(sum(total_tokens), 0)::bigint AS total
         FROM usage_daily WHERE account_id = $1 AND usage_date = $2::date`,
        [accountId, date],
      );
      return toNumber(result.rows[0]?.total);
    },
    /** 组织额度展示与校验：多账号在 UTC 日期区间的 token 与积分合计。 */
    async getPeriodUsage(accountIds, from, to) {
      const ids = Array.isArray(accountIds) ? accountIds.filter(Boolean) : [];
      if (ids.length === 0) {
        return { totalTokens: 0, credits: 0 };
      }
      // 与日额度共用 usage_daily 口径，避免按 reported_at 与 started_at 切日不一致。
      const result = await pool.query(
        `SELECT COALESCE(sum(total_tokens), 0)::bigint AS total_tokens,
                COALESCE(sum(credits), 0)::float8 AS credits
         FROM usage_daily
         WHERE account_id = ANY($1::text[])
           AND usage_date >= $2::date
           AND usage_date <= $3::date`,
        [ids, from, to],
      );
      const row = result.rows[0] ?? {};
      return {
        totalTokens: toNumber(row.total_tokens),
        credits: Number(row.credits ?? 0),
      };
    },
    /** 账号组在 UTC 自然日的 token 合计，用于组织日额度校验。 */
    async getDailyTotalTokensForAccounts(accountIds, date) {
      const ids = Array.isArray(accountIds) ? accountIds.filter(Boolean) : [];
      if (ids.length === 0) {
        return 0;
      }
      const result = await pool.query(
        `SELECT COALESCE(sum(total_tokens), 0)::bigint AS total
         FROM usage_daily WHERE account_id = ANY($1::text[]) AND usage_date = $2::date`,
        [ids, date],
      );
      return toNumber(result.rows[0]?.total);
    },
    async summary(filters = {}) {
      const { where, values } = buildFilters(filters);
      const result = await pool.query(
        `SELECT COALESCE(sum(input_tokens), 0)::bigint AS input_tokens,
                COALESCE(sum(output_tokens), 0)::bigint AS output_tokens,
                COALESCE(sum(total_tokens), 0)::bigint AS total_tokens,
                COALESCE(sum(tool_calls), 0)::bigint AS tool_calls,
                COALESCE(sum(CASE WHEN estimated THEN total_tokens ELSE 0 END), 0)::bigint
                  AS estimated_tokens,
                count(*) FILTER (WHERE estimated)::int AS estimated_requests,
                count(*)::int AS requests,
                count(DISTINCT account_id)::int AS active_users
         FROM usage_events ${where}`,
        values,
      );
      const row = result.rows[0] ?? {};
      return {
        inputTokens: toNumber(row.input_tokens),
        outputTokens: toNumber(row.output_tokens),
        totalTokens: toNumber(row.total_tokens),
        toolCalls: toNumber(row.tool_calls),
        estimatedTokens: toNumber(row.estimated_tokens),
        estimatedRequests: toNumber(row.estimated_requests),
        requests: toNumber(row.requests),
        activeUsers: toNumber(row.active_users),
      };
    },
    async daily(filters = {}) {
      const { where, values, timeZoneParam } = buildFilters({ ...filters, requireTimeZone: true });
      const result = await pool.query(
        `SELECT to_char((reported_at AT TIME ZONE ${timeZoneParam}::text)::date, 'YYYY-MM-DD') AS usage_date,
                COALESCE(sum(input_tokens), 0)::bigint AS input_tokens,
                COALESCE(sum(output_tokens), 0)::bigint AS output_tokens,
                COALESCE(sum(total_tokens), 0)::bigint AS total_tokens,
                count(DISTINCT account_id)::int AS active_users,
                COALESCE(sum(CASE WHEN estimated THEN total_tokens ELSE 0 END), 0)::bigint
                  AS estimated_tokens,
                count(*)::int AS requests
         FROM usage_events ${where}
         GROUP BY (reported_at AT TIME ZONE ${timeZoneParam}::text)::date
         ORDER BY usage_date ASC`,
        values,
      );
      return result.rows.map((row) => ({
        date: row.usage_date,
        inputTokens: toNumber(row.input_tokens),
        outputTokens: toNumber(row.output_tokens),
        totalTokens: toNumber(row.total_tokens),
        activeUsers: toNumber(row.active_users),
        estimatedTokens: toNumber(row.estimated_tokens),
        requests: toNumber(row.requests),
      }));
    },
    async countEvents(filters = {}) {
      const { where, values } = buildFilters(filters);
      const result = await pool.query(
        `SELECT count(*)::int AS total FROM usage_events ${where}`,
        values,
      );
      return toNumber(result.rows[0]?.total);
    },
    async getLatestReportedAt() {
      const result = await pool.query(`SELECT max(reported_at) AS last FROM usage_events`);
      return toIsoString(result.rows[0]?.last);
    },
    async byUser(filters = {}, limit = 10) {
      const { where, values } = buildFilters(filters, "e.");
      values.push(limit);
      const result = await pool.query(
        `SELECT e.account_id, a.username, a.display_name,
                COALESCE(sum(e.total_tokens), 0)::bigint AS total_tokens,
                count(*)::int AS requests
         FROM usage_events e JOIN accounts a ON a.id = e.account_id
         ${where}
         GROUP BY e.account_id, a.username, a.display_name
         ORDER BY total_tokens DESC
         LIMIT $${values.length}`,
        values,
      );
      return result.rows.map((row) => ({
        accountId: row.account_id,
        username: row.username,
        displayName: row.display_name,
        totalTokens: toNumber(row.total_tokens),
        requests: toNumber(row.requests),
      }));
    },
    async byModel(filters = {}, limit = 10) {
      const { where, values } = buildFilters(filters);
      values.push(limit);
      const result = await pool.query(
        `SELECT provider_id, model_id,
                COALESCE(sum(total_tokens), 0)::bigint AS total_tokens,
                count(*)::int AS requests
         FROM usage_events ${where}
         GROUP BY provider_id, model_id
         ORDER BY total_tokens DESC
         LIMIT $${values.length}`,
        values,
      );
      return result.rows.map((row) => ({
        providerId: row.provider_id,
        modelId: row.model_id,
        totalTokens: toNumber(row.total_tokens),
        requests: toNumber(row.requests),
      }));
    },
    async events(filters = {}, limit = 50, offset = 0) {
      const { where, values } = buildFilters(filters, "e.");
      values.push(limit, offset);
      const result = await pool.query(
        `SELECT e.id, e.account_id, a.username, a.display_name, e.session_id, e.request_id,
                e.source, e.provider_id, e.model_id, e.input_tokens, e.output_tokens,
                e.total_tokens, e.tool_calls, e.estimated, e.status_code, e.latency_ms,
                e.started_at, e.ended_at, e.reported_at
         FROM usage_events e JOIN accounts a ON a.id = e.account_id
         ${where}
         ORDER BY e.reported_at DESC, e.id DESC
         LIMIT $${values.length - 1} OFFSET $${values.length}`,
        values,
      );
      return result.rows.map((row) => ({
        id: Number(row.id),
        accountId: row.account_id,
        username: row.username,
        displayName: row.display_name,
        sessionId: row.session_id,
        requestId: row.request_id,
        source: row.source,
        providerId: row.provider_id,
        modelId: row.model_id,
        inputTokens: toNumber(row.input_tokens),
        outputTokens: toNumber(row.output_tokens),
        totalTokens: toNumber(row.total_tokens),
        toolCalls: toNumber(row.tool_calls),
        estimated: row.estimated === true,
        statusCode: row.status_code,
        latencyMs: row.latency_ms,
        startedAt: toIsoString(row.started_at),
        endedAt: toIsoString(row.ended_at),
        reportedAt: toIsoString(row.reported_at),
      }));
    },
    async exportRows(filters = {}, limit = 20_000) {
      return this.events(filters, limit, 0);
    },
    async purgeUsage(days) {
      const result = await pool.query(
        `DELETE FROM usage_events WHERE reported_at < now() - ($1::int * interval '1 day')`,
        [days],
      );
      await pool.query(
        `DELETE FROM usage_daily WHERE usage_date < (now() AT TIME ZONE 'UTC')::date - $1::int`,
        [days],
      );
      return result.rowCount;
    },
  };
}
