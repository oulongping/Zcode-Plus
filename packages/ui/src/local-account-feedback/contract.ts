/**
 * 本地账号反馈通知的 UI 契约。
 *
 * 反馈是否关联账号由服务端 link token 决定；本模块只负责取 token、轮询未读状态、
 * 展示提示与「我的反馈」列表。
 */
export type LocalAccountFeedbackStatus = "open" | "in_progress" | "closed";
export type LocalAccountFeedbackKind = "bug" | "feature" | "other";

/** 与服务层返回值结构一致；UI 只在 contract 中声明，避免直接依赖 services 实现。 */
export interface LocalAccountFeedbackNotification {
  readonly id: string;
  readonly submissionId: string;
  readonly status: LocalAccountFeedbackStatus;
  readonly title: string;
  readonly createdAt: string;
}

/** 当前账号提交的反馈；unread 表示存在未读状态事件。 */
export interface LocalAccountFeedbackSubmissionView {
  readonly id: string;
  readonly kind: LocalAccountFeedbackKind;
  readonly title: string;
  readonly status: LocalAccountFeedbackStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly unread: boolean;
}

export interface LocalAccountFeedbackNotificationMessage {
  readonly id: string;
  readonly status: LocalAccountFeedbackStatus;
  readonly title: string;
}

export interface UseLocalAccountFeedbackLinkTokenResult {
  /** 失败或非本地账号部署时返回 null，调用方继续打开匿名反馈链接。 */
  requestLinkToken(): Promise<string | null>;
}
