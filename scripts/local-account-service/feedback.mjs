/**
 * 私有化部署的内置反馈表单与提交存储。
 * 表单写入自建 PostgreSQL，不请求官方反馈接口；接口失败时至少保留内容校验与限流。
 */
import { randomBytes } from "node:crypto";
import {
  readClientIp,
  readFormBody,
  readJsonBody,
  sendHtml,
  sendJson,
  sendRedirect,
} from "./http-utils.mjs";
import { escapeHtml, renderPage } from "./pages.mjs";
import { notifyFeedback, resolveFeedbackWebhook } from "./feedback-notifications.mjs";
import { readLocalAccountToken } from "./tokens.mjs";

const FEEDBACK_KINDS = new Set(["bug", "feature", "other"]);
export const FEEDBACK_STATUSES = new Set(["open", "in_progress", "closed"]);
/** 客户端打开反馈页前换取；只用于把反馈关联到登录账号，不授予其他权限。 */
export const FEEDBACK_LINK_TOKEN_TYP = "feedback-link";
export const FEEDBACK_LINK_TOKEN_TTL_SECONDS = 10 * 60;
const MIN_CONTENT_LENGTH = 5;
const MAX_CONTENT_LENGTH = 4000;
const MAX_TITLE_LENGTH = 120;
const MAX_CONTACT_LENGTH = 200;
const MAX_SHORT_FIELD_LENGTH = 500;
const MAX_VERSION_LENGTH = 64;
const LOCALE_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u;

const FEEDBACK_KIND_LABELS = {
  bug: "问题反馈",
  feature: "产品建议",
  other: "其他",
};

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : String(value ?? "");
}

