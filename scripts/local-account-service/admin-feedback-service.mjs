/** 管理端反馈查询与状态流转。 */
import { FEEDBACK_STATUSES } from "./feedback.mjs";

const FEEDBACK_KINDS = new Set(["bug", "feature", "other"]);
const MAX_SEARCH_LENGTH = 200;

function requireStore(feedbackStore) {
  if (!feedbackStore) {
    throw new Error("反馈存储不可用");
  }
  return feedbackStore;
}

function normalizeFeedbackId(id) {
  const text = String(id ?? "").trim();
  if (!/^\d+$/u.test(text)) {
    throw new Error("反馈 ID 无效");
  }
  return text;
}

function normalizeFilters({ status = "", kind = "", search = "", page = 1, pageSize = 20 }) {
  return {
    status: FEEDBACK_STATUSES.has(status) ? status : "",
    kind: FEEDBACK_KINDS.has(kind) ? kind : "",
    search: String(search ?? "")
      .trim()
      .slice(0, MAX_SEARCH_LENGTH),
    page: Math.max(Number(page) || 1, 1),
    pageSize: Math.min(Math.max(Number(pageSize) || 20, 1), 100),
  };
}

function normalizeWebhookUrl(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return "";
  if (text.length > 500) {
    throw new Error("通知 Webhook 不能超过 500 个字符");
  }
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("unsupported protocol");
    }
  } catch {
    throw new Error("通知 Webhook 必须是 HTTP(S) 绝对地址或留空");
  }
  return text;
}

export function createAdminFeedbackOperations({ feedbackStore, adminStore, audit }) {
  const getFeedbackCounts = async () => {
    const store = requireStore(feedbackStore);
    const [open, inProgress, closed, total] = await Promise.all([
      store.countSubmissions({ status: "open" }),
      store.countSubmissions({ status: "in_progress" }),
      store.countSubmissions({ status: "closed" }),
      store.countSubmissions({}),
    ]);
    return { open, inProgress, closed, total };
  };

  return {
    getFeedbackCounts,

    async listFeedback(filters = {}) {
      const store = requireStore(feedbackStore);
      const normalized = normalizeFilters(filters);
      const offset = (normalized.page - 1) * normalized.pageSize;
      const [items, total, counts] = await Promise.all([
        store.querySubmissions({ ...normalized, limit: normalized.pageSize, offset }),
        store.countSubmissions(normalized),
        getFeedbackCounts(),
      ]);
      return {
        items,
        total,
        page: normalized.page,
        pageSize: normalized.pageSize,
        counts,
        filters: normalized,
      };
    },

    async getFeedbackDetail(id) {
      const store = requireStore(feedbackStore);
      const feedbackId = normalizeFeedbackId(id);
      const item = await store.getSubmission(feedbackId);
      if (!item) return null;
      return { ...item, attachments: await store.listAttachments(feedbackId) };
    },

    async getFeedbackAttachment(id) {
      const store = requireStore(feedbackStore);
      return store.getAttachment(normalizeFeedbackId(id));
    },

    async updateFeedbackStatus(id, status, actor, ip) {
      if (!FEEDBACK_STATUSES.has(status)) {
        throw new Error("反馈状态无效");
      }
      const feedbackId = normalizeFeedbackId(id);
      const store = requireStore(feedbackStore);
      const updated = await store.updateSubmissionStatus(feedbackId, status);
      if (!updated) {
        throw new Error("反馈不存在");
      }
      await audit(actor?.id ?? null, "feedback.status.update", {
        targetType: "feedback",
        targetId: String(id),
        detail: { status },
        ip,
      });
      // 只给通过 link token 关联了账号的反馈写通知；通知失败不能回滚状态流转。
      if (updated.accountId && typeof store.createStatusEvent === "function") {
        try {
          await store.createStatusEvent({
            submissionId: updated.id,
            accountId: updated.accountId,
            status,
            title: updated.title,
          });
        } catch (error) {
          console.warn("[local-account] feedback status event failed", {
            feedbackId: updated.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return updated;
    },

    async getFeedbackNotification() {
      if (!adminStore?.getSettings) return { webhookUrl: "" };
      const settings = await adminStore.getSettings();
      const stored = settings.feedback_notification ?? {};
      return {
        webhookUrl: typeof stored.webhookUrl === "string" ? stored.webhookUrl : "",
      };
    },

    async setFeedbackNotification(input, actor, ip) {
      const normalized = { webhookUrl: normalizeWebhookUrl(input?.webhookUrl) };
      await adminStore.setSetting("feedback_notification", normalized);
      await audit(actor?.id ?? null, "settings.feedback_notification.update", {
        detail: normalized,
        ip,
      });
      return normalized;
    },
  };
}
