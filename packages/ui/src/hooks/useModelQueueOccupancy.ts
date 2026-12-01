import { useEffect, useSyncExternalStore } from "react";
import type { IProviderSettingsService } from "@zcode/services";
import type { ZCodeQueueOccupancySnapshot } from "@zcode/shared";
import { logger } from "@/logger.js";
import { useServices } from "@/hooks/useServices.js";
import { useConfirmDialogStore } from "@/store/confirmDialogStore.js";

/** UI 侧缓存窗口：5 秒内不重复探测，60 秒内失败仍可展示旧快照。 */
export const MODEL_QUEUE_OCCUPANCY_FRESH_MS = 5_000;
export const MODEL_QUEUE_OCCUPANCY_USABLE_MS = 60_000;
/** 发送前缓存超过 15 秒才补一次短探测。 */
export const MODEL_QUEUE_OCCUPANCY_SEND_MAX_AGE_MS = 15_000;
export const MODEL_QUEUE_OCCUPANCY_SEND_TIMEOUT_MS = 1_500;
const SEND_ANYWAY_TTL_MS = 5 * 60_000;

interface OccupancyStoreEntry {
  snapshot: ZCodeQueueOccupancySnapshot | null;
  /** 快照真正生成的时间；失败不推进，避免把旧数据续命。 */
  loadedAt: number;
  /** 最近一次探测完成的时间；用于节流失败后的重复请求。 */
  checkedAt: number;
  loading: boolean;
}

export interface ModelQueueOccupancyTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  providerId: string;
  modelId: string;
}

export interface ModelQueueOccupancyReadResult {
  snapshot: ZCodeQueueOccupancySnapshot | null;
  loading: boolean;
}

const entries = new Map<string, OccupancyStoreEntry>();
const listeners = new Set<() => void>();
const inflight = new Map<string, Promise<ZCodeQueueOccupancySnapshot | null>>();
const sendAnywayUntil = new Map<string, number>();
const EMPTY_ENTRY: OccupancyStoreEntry = {
  snapshot: null,
  loadedAt: 0,
  checkedAt: 0,
  loading: false,
};

