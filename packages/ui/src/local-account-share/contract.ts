/**
 * local-account-share-ui 对外契约：私有化部署分享面板与分享信息 hook。
 */
import type { LocalAccountShareInfo } from "@zcode/shared";

export interface UseLocalAccountShareInfoOptions {
  /** 为 false 时不发起读取；默认 true。 */
  enabled?: boolean;
}

export interface UseLocalAccountShareInfoResult {
  info: LocalAccountShareInfo | null;
  loading: boolean;
  error: string | null;
  refresh(): Promise<void>;
}

export interface LocalAccountShareDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** 当前任务 ID；为空时只提供邀请入口，不提供任务分享。 */
  activeTaskId?: string | null;
}
