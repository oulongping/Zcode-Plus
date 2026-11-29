import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import type {
  LocalAccountFeedbackNotification,
  LocalAccountFeedbackSubmissionView,
  UseLocalAccountFeedbackLinkTokenResult,
} from "./contract.js";
import { useLocalAccountFeedbackUiStore } from "./store.js";

const NOTIFICATION_POLL_INTERVAL_MS = 60_000;
const FIRST_POLL_DELAY_MS = 5_000;

/** 打开自建反馈页前换取 link token；失败时返回 null，调用方继续匿名提交。 */
export function useLocalAccountFeedbackLinkToken(): UseLocalAccountFeedbackLinkTokenResult {
  const services = useOptionalServices();
  const usageStatsService = services?.usageStatsService;
  const requestLinkToken = useCallback(async () => {
    if (
      !usageStatsService ||
      typeof usageStatsService.getLocalAccountFeedbackLinkToken !== "function"
    ) {
      return null;
    }
    try {
      return await usageStatsService.getLocalAccountFeedbackLinkToken();
    } catch {
      return null;
    }
  }, [usageStatsService]);
  return { requestLinkToken };
}

/** 把 link token 追加到反馈链接；非 http(s) 或 URL 非法时原样返回。 */
export function appendFeedbackLinkToken(url: string, token: string | null): string {
  if (!token) return url;
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has("feedback_token")) {
      parsed.searchParams.set("feedback_token", token);
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * 轮询当前账号未读的反馈状态通知并弹 toast。
 *
 * 轮询只提示并更新未读角标，不自动标记已读；用户打开「我的反馈」后才确认已读。
 * 单次会话内按事件 id 去重，避免重复弹窗；已读失败的未读事件下一轮会继续返回。
 */
export function useLocalAccountFeedbackNotifications(): void {
  const services = useOptionalServices();
  const { intl } = useZCodeIntl();
  const seenIdsRef = useRef(new Set<string>());
  const setUnreadNotifications = useLocalAccountFeedbackUiStore(
    (state) => state.setUnreadNotifications,
  );

  useEffect(() => {
    const usageStatsService = services?.usageStatsService;
    if (
      !usageStatsService ||
      typeof usageStatsService.getLocalAccountFeedbackNotifications !== "function"
    ) {
      return;
    }
    let active = true;
    let interval: ReturnType<typeof setInterval> | null = null;

    const poll = async () => {
      const startedAt = Date.now();
      let items: LocalAccountFeedbackNotification[];
      try {
        items = await usageStatsService.getLocalAccountFeedbackNotifications!();
      } catch {
        return;
      }
      if (!active) return;
      // 弹窗已确认已读时，丢弃更早发起、之后才返回的轮询结果，避免角标短暂复现。
      if (startedAt < useLocalAccountFeedbackUiStore.getState().clearedAt) return;
      setUnreadNotifications(items);
      for (const item of items) {
        if (seenIdsRef.current.has(item.id)) continue;
        seenIdsRef.current.add(item.id);
        const title =
          item.title.trim() || intl.formatMessage({ id: "feedback.statusNotification.untitled" });
        const status = intl.formatMessage({ id: `feedback.statusNotification.${item.status}` });
        toast(
          intl.formatMessage({ id: "feedback.statusNotification.message" }, { title, status }),
          {
            durationMs: 6000,
          },
        );
      }
    };

    const firstTimer = setTimeout(() => void poll(), FIRST_POLL_DELAY_MS);
    interval = setInterval(() => void poll(), NOTIFICATION_POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearTimeout(firstTimer);
      if (interval) clearInterval(interval);
    };
  }, [intl, services, setUnreadNotifications]);
}

/** 进入「我的反馈」后确认未读事件；返回 false 时保留角标，下一轮重试。 */
export async function acknowledgeLocalAccountFeedbackNotifications(service: {
  getLocalAccountFeedbackNotifications?(): Promise<LocalAccountFeedbackNotification[]>;
  markLocalAccountFeedbackNotificationsRead?(ids: string[]): Promise<number>;
}): Promise<boolean> {
  let items: LocalAccountFeedbackNotification[];
  try {
    items = (await service.getLocalAccountFeedbackNotifications?.()) ?? [];
  } catch {
    return false;
  }
  if (items.length === 0) return true;
  try {
    const updated = await service.markLocalAccountFeedbackNotificationsRead?.(
      items.map((item) => item.id),
    );
    return typeof updated === "number" && updated > 0;
  } catch {
    return false;
  }
}

export interface UseLocalAccountFeedbackSubmissionsResult {
  readonly items: LocalAccountFeedbackSubmissionView[];
  readonly loading: boolean;
  readonly error: string | null;
  refresh(): Promise<void>;
}

/** 读取当前账号的反馈列表；打开弹窗时按需加载。 */
export function useLocalAccountFeedbackSubmissions(
  enabled: boolean,
): UseLocalAccountFeedbackSubmissionsResult {
  const services = useOptionalServices();
  const usageStatsService = services?.usageStatsService;
  const [items, setItems] = useState<LocalAccountFeedbackSubmissionView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (
      !usageStatsService ||
      typeof usageStatsService.getLocalAccountFeedbackSubmissions !== "function"
    ) {
      setItems([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setItems(await usageStatsService.getLocalAccountFeedbackSubmissions());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, [usageStatsService]);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  return { items, loading, error, refresh };
}
