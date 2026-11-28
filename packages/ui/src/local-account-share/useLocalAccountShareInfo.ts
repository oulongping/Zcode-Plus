import { useCallback, useEffect, useRef, useState } from "react";
import type { LocalAccountShareInfo } from "@zcode/shared";
import { logger } from "@/logger.js";
import { useServices } from "@/hooks/useServices.js";
import type {
  UseLocalAccountShareInfoOptions,
  UseLocalAccountShareInfoResult,
} from "./contract.js";

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name || String(error);
  }
  return String(error);
}

/**
 * 读取本地账号服务的部署地址与注册开关。
 *
 * 仅供分享面板只读展示；不可用时面板保留任务分享入口。
 */
export function useLocalAccountShareInfo(
  options: UseLocalAccountShareInfoOptions = {},
): UseLocalAccountShareInfoResult {
  const { usageStatsService } = useServices();
  const enabled = options.enabled !== false;
  const [state, setState] = useState<Omit<UseLocalAccountShareInfoResult, "refresh">>({
    info: null,
    loading: false,
    error: null,
  });
  const requestVersionRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled) {
      return;
    }
    if (typeof usageStatsService.getLocalAccountShareInfo !== "function") {
      // 旧 Host 没有分享方法：明确暴露为不支持，避免面板静默变成空白。
      setState({ info: null, loading: false, error: "unsupported" });
      return;
    }
    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const info = await usageStatsService.getLocalAccountShareInfo();
      if (requestVersionRef.current !== requestVersion) {
        return;
      }
      setState({ info, loading: false, error: null });
    } catch (error) {
      if (requestVersionRef.current !== requestVersion) {
        return;
      }
      const message = getErrorMessage(error);
      logger.warn("[useLocalAccountShareInfo] 读取本地账号分享信息失败", { error: message });
      setState((current) => ({ ...current, loading: false, error: message }));
    }
  }, [enabled, usageStatsService]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { ...state, refresh };
}

export type { LocalAccountShareInfo };