function mapFeedbackRow(row) {
  return {
    id: String(row.id),
    kind: row.kind,
    title: row.title ?? "",
    content: row.content,
    contact: row.contact ?? "",
    locale: row.locale ?? "",
    pageUrl: row.page_url ?? "",
    appVersion: row.app_version ?? "",
    platform: row.platform ?? "",
    ip: row.ip ?? "",
    accountId: row.account_id ?? null,
    status: row.status,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapStatusEventRow(row) {
  return {
    id: String(row.id),
    submissionId: String(row.submission_id),
    accountId: row.account_id,
    status: row.status,
    title: row.title ?? "",
    createdAt: toIsoString(row.created_at),
    readAt: row.read_at == null ? null : toIsoString(row.read_at),
  };
}

function normalizeStatusEventIds(ids) {
  const values = Array.isArray(ids) ? ids : [];
  return values
    .map((value) => Number(value))
    .filter((value) => Number.isSafeInteger(value) && value > 0)
    .slice(0, 50);
}

function mapAttachmentRow(row) {
  return {
    id: String(row.id),
    draftId: row.draft_id,
    submissionId: row.submission_id == null ? null : String(row.submission_id),
    objectKey: row.object_key,
    fileName: row.file_name,
    contentType: row.content_type ?? "application/octet-stream",
    size: Number(row.size ?? 0),
    createdAt: toIsoString(row.created_at),
  };
}

function buildFilterClause({ status = "", kind = "", search = "" } = {}) {
  const clauses = [];
  const params = [];
  if (status) {
    params.push(status);
    clauses.push(`status = $${params.length}`);
  }
  if (kind) {
    params.push(kind);
    clauses.push(`kind = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    const ref = `$${params.length}`;
    clauses.push(
      `(COALESCE(title, '') ILIKE ${ref} OR content ILIKE ${ref} OR COALESCE(contact, '') ILIKE ${ref})`,
    );
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

export function createPostgresFeedbackStore({ pool, now = Date.now }) {
  return {
    async insertSubmission(input) {
      const result = await pool.query(
        `INSERT INTO feedback_submissions
           (kind, title, content, contact, locale, page_url, app_version, platform, ip, account_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'open')
         RETURNING id, created_at`,
        [
          input.kind,
          input.title || null,
          input.content,
          input.contact || null,
          input.locale || null,
          input.pageUrl || null,
          input.appVersion || null,
          input.platform || null,
          input.ip || null,
          input.accountId || null,
        ],
      );
      const row = result.rows[0];
      return {
        id: String(row.id),
        createdAt: new Date(row.created_at ?? now()).toISOString(),
      };
    },
    async querySubmissions({ status = "", kind = "", search = "", limit = 50, offset = 0 } = {}) {
      const filter = buildFilterClause({ status, kind, search });
      const result = await pool.query(
        `SELECT * FROM feedback_submissions ${filter.sql}
         ORDER BY created_at DESC, id DESC
         LIMIT $${filter.params.length + 1} OFFSET $${filter.params.length + 2}`,
        [...filter.params, limit, offset],
      );
      return result.rows.map(mapFeedbackRow);
    },
    async countSubmissions({ status = "", kind = "", search = "" } = {}) {
      const filter = buildFilterClause({ status, kind, search });
      const result = await pool.query(
        `SELECT count(*)::int AS total FROM feedback_submissions ${filter.sql}`,
        filter.params,
      );
      return Number(result.rows[0]?.total ?? 0);
    },
    async getSubmission(id) {
      const result = await pool.query(`SELECT * FROM feedback_submissions WHERE id = $1`, [id]);
      return result.rows[0] ? mapFeedbackRow(result.rows[0]) : null;
    },
    async listAccountSubmissions(accountId, limit = 50) {
      const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
      const result = await pool.query(
        `SELECT s.*,
           EXISTS (
             SELECT 1 FROM feedback_status_events e
             WHERE e.submission_id = s.id AND e.account_id = $1 AND e.read_at IS NULL
           ) AS unread
         FROM feedback_submissions s
         WHERE s.account_id = $1
         ORDER BY s.updated_at DESC, s.id DESC
         LIMIT $2`,
        [accountId, safeLimit],
      );
      return result.rows.map((row) => ({ ...mapFeedbackRow(row), unread: row.unread === true }));
    },
    async updateSubmissionStatus(id, status) {
      const result = await pool.query(
        `UPDATE feedback_submissions
         SET status = $2, updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [id, status],
      );
      return result.rows[0] ? mapFeedbackRow(result.rows[0]) : null;
    },
    async createStatusEvent(input) {
      const result = await pool.query(
        `INSERT INTO feedback_status_events (submission_id, account_id, status, title)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [input.submissionId, input.accountId, input.status, input.title || null],
      );
      return mapStatusEventRow(result.rows[0]);
    },
    async listUnreadStatusEvents(accountId, limit = 20) {
      const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
      const result = await pool.query(
        `SELECT * FROM feedback_status_events
         WHERE account_id = $1 AND read_at IS NULL
         ORDER BY created_at ASC, id ASC
         LIMIT $2`,
        [accountId, safeLimit],
      );
      return result.rows.map(mapStatusEventRow);
    },
    async markStatusEventsRead(accountId, ids) {
      const eventIds = normalizeStatusEventIds(ids);
      if (eventIds.length === 0) {
        return 0;
      }
      const result = await pool.query(
        `UPDATE feedback_status_events
         SET read_at = now()
         WHERE account_id = $1 AND id = ANY($2::bigint[]) AND read_at IS NULL`,
        [accountId, eventIds],
      );
      return Number(result.rowCount ?? 0);
    },
    async createAttachment(input) {
      const result = await pool.query(
        `INSERT INTO feedback_attachments
           (draft_id, object_key, file_name, content_type, size)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [input.draftId, input.objectKey, input.fileName, input.contentType, input.size],
      );
      return mapAttachmentRow(result.rows[0]);
    },
    async linkAttachments({ draftId, submissionId }) {
      const result = await pool.query(
        `UPDATE feedback_attachments
         SET submission_id = $2
         WHERE draft_id = $1 AND submission_id IS NULL
         RETURNING *`,
        [draftId, submissionId],
      );
      return result.rows.map(mapAttachmentRow);
    },
    async listAttachments(submissionId) {
      const result = await pool.query(
        `SELECT * FROM feedback_attachments
         WHERE submission_id = $1
         ORDER BY created_at ASC, id ASC`,
        [submissionId],
      );
      return result.rows.map(mapAttachmentRow);
    },
    async getAttachment(id) {
      const result = await pool.query(`SELECT * FROM feedback_attachments WHERE id = $1`, [id]);
      return result.rows[0] ? mapAttachmentRow(result.rows[0]) : null;
    },
    async countAttachments({ draftId }) {
      const result = await pool.query(
        `SELECT count(*)::int AS total FROM feedback_attachments WHERE draft_id = $1`,
        [draftId],
      );
      return Number(result.rows[0]?.total ?? 0);
    },
  };
}

export function createMemoryFeedbackStore({ now = Date.now } = {}) {
  const rows = [];
  const attachments = [];
  const statusEvents = [];
  let nextId = 1;
  let nextAttachmentId = 1;
  let nextStatusEventId = 1;
  const matches = (row, { status = "", kind = "", search = "" } = {}) => {
    if (status && row.status !== status) return false;
    if (kind && row.kind !== kind) return false;
    if (!search) return true;
    const needle = search.toLowerCase();
    return [row.title, row.content, row.contact].some((value) =>
      String(value ?? "")
        .toLowerCase()
        .includes(needle),
    );
  };
  return {
    async insertSubmission(input) {
      const id = String(nextId);
      nextId += 1;
      const timestamp = new Date(now()).toISOString();
      rows.push({
        id,
        kind: input.kind,
        title: input.title ?? "",
        content: input.content,
        contact: input.contact ?? "",
        locale: input.locale ?? "",
        pageUrl: input.pageUrl ?? "",
        appVersion: input.appVersion ?? "",
        platform: input.platform ?? "",
        ip: input.ip ?? "",
        accountId: input.accountId ?? null,
        status: "open",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      return { id, createdAt: timestamp };
    },
    async querySubmissions({ status, kind, search, limit = 50, offset = 0 } = {}) {
      return rows
        .filter((row) => matches(row, { status, kind, search }))
        .sort((left, right) => right.id.localeCompare(left.id, "en", { numeric: true }))
        .slice(offset, offset + limit)
        .map((row) => ({ ...row }));
    },
    async countSubmissions(filters = {}) {
      return rows.filter((row) => matches(row, filters)).length;
    },
    async getSubmission(id) {
      const row = rows.find((item) => item.id === String(id));
      return row ? { ...row } : null;
    },
    async listAccountSubmissions(accountId, limit = 50) {
      const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
      return rows
        .filter((row) => row.accountId === accountId)
        .sort((left, right) => {
          const delta = String(right.updatedAt).localeCompare(String(left.updatedAt));
          return delta !== 0 ? delta : Number(right.id) - Number(left.id);
        })
        .slice(0, safeLimit)
        .map((row) => ({
          ...row,
          unread: statusEvents.some(
            (event) =>
              event.submissionId === row.id &&
              event.accountId === accountId &&
              event.readAt == null,
          ),
        }));
    },
    async updateSubmissionStatus(id, status) {
      const row = rows.find((item) => item.id === String(id));
      if (!row) return null;
      row.status = status;
      row.updatedAt = new Date(now()).toISOString();
      return { ...row };
    },
    async createStatusEvent(input) {
      const record = {
        id: String(nextStatusEventId),
        submissionId: String(input.submissionId),
        accountId: input.accountId,
        status: input.status,
        title: input.title ?? "",
        createdAt: new Date(now()).toISOString(),
        readAt: null,
      };
      nextStatusEventId += 1;
      statusEvents.push(record);
      return { ...record };
    },
    async listUnreadStatusEvents(accountId, limit = 20) {
      const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
      return statusEvents
        .filter((item) => item.accountId === accountId && item.readAt == null)
        .slice(0, safeLimit)
        .map((item) => ({ ...item }));
    },
    async markStatusEventsRead(accountId, ids) {
      const eventIds = new Set(normalizeStatusEventIds(ids).map(String));
      let updated = 0;
      for (const item of statusEvents) {
        if (item.accountId === accountId && item.readAt == null && eventIds.has(item.id)) {
          item.readAt = new Date(now()).toISOString();
          updated += 1;
        }
      }
      return updated;
    },
    async createAttachment(input) {
      const record = {
        id: String(nextAttachmentId),
        draftId: input.draftId,
        submissionId: null,
        objectKey: input.objectKey,
        fileName: input.fileName,
        contentType: input.contentType,
        size: input.size,
        createdAt: new Date(now()).toISOString(),
      };
      nextAttachmentId += 1;
      attachments.push(record);
      return { ...record };
    },
    async linkAttachments({ draftId, submissionId }) {
      const linked = attachments.filter(
        (item) => item.draftId === draftId && item.submissionId === null,
      );
      for (const item of linked) item.submissionId = String(submissionId);
      return linked.map((item) => ({ ...item }));
    },
    async listAttachments(submissionId) {
      return attachments
        .filter((item) => item.submissionId === String(submissionId))
        .map((item) => ({ ...item }));
    },
    async getAttachment(id) {
      const record = attachments.find((item) => item.id === String(id));
      return record ? { ...record } : null;
    },
    async countAttachments({ draftId }) {
      return attachments.filter((item) => item.draftId === draftId).length;
    },
    listSubmissions() {
      return rows.map((row) => ({ ...row }));
    },
  };
}

/** PostgreSQL 账号存储复用同一个连接池；其他测试/演示存储退回内存实现。 */
export function createFeedbackStore({ accountStore, now = Date.now } = {}) {
  return accountStore?.pool
    ? createPostgresFeedbackStore({ pool: accountStore.pool, now })
    : createMemoryFeedbackStore({ now });
}

function readField(body, key) {
  const value = body instanceof URLSearchParams ? body.get(key) : body?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function readValues(body) {
  const kindRaw = readField(body, "type") || readField(body, "kind");
  return {
    kind: FEEDBACK_KINDS.has(kindRaw) ? kindRaw : "other",
    title: readField(body, "title"),
    content: readField(body, "content"),
    contact: readField(body, "contact"),
    locale: readField(body, "locale"),
    pageUrl: readField(body, "page") || readField(body, "page_url"),
    appVersion: readField(body, "app_version") || readField(body, "appVersion"),
    platform: readField(body, "platform"),
    draftId: readField(body, "draft_id"),
    feedbackToken: readField(body, "feedback_token"),
    website: readField(body, "website"),
  };
}

/** 校验反馈 link token；无效或过期时按匿名提交处理，不阻断反馈入库。 */
async function resolveFeedbackAccountId(body, context) {
  const token = readField(body, "feedback_token");
  if (!token) {
    return null;
  }
  const payload = readLocalAccountToken(token, { now: context.now?.() ?? Date.now() });
  if (!payload || payload.typ !== FEEDBACK_LINK_TOKEN_TYP) {
    return null;
  }
  const account = await context.accountStore?.getById?.(payload.sub);
  if (!account || account.disabled) {
    return null;
  }
  return account.id;
}

function validateValues(values) {
  const contentLength = Array.from(values.content).length;
  if (contentLength < MIN_CONTENT_LENGTH) {
    return "请填写至少 5 个字符的反馈内容";
  }
  if (contentLength > MAX_CONTENT_LENGTH) {
    return `反馈内容不能超过 ${MAX_CONTENT_LENGTH} 个字符`;
  }
  if (values.title.length > MAX_TITLE_LENGTH) {
    return `标题不能超过 ${MAX_TITLE_LENGTH} 个字符`;
  }
  if (values.contact.length > MAX_CONTACT_LENGTH) {
    return `联系方式不能超过 ${MAX_CONTACT_LENGTH} 个字符`;
  }
  if (values.pageUrl.length > MAX_SHORT_FIELD_LENGTH) {
    return "页面地址过长";
  }
  if (values.appVersion.length > MAX_VERSION_LENGTH) {
    return "客户端版本过长";
  }
  if (values.platform.length > MAX_VERSION_LENGTH) {
    return "平台信息过长";
  }
  if (values.locale && !LOCALE_PATTERN.test(values.locale)) {
    return "语言标识格式不正确";
  }
  return null;
}

function hiddenFields(values) {
  const hidden = (name, value) =>
    value ? `<input type="hidden" name="${name}" value="${escapeHtml(value)}">` : "";
  return [
    hidden("draft_id", values.draftId),
    hidden("feedback_token", values.feedbackToken),
    hidden("locale", values.locale),
    hidden("page", values.pageUrl),
    hidden("app_version", values.appVersion),
    hidden("platform", values.platform),
  ].join("\n  ");
}

export function renderFeedbackPage({ values = {}, error } = {}) {
  const kind = FEEDBACK_KINDS.has(values.kind) ? values.kind : "bug";
  const draftId = values.draftId || randomBytes(16).toString("hex");
  const options = [...FEEDBACK_KINDS]
    .map(
      (value) =>
        `<option value="${value}"${value === kind ? " selected" : ""}>${FEEDBACK_KIND_LABELS[value]}</option>`,
    )
    .join("");
  return renderPage(
    "Zcode-Plus 反馈",
    `<h1>反馈</h1>
<p class="hint">反馈会提交到内部账号服务的数据库，不会发送到官方服务。</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/api/feedback">
  <div class="honeypot">
    <label for="website">网站</label>
    <input id="website" name="website" tabindex="-1" autocomplete="off">
  </div>
  ${hiddenFields({ ...values, draftId })}
  <label for="type">类型</label>
  <select id="type" name="type">${options}</select>
  <label for="title">标题（可选）</label>
  <input id="title" name="title" value="${escapeHtml(values.title ?? "")}" maxlength="${MAX_TITLE_LENGTH}">
  <label for="content">详细描述</label>
  <textarea id="content" name="content" rows="8" maxlength="${MAX_CONTENT_LENGTH}" required>${escapeHtml(values.content ?? "")}</textarea>
  <label for="contact">联系方式（可选）</label>
  <input id="contact" name="contact" value="${escapeHtml(values.contact ?? "")}" maxlength="${MAX_CONTACT_LENGTH}" autocomplete="email">
  <label for="feedback-attachment">截图或日志（可选）</label>
  <input id="feedback-attachment" type="file" multiple data-feedback-attachment-input accept=".png,.jpg,.jpeg,.webp,.gif,.txt,.log,.json,.zip">
  <span class="hint">最多 5 个；图片 5MB，文本 2MB，zip 10MB。需要浏览器启用 JavaScript。</span>
  <div class="hint" data-feedback-attachment-list></div>
  <div class="error" data-feedback-attachment-status></div>
  <button type="submit">提交反馈</button>
</form>
<script>
(function () {
  var form = document.querySelector('form[action="/api/feedback"]');
  if (!form) return;
  var draftInput = form.querySelector('input[name="draft_id"]');
  var fileInput = form.querySelector('[data-feedback-attachment-input]');
  var list = form.querySelector('[data-feedback-attachment-list]');
  var status = form.querySelector('[data-feedback-attachment-status]');
  var uploading = 0;
  fileInput.addEventListener('change', function () {
    var files = Array.prototype.slice.call(fileInput.files || []);
    fileInput.value = '';
    files.forEach(function (file) {
      if (!draftInput.value) return;
      uploading += 1;
      status.textContent = '附件上传中…';
      fetch('/api/feedback/attachments', {
        method: 'POST',
        headers: {
          'content-type': file.type || 'application/octet-stream',
          'x-draft-id': draftInput.value,
          'x-file-name': encodeURIComponent(file.name)
        },
        body: file
      }).then(function (response) {
        return response.json().then(function (payload) {
          if (!response.ok || payload.code !== 0) {
            throw new Error(payload.msg || ('HTTP ' + response.status));
          }
          return payload.data.attachment;
        });
      }).then(function (attachment) {
        var item = document.createElement('div');
        item.textContent = '已上传：' + attachment.fileName;
        list.appendChild(item);
        status.textContent = '';
      }).catch(function (error) {
        status.textContent = '附件上传失败：' + (error && error.message ? error.message : error);
      }).finally(function () {
        uploading -= 1;
        if (uploading === 0 && !status.textContent) status.textContent = '';
      });
    });
  });
  form.addEventListener('submit', function (event) {
    if (uploading > 0) {
      event.preventDefault();
      status.textContent = '附件仍在上传，请稍候再提交。';
    }
  });
})();
</script>`,
  );
}

export function renderFeedbackSuccessPage() {
  return renderPage(
    "Zcode-Plus 反馈已提交",
    `<h1>反馈已提交</h1>
<p>感谢你的反馈，内部管理员会尽快处理。</p>
<p class="hint">可以关闭此页面，返回 Zcode-Plus。</p>`,
  );
}

function readQueryValues(url) {
  return {
    kind: url.searchParams.get("kind")?.trim() ?? "",
    title: (url.searchParams.get("title")?.trim() ?? "").slice(0, MAX_TITLE_LENGTH),
    content: (url.searchParams.get("content")?.trim() ?? "").slice(0, MAX_CONTENT_LENGTH),
    feedbackToken: url.searchParams.get("feedback_token")?.trim() ?? "",
    locale: url.searchParams.get("locale")?.trim() ?? "",
    pageUrl: url.searchParams.get("page")?.trim() ?? "",
    appVersion: url.searchParams.get("app_version")?.trim() ?? "",
    platform: url.searchParams.get("platform")?.trim() ?? "",
  };
}

export function handleFeedbackGet({ url, response }) {
  if (url.searchParams.get("submitted") === "1") {
    sendHtml(response, 200, renderFeedbackSuccessPage());
    return;
  }
  sendHtml(response, 200, renderFeedbackPage({ values: readQueryValues(url) }));
}

function isJsonRequest(request) {
  const contentType = String(request.headers["content-type"] ?? "");
  return contentType.includes("application/json");
}

async function readFeedbackBody(request, isJson) {
  return isJson ? readJsonBody(request) : readFormBody(request);
}

function respondFailure(response, status, message, { isJson, values }) {
  if (isJson) {
    sendJson(response, status, { code: status, msg: message });
    return;
  }
  sendHtml(response, status, renderFeedbackPage({ values, error: message }));
}

export async function handleFeedbackPost({ request, response, context }) {
  const isJson = isJsonRequest(request);
  const ip = readClientIp(request);
  if (context.feedbackLimiter.isBlocked(ip)) {
    respondFailure(response, 429, "提交过于频繁，请稍后再试", { isJson, values: {} });
    return;
  }
  context.feedbackLimiter.recordFailure(ip);

  let body;
  try {
    body = await readFeedbackBody(request, isJson);
  } catch {
    respondFailure(response, 400, "请求内容不合法", { isJson, values: {} });
    return;
  }

  const values = readValues(body);
  // 隐藏字段只用于拦截自动填充的机器人；命中后按成功处理，不写库也不提示。
  if (values.website) {
    if (isJson) {
      sendJson(response, 200, { code: 0, msg: "", data: { stored: false } });
    } else {
      sendRedirect(response, "/feedback?submitted=1", 303);
    }
    return;
  }

  const error = validateValues(values);
  if (error) {
    respondFailure(response, 400, error, { isJson, values });
    return;
  }

  try {
    const accountId = await resolveFeedbackAccountId(body, context);
    const saved = await context.feedbackStore.insertSubmission({ ...values, ip, accountId });
    let attachments = [];
    if (/^[a-f0-9]{16,64}$/u.test(values.draftId)) {
      try {
        attachments = await context.feedbackStore.linkAttachments({
          draftId: values.draftId,
          submissionId: saved.id,
        });
      } catch (error) {
        console.warn("[local-account] feedback attachment link failed", {
          feedbackId: saved.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const notificationSettings = await context.adminService
      ?.getFeedbackNotification?.()
      .catch(() => null);
    const webhookUrl = resolveFeedbackWebhook({
      env: context.env,
      settings: notificationSettings,
    });
    if (webhookUrl) {
      void notifyFeedback({
        webhookUrl,
        fetchImpl: context.fetchImpl,
        feedback: {
          id: saved.id,
          kind: values.kind,
          title: values.title,
          content: values.content,
          contact: values.contact,
          locale: values.locale,
          pageUrl: values.pageUrl,
          appVersion: values.appVersion,
          platform: values.platform,
          createdAt: saved.createdAt,
        },
        attachments,
      });
    }
    if (isJson) {
      sendJson(response, 200, { code: 0, msg: "", data: { id: saved.id } });
    } else {
      sendRedirect(response, "/feedback?submitted=1", 303);
    }
  } catch (error_) {
    console.error(
      "[local-account] feedback insert failed",
      error_ instanceof Error ? error_.message : String(error_),
    );
    respondFailure(response, 500, "反馈提交失败，请稍后再试", { isJson, values });
  }
}
