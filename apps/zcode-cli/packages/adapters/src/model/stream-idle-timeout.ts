import { DEFAULT_MODEL_STREAM_IDLE_TIMEOUT_MS } from "@zcode/contracts";

export { DEFAULT_MODEL_STREAM_IDLE_TIMEOUT_MS } from "@zcode/contracts";

export const MODEL_STREAM_IDLE_TIMEOUT_RETRY_INCREMENT_MS = 30_000;

export function resolveModelStreamIdleTimeoutMs(options: {
  baseTimeoutMs?: number;
  retryNumber?: number;
}): number {
  const baseTimeoutMs =
    options.baseTimeoutMs === undefined || !Number.isFinite(options.baseTimeoutMs)
      ? DEFAULT_MODEL_STREAM_IDLE_TIMEOUT_MS
      : options.baseTimeoutMs;
  if (baseTimeoutMs <= 0) {
    return baseTimeoutMs;
  }

  const retryNumber =
    options.retryNumber === undefined || !Number.isFinite(options.retryNumber)
      ? 0
      : Math.max(0, Math.floor(options.retryNumber));
  return baseTimeoutMs + retryNumber * MODEL_STREAM_IDLE_TIMEOUT_RETRY_INCREMENT_MS;
}

class ModelStreamIdleTimeoutError extends Error {
  readonly code = "MODEL_STREAM_IDLE_TIMEOUT";
  readonly idleMs: number;
  readonly timeoutMs: number;

  constructor(options: { idleMs: number; timeoutMs: number }) {
    super(`Model stream stalled: no event received for ${options.timeoutMs}ms.`);
    this.name = "ModelStreamIdleTimeoutError";
    this.idleMs = options.idleMs;
    this.timeoutMs = options.timeoutMs;
  }
}

export function isModelStreamIdleTimeoutError(
  error: unknown,
): error is ModelStreamIdleTimeoutError {
  if (error instanceof ModelStreamIdleTimeoutError) {
    return true;
  }

  if (error === null || typeof error !== "object") {
    return false;
  }

  const record = error as Record<string, unknown>;
  return (
    record.code === "MODEL_STREAM_IDLE_TIMEOUT" ||
    record.name === "ModelStreamIdleTimeoutError"
  );
}

interface LinkedAbortController {
  controller: AbortController;
  signal: AbortSignal;
  cleanup(): void;
}

/**
 * 流外活动信号：网关排队进度等事件会被 adapter 消费，不进入 AI SDK 流，
 * 但同样证明上游仍在响应，必须重置 idle timeout，避免排队期被误判为断流。
 */
export interface StreamActivitySignal {
  touch(): void;
  subscribe(listener: () => void): () => void;
}

export function createStreamActivitySignal(): StreamActivitySignal {
  const listeners = new Set<() => void>();
  return {
    touch() {
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createLinkedAbortController(parentSignal?: AbortSignal): LinkedAbortController {
  const controller = new AbortController();

  if (!parentSignal) {
    return {
      controller,
      signal: controller.signal,
      cleanup() {},
    };
  }

  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
    return {
      controller,
      signal: controller.signal,
      cleanup() {},
    };
  }

  const abortFromParent = () => {
    if (!controller.signal.aborted) {
      controller.abort(parentSignal.reason);
    }
  };
  parentSignal.addEventListener("abort", abortFromParent, { once: true });

  return {
    controller,
    signal: controller.signal,
    cleanup() {
      parentSignal.removeEventListener("abort", abortFromParent);
    },
  };
}

export async function readNextWithStreamIdleTimeout<T>(
  iterator: AsyncIterator<T>,
  options: {
    abortController: AbortController;
    /** 排队进度等被 adapter 消费的上游事件；触发时重置 idle 计时。 */
    activitySignal?: StreamActivitySignal;
    onTimeout?: (error: ModelStreamIdleTimeoutError) => void | Promise<void>;
    timeoutMs: number;
  },
): Promise<IteratorResult<T>> {
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    return iterator.next();
  }

  const readStartedAt = Date.now();
  let lastActivityAt = readStartedAt;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let removeAbortListener: (() => void) | undefined;
  let removeActivityListenerCleanup: (() => void) | undefined;
  let timedOut = false;
  let timeoutError: ModelStreamIdleTimeoutError | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    const fireTimeout = () => {
      if (options.abortController.signal.aborted) {
        reject(options.abortController.signal.reason ?? new Error("Model stream aborted."));
        return;
      }
      timedOut = true;
      timeoutError = new ModelStreamIdleTimeoutError({
        idleMs: Math.max(0, Date.now() - lastActivityAt),
        timeoutMs: options.timeoutMs,
      });
      options.abortController.abort(timeoutError);
      reject(timeoutError);
    };
    const scheduleTimeout = () => {
      if (timeout) clearTimeout(timeout);
      timeout = setTimeout(
        fireTimeout,
        Math.max(0, lastActivityAt + options.timeoutMs - Date.now()),
      );
    };
    const removeActivityListener = options.activitySignal?.subscribe(() => {
      lastActivityAt = Date.now();
      scheduleTimeout();
    });
    scheduleTimeout();
    // finally 在 race 结束后统一清理；闭包挂到这里避免重复订阅。
    removeActivityListenerCleanup = removeActivityListener;
  });
  const abortPromise = new Promise<never>((_, reject) => {
    const signal = options.abortController.signal;
    const rejectAbort = () => {
      reject(signal.reason ?? new Error("Model stream aborted."));
    };
    if (signal.aborted) {
      rejectAbort();
      return;
    }
    // Stop 按钮会 abort 当前模型请求；如果底层 provider 没有让 iterator.next()
    // 立刻返回，这里必须主动结束等待，否则 UI 会一直卡到 idle timeout。
    signal.addEventListener("abort", rejectAbort, { once: true });
    removeAbortListener = () => signal.removeEventListener("abort", rejectAbort);
  });

  try {
    return await Promise.race([iterator.next(), timeoutPromise, abortPromise]);
  } catch (error) {
    if (!timedOut) {
      throw error;
    }

    const idleError =
      timeoutError ??
      new ModelStreamIdleTimeoutError({
        idleMs: Math.max(0, Date.now() - lastActivityAt),
        timeoutMs: options.timeoutMs,
      });
    await options.onTimeout?.(idleError);
    throw idleError;
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
    removeActivityListenerCleanup?.();
    removeAbortListener?.();
  }
}
