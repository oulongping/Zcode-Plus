import { useCallback, useEffect, useRef, useState } from "react";
import { logger } from "@/logger.js";
import { useServices } from "@/hooks/useServices.js";
import type {
  UseLocalAccountQuotaOptions,
  UseLocalAccountQuotaResult,
} from "./contract.js";

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name || String(error);
  }
  return String(error);
}

/**
 * 读取本地账号服务的账号/组织额度快照。
 *
 * 只用于设置页只读展示；额度是否超限仍由网关在请求时判定。
 */
export function useLocalAccountQuota(
  options: UseLocalAccountQuotaOptions = {},
): UseLocalAccountQuotaResult {
  const { usageStatsService } = useServices();
  const enabled = options.enabled !== false;
  const [state, setState] = useState<Omit<UseLocalAccountQuotaResult, "refresh">>({
    snapshot: null,
    loading: false,
    error: null,
  });
  const requestVersionRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled || typeof usageStatsService.getLocalAccountQuota !== "function") {
      return;
    }
    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const snapshot = await usageStatsService.getLocalAccountQuota();
      if (requestVersionRef.current !== requestVersion) {
        return;
      }
      setState({ snapshot, loading: false, error: null });
    } catch (error) {
      if (requestVersionRef.current !== requestVersion) {
        return;
      }
      const message = getErrorMessage(error);
      logger.warn("[useLocalAccountQuota] 读取本地账号额度失败", { error: message });
      setState((current) => ({ ...current, loading: false, error: message }));
    }
  }, [enabled, usageStatsService]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { ...state, refresh };
}
