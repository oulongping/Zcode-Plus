/**
 * 本地账号反馈状态通知。
 *
 * 反馈页通过短时效 link token 关联登录账号；管理端改状态后写入未读事件。
 * 客户端轮询未读列表并展示，再调用 read 标记已读。轮询失败不打扰用户。
 */
import type { ApiClient, ZCodeJwtTokenResolver } from "@zcode/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { isPrivateEndpoint } from "./sync.js";

const log = createServiceLogger("local-account-feedback");
const FEEDBACK_STATUSES = new Set<LocalAccountFeedbackStatus>(["open", "in_progress", "closed"]);
const FEEDBACK_KINDS = new Set<LocalAccountFeedbackKind>(["bug", "feature", "other"]);

export type LocalAccountFeedbackStatus = "open" | "in_progress" | "closed";
export type LocalAccountFeedbackKind = "bug" | "feature" | "other";

export interface LocalAccountFeedbackNotification {
  readonly id: string;
  readonly submissionId: string;
  readonly status: LocalAccountFeedbackStatus;
  readonly title: string;
  readonly createdAt: string;
}

export interface LocalAccountFeedbackSubmission {
  readonly id: string;
  readonly kind: LocalAccountFeedbackKind;
  readonly title: string;
  readonly status: LocalAccountFeedbackStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly unread: boolean;
}

export interface LocalAccountFeedbackProvider {
  /** 打开反馈页前换取；失败时调用方降级为匿名反馈链接。 */
  getLinkToken(): Promise<string>;
  /** 当前账号未读状态事件；不可用时返回空数组。 */
  listNotifications(): Promise<LocalAccountFeedbackNotification[]>;
  /** 标记已读；返回实际更新条数。 */
  markNotificationsRead(ids: string[]): Promise<number>;
  /** 当前账号提交的反馈；失败时抛错，由「我的反馈」展示重试。 */
  listSubmissions(): Promise<LocalAccountFeedbackSubmission[]>;
}

export interface LocalAccountFeedbackProviderOptions {
  readonly apiClient: ApiClient;
  readonly resolveEndpointOrigin: () => string | Promise<string>;
  readonly loadZcodeJwtToken: ZCodeJwtTokenResolver;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function mapNotification(value: unknown): LocalAccountFeedbackNotification | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const status = readString(item.status) as LocalAccountFeedbackStatus;
  if (!FEEDBACK_STATUSES.has(status)) return null;
  const id = readString(item.id);
  const submissionId = readString(item.submission_id);
  if (!id || !submissionId) return null;
  return {
    id,
    submissionId,
    status,
    title: readString(item.title),
    createdAt: readString(item.created_at),
  };
}

function mapSubmission(value: unknown): LocalAccountFeedbackSubmission | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const status = readString(item.status) as LocalAccountFeedbackStatus;
  if (!FEEDBACK_STATUSES.has(status)) return null;
  const kindRaw = readString(item.kind) as LocalAccountFeedbackKind;
  const id = readString(item.id);
  if (!id) return null;
  return {
    id,
    kind: FEEDBACK_KINDS.has(kindRaw) ? kindRaw : "other",
    title: readString(item.title),
    status,
    createdAt: readString(item.created_at),
    updatedAt: readString(item.updated_at),
    unread: item.unread === true,
  };
}

export function createLocalAccountFeedbackProvider(
  options: LocalAccountFeedbackProviderOptions,
): LocalAccountFeedbackProvider {
  async function resolveSession(): Promise<{ token: string; origin: string } | null> {
    const token = (await options.loadZcodeJwtToken())?.trim();
    if (!token) return null;
    const origin = (await options.resolveEndpointOrigin()).trim();
    if (!origin || !isPrivateEndpoint(origin)) return null;
    return { token, origin };
  }

  async function request(
    path: string,
    init: { method: string; body?: string },
  ): Promise<Response | null> {
    const session = await resolveSession();
    if (!session) return null;
    return options.apiClient.request(new URL(path, session.origin).href, {
      method: init.method,
      headers: {
        authorization: `Bearer ${session.token}`,
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      ...(init.body ? { body: init.body } : {}),
    });
  }

  return {
    async getLinkToken() {
      const response = await request("/api/v1/feedback/link-token", { method: "POST" });
      if (!response?.ok) {
        log.warn(undefined, "获取反馈 link token 失败", { status: response?.status ?? null });
        throw new Error("feedback link token unavailable");
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new Error("feedback link token invalid");
      }
      const token = readString((body as { data?: { token?: unknown } } | null)?.data?.token);
      if (!token) {
        throw new Error("feedback link token invalid");
      }
      return token;
    },

    async listNotifications() {
      let response: Response | null;
      try {
        response = await request("/api/v1/me/feedback-notifications", { method: "GET" });
      } catch (error) {
        log.warn(undefined, "读取反馈通知失败", {
          error: error instanceof Error ? error.message : String(error),
        });
        return [];
      }
      if (!response?.ok) {
        if (
          response &&
          response.status !== 401 &&
          response.status !== 403 &&
          response.status !== 404
        ) {
          log.warn(undefined, "读取反馈通知失败", { status: response.status });
        }
        return [];
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return [];
      }
      const items = (body as { data?: { items?: unknown } } | null)?.data?.items;
      if (!Array.isArray(items)) return [];
      return items
        .map(mapNotification)
        .filter((item): item is LocalAccountFeedbackNotification => item != null);
    },

    async listSubmissions() {
      let response: Response | null;
      try {
        response = await request("/api/v1/me/feedback-submissions", { method: "GET" });
      } catch (error) {
        log.warn(undefined, "读取我的反馈失败", {
          error: error instanceof Error ? error.message : String(error),
        });
        throw new Error("feedback submissions unavailable");
      }
      if (!response?.ok) {
        if (
          response &&
          response.status !== 401 &&
          response.status !== 403 &&
          response.status !== 404
        ) {
          log.warn(undefined, "读取我的反馈失败", { status: response.status });
        }
        throw new Error(`feedback submissions HTTP ${response?.status ?? "unknown"}`);
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new Error("feedback submissions invalid");
      }
      const items = (body as { data?: { items?: unknown } } | null)?.data?.items;
      if (!Array.isArray(items)) return [];
      return items
        .map(mapSubmission)
        .filter((item): item is LocalAccountFeedbackSubmission => item != null);
    },

    async markNotificationsRead(ids) {
      const values = Array.isArray(ids) ? ids.filter((id) => typeof id === "string" && id) : [];
      if (values.length === 0) return 0;
      let response: Response | null;
      try {
        response = await request("/api/v1/me/feedback-notifications/read", {
          method: "POST",
          body: JSON.stringify({ ids: values.slice(0, 50) }),
        });
      } catch {
        return 0;
      }
      if (!response?.ok) return 0;
      try {
        const body = (await response.json()) as { data?: { updated?: unknown } };
        return Number(body?.data?.updated ?? 0) || 0;
      } catch {
        return 0;
      }
    },
  };
}