export function resolveModelQueueOccupancyKey(target: ModelQueueOccupancyTarget): string {
  // workspaceIdentity 优先，和仓库统一的身份 key 口径一致；远程/多窗口不能串缓存。
  const workspaceKey = target.workspaceIdentity?.trim() || target.workspacePath;
  return [workspaceKey, target.providerId, target.modelId].join("\0");
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(): void {
  for (const listener of listeners) listener();
}

function readEntry(key: string): OccupancyStoreEntry {
  return entries.get(key) ?? EMPTY_ENTRY;
}

/**
 * 发起一次探测并写入 UI 缓存。并发调用共享同一 in-flight Promise；
 * 失败时保留旧快照，发送链路始终按「未知」静默降级。
 */
export function refreshModelQueueOccupancy(input: {
  service: Pick<IProviderSettingsService, "readModelQueueOccupancy">;
  target: ModelQueueOccupancyTarget;
  signal?: AbortSignal;
}): Promise<ZCodeQueueOccupancySnapshot | null> {
  const key = resolveModelQueueOccupancyKey(input.target);
  const existing = inflight.get(key);
  if (existing) return existing;

  const previous = entries.get(key);
  entries.set(key, {
    snapshot: previous?.snapshot ?? null,
    loadedAt: previous?.loadedAt ?? 0,
    checkedAt: previous?.checkedAt ?? 0,
    loading: true,
  });
  emit();

  const promise = input.service
    .readModelQueueOccupancy({
      workspacePath: input.target.workspacePath,
      ...(input.target.workspaceIdentity
        ? { workspaceIdentity: input.target.workspaceIdentity }
        : {}),
      providerId: input.target.providerId,
      modelId: input.target.modelId,
      ...(input.signal ? { signal: input.signal } : {}),
    })
    .then(
      (snapshot) => {
        const now = Date.now();
        entries.set(key, {
          snapshot,
          loadedAt: snapshot ? now : 0,
          checkedAt: now,
          loading: false,
        });
        emit();
        return snapshot;
      },
      (error: unknown) => {
        // 探测失败不弹错、不阻塞发送；保留旧快照并记录检查时间节流，不延长快照寿命。
        const previousEntry = entries.get(key);
        const fallback = previousEntry?.snapshot ?? null;
        entries.set(key, {
          snapshot: fallback,
          loadedAt: fallback ? (previousEntry?.loadedAt ?? 0) : 0,
          checkedAt: Date.now(),
          loading: false,
        });
        emit();
        logger.debug("[model-occupancy] query failed", { error, ...input.target });
        return fallback;
      },
    )
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

export interface UseModelQueueOccupancyOptions {
  /** false 时不请求；未知/未启用直接返回空。选择器行由 hover 激活后置 true。 */
  enabled?: boolean;
  /** 选择器打开期间刷新间隔；0 表示只查一次（输入区触发器）。 */
  refreshIntervalMs?: number;
}

export interface UseModelQueueOccupancyResult extends ModelQueueOccupancyReadResult {}

export function useModelQueueOccupancy(
  target: ModelQueueOccupancyTarget | null,
  options: UseModelQueueOccupancyOptions = {},
): UseModelQueueOccupancyResult {
  const services = useServices();
  const service = services.providerSettingsService;
  const { enabled = true, refreshIntervalMs = 0 } = options;
  const workspacePath = target?.workspacePath ?? "";
  const workspaceIdentity = target?.workspaceIdentity;
  const providerId = target?.providerId ?? "";
  const modelId = target?.modelId ?? "";
  const key = target ? resolveModelQueueOccupancyKey(target) : "";

  const entry = useSyncExternalStore(
    subscribe,
    () => (key ? readEntry(key) : EMPTY_ENTRY),
    () => EMPTY_ENTRY,
  );

  useEffect(() => {
    if (!enabled || !key) return;
    const current = entries.get(key);
    if (!current || current.loading) return;
    if (Date.now() - current.checkedAt <= MODEL_QUEUE_OCCUPANCY_FRESH_MS) return;
    void refreshModelQueueOccupancy({
      service,
      target: {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        providerId,
        modelId,
      },
    });
  }, [enabled, key, modelId, providerId, service, workspaceIdentity, workspacePath]);

  useEffect(() => {
    if (!enabled || !key || refreshIntervalMs <= 0) return;
    const timer = window.setInterval(() => {
      void refreshModelQueueOccupancy({
        service,
        target: {
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          providerId,
          modelId,
        },
      });
    }, refreshIntervalMs);
    return () => window.clearInterval(timer);
  }, [
    enabled,
    key,
    modelId,
    providerId,
    refreshIntervalMs,
    service,
    workspaceIdentity,
    workspacePath,
  ]);

  return {
    snapshot: entry.snapshot,
    loading: entry.loading,
  };
}

/** 发送前确认的触发条件；与 spec 的阈值保持同一口径。 */
export function shouldConfirmModelQueueOccupancy(
  snapshot: ZCodeQueueOccupancySnapshot | null,
  now: number = Date.now(),
): snapshot is ZCodeQueueOccupancySnapshot {
  if (!snapshot) return false;
  if (snapshot.queued <= 0 && snapshot.pressurePercent < 90 && snapshot.worstPercent < 90) {
    return false;
  }
  return (sendAnywayUntil.get(occupancySendKey(snapshot.providerId, snapshot.modelId)) ?? 0) <= now;
}

export function rememberModelQueueOccupancySendAnyway(providerId: string, modelId: string): void {
  sendAnywayUntil.set(occupancySendKey(providerId, modelId), Date.now() + SEND_ANYWAY_TTL_MS);
}

/**
 * 发送前确认：只有已加载过快照且超过 15 秒才补一次 1.5 秒短探测；
 * 从未探测过按「未知」直接发送，避免给每条消息增加等待。
 */
export async function confirmModelQueueOccupancyBeforeSend(input: {
  service: Pick<IProviderSettingsService, "readModelQueueOccupancy">;
  target: ModelQueueOccupancyTarget;
  labels: {
    title: string;
    body: (snapshot: ZCodeQueueOccupancySnapshot) => string;
    switchModel: string;
    sendAnyway: string;
  };
  onSwitchModel: () => void;
}): Promise<boolean> {
  const key = resolveModelQueueOccupancyKey(input.target);
  const current = entries.get(key);
  if (!current?.snapshot) return true;
  // 超过可用期按未知处理，不能用一分钟前的占用率替用户做决定。
  if (Date.now() - current.loadedAt > MODEL_QUEUE_OCCUPANCY_USABLE_MS) return true;

  let snapshot = current.snapshot;
  if (Date.now() - current.loadedAt > MODEL_QUEUE_OCCUPANCY_SEND_MAX_AGE_MS) {
    snapshot =
      (await refreshModelQueueOccupancy({
        service: input.service,
        target: input.target,
        signal: AbortSignal.timeout(MODEL_QUEUE_OCCUPANCY_SEND_TIMEOUT_MS),
      })) ?? snapshot;
  }
  if (!shouldConfirmModelQueueOccupancy(snapshot)) return true;

  const choice = await useConfirmDialogStore.getState().requestChoice({
    title: input.labels.title,
    description: input.labels.body(snapshot),
    intent: "model-queue-occupancy",
    testId: "model-queue-occupancy-confirm",
    cancelLabel: input.labels.switchModel,
    confirmLabel: input.labels.sendAnyway,
  });
  if (choice === "confirm") {
    rememberModelQueueOccupancySendAnyway(input.target.providerId, input.target.modelId);
    return true;
  }
  if (choice === "cancel") {
    input.onSwitchModel();
  }
  return false;
}

function occupancySendKey(providerId: string, modelId: string): string {
  return `${providerId}\0${modelId}`;
}
