import type {
  Logger,
  QueueOccupancyKnownState,
  QueueOccupancyRoute,
  QueueOccupancySnapshot,
} from "@zcode/contracts";
import type { ProviderApiConfig } from "@zcode/provider";
import { createNetworkProxyFetch } from "../network/proxy-fetch.js";

/** 默认探针路径相对于 Provider `api.baseUrl` 拼接，认证复用模型 API Key。 */
export const DEFAULT_QUEUE_OCCUPANCY_PATH = "models/{model}/occupancy";
export const DEFAULT_QUEUE_OCCUPANCY_TIMEOUT_MS = 2_000;
export const QUEUE_OCCUPANCY_FRESH_MS = 5_000;
export const QUEUE_OCCUPANCY_USABLE_MS = 60_000;
export const QUEUE_OCCUPANCY_NEGATIVE_TTL_MS = 5 * 60_000;
export const QUEUE_OCCUPANCY_RATE_LIMIT_BACKOFF_MS = 30_000;
const RETRY_BACKOFF_MS = 500;
const MAX_RESPONSE_CHARS = 256_000;
const OCCUPANCY_NOTICE_INTERVAL_MS = 5 * 60_000;

const MODEL_PATH_PLACEHOLDER = "{model}";

export type QueueOccupancyApiConfig = Pick<
  ProviderApiConfig,
  "baseUrl" | "headers" | "queueOccupancy"
>;

export interface QueueOccupancyProbeOptions {
  env?: Record<string, string | undefined>;
  network?: {
    caCertFile?: string;
    httpProxy?: string;
    noProxy?: string;
  };
  logger?: Logger;
  /** 测试注入：替代 globalThis.fetch，仍会经过代理/CA 包装。 */
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}

export interface QueueOccupancyReadInput {
  providerId: string;
  modelId: string;
  api: QueueOccupancyApiConfig;
  /** 与模型推理同一个 API Key；缺失时回退 api.headers.Authorization。 */
  apiKey?: string;
  /**
   * 缓存新鲜度上限；超过后重新探测。选择器默认 5s，发送前如需缩短等待可传 15s。
   */
  maxAgeMs?: number;
  signal?: AbortSignal;
}

interface ResolvedQueueOccupancyRequest {
  url: URL;
  authorization: string;
  timeoutMs: number;
}

interface QueueOccupancyCacheEntry {
  snapshot: QueueOccupancySnapshot | null;
  /** 最近一次成功响应（含空路由）的时间。 */
  fetchedAt: number;
  /** 401/403/404 或空路由的静默期，期间不请求也不展示。 */
  negativeUntil?: number;
  /** 429 退避期，期间可继续使用旧快照。 */
  backoffUntil?: number;
}

type ProbeOutcome =
  | { kind: "ok"; routes: QueueOccupancyRoute[] }
  | { kind: "unauthorized" }
  | { kind: "not-found" }
  | { kind: "rate-limited" }
  | { kind: "unavailable" };

/**
 * 发送前繁忙度探针。
 *
 * 进程级共享：同一 Provider/模型的选择器、触发器与发送前确认复用同一份缓存与
 * in-flight 请求，避免打开一次菜单打出多倍探测流量。鉴权复用 Provider 的模型
 * API Key，只在请求头使用，不进入返回值、日志或协议 payload。
 */
export class QueueOccupancyProbe {
  readonly #logger?: Logger;
  readonly #fetch: typeof globalThis.fetch;
  readonly #now: () => number;
  readonly #cache = new Map<string, QueueOccupancyCacheEntry>();
  readonly #inflight = new Map<string, Promise<QueueOccupancySnapshot | null>>();
  readonly #lastNoticeAt = new Map<string, number>();
  /** 401/403/404 是 Provider 级鉴权/能力结论，5 分钟内同 Provider 的所有模型都不再探测。 */
  readonly #providerBlockedUntil = new Map<string, number>();

  constructor(options: QueueOccupancyProbeOptions = {}) {
    this.#logger = options.logger;
    this.#now = options.now ?? (() => Date.now());
    this.#fetch = createNetworkProxyFetch({
      env: options.env,
      ...(options.network ?? {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async read(input: QueueOccupancyReadInput): Promise<QueueOccupancySnapshot | null> {
    const request = resolveQueueOccupancyRequest(input);
    if (!request) {
      this.noticeMissingConfig(input.providerId);
      return null;
    }

    const key = cacheKey(input.providerId, input.modelId);
    const entry = this.#cache.get(key);
    const now = this.#now();
    if ((this.#providerBlockedUntil.get(input.providerId) ?? 0) > now) {
      return null;
    }
    if (entry?.negativeUntil !== undefined && entry.negativeUntil > now) {
      return null;
    }
    if (entry?.backoffUntil !== undefined && entry.backoffUntil > now) {
      return this.usableSnapshot(entry, now);
    }
    const maxAgeMs = input.maxAgeMs ?? QUEUE_OCCUPANCY_FRESH_MS;
    if (entry?.snapshot && now - entry.fetchedAt <= maxAgeMs) {
      return entry.snapshot;
    }

    const inflight = this.#inflight.get(key);
    if (inflight) {
      return inflight;
    }

    const promise = this.probe(input, request, key).finally(() => {
      this.#inflight.delete(key);
    });
    this.#inflight.set(key, promise);
    return promise;
  }

  private async probe(
    input: QueueOccupancyReadInput,
    request: ResolvedQueueOccupancyRequest,
    key: string,
  ): Promise<QueueOccupancySnapshot | null> {
    const startedAt = this.#now();
    let outcome = await this.request(request, input.signal);
    if (outcome.kind === "unavailable") {
      // 5xx/网络/超时只重试一次；API Key 无效、限流与 404 不做无意义重试。
      await sleep(RETRY_BACKOFF_MS, input.signal);
      if (input.signal?.aborted) return null;
      outcome = await this.request(request, input.signal);
    }

    const now = this.#now();
    const previous = this.#cache.get(key);
    if (outcome.kind === "ok") {
      const snapshot = summarizeQueueOccupancy(
        input.providerId,
        input.modelId,
        outcome.routes,
        now,
      );
      if (!snapshot) {
        // 网关不服务该模型：短静默，避免选择器滚动时反复打空请求。
        this.#cache.set(key, {
          snapshot: null,
          fetchedAt: now,
          negativeUntil: now + QUEUE_OCCUPANCY_USABLE_MS,
        });
        this.debug(input.providerId, input.modelId, "empty", now - startedAt, 0);
        return null;
      }
      this.#cache.set(key, { snapshot, fetchedAt: now });
      this.debug(input.providerId, input.modelId, "ok", now - startedAt, snapshot.routes.length);
      return snapshot;
    }

    if (outcome.kind === "unauthorized" || outcome.kind === "not-found") {
      this.#cache.set(key, {
        snapshot: null,
        fetchedAt: now,
        negativeUntil: now + QUEUE_OCCUPANCY_NEGATIVE_TTL_MS,
      });
      this.#providerBlockedUntil.set(input.providerId, now + QUEUE_OCCUPANCY_NEGATIVE_TTL_MS);
      this.debug(input.providerId, input.modelId, outcome.kind, now - startedAt, 0);
      this.noticeFailure(input.providerId, outcome.kind);
      return null;
    }

    if (outcome.kind === "rate-limited") {
      this.#cache.set(key, {
        snapshot: previous?.snapshot ?? null,
        fetchedAt: previous?.fetchedAt ?? now,
        backoffUntil: now + QUEUE_OCCUPANCY_RATE_LIMIT_BACKOFF_MS,
      });
      this.debug(input.providerId, input.modelId, "rate-limited", now - startedAt, 0);
      return previous?.snapshot && now - previous.fetchedAt <= QUEUE_OCCUPANCY_USABLE_MS
        ? previous.snapshot
        : null;
    }

    this.debug(input.providerId, input.modelId, "unavailable", now - startedAt, 0);
    this.noticeFailure(input.providerId, "unavailable");
    return previous ? this.usableSnapshot(previous, now) : null;
  }

  private async request(
    request: ResolvedQueueOccupancyRequest,
    signal: AbortSignal | undefined,
  ): Promise<ProbeOutcome> {
    const timeoutSignal = AbortSignal.timeout(request.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    try {
      const response = await this.#fetch(request.url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: request.authorization,
        },
        redirect: "error",
        signal: combined,
      });
      if (response.status === 401 || response.status === 403) {
        await discardBody(response);
        return { kind: "unauthorized" };
      }
      if (response.status === 404 || response.status === 501) {
        await discardBody(response);
        return { kind: "not-found" };
      }
      if (response.status === 429) {
        await discardBody(response);
        return { kind: "rate-limited" };
      }
      if (!response.ok) {
        await discardBody(response);
        return { kind: "unavailable" };
      }
      const text = await response.text();
      const routes = parseQueueOccupancyRoutes(text);
      // 200 但不是路由数组（代理错误页等）不能当成「模型未服务」；按不可用重试一次。
      return routes ? { kind: "ok", routes } : { kind: "unavailable" };
    } catch {
      // 超时、网络与重定向拒绝都属于静默降级；不能把异常抛给发送链路。
      return { kind: "unavailable" };
    }
  }

  private usableSnapshot(
    entry: QueueOccupancyCacheEntry,
    now: number,
  ): QueueOccupancySnapshot | null {
    if (!entry.snapshot) return null;
    return now - entry.fetchedAt <= QUEUE_OCCUPANCY_USABLE_MS ? entry.snapshot : null;
  }

  private debug(
    providerId: string,
    modelId: string,
    probeStatus: string,
    durationMs: number,
    routeCount: number,
  ): void {
    try {
      this.#logger?.debug("Gateway queue occupancy probe", {
        event: "model.gateway.occupancy",
        providerId,
        modelId,
        probeStatus,
        durationMs,
        routeCount,
      });
    } catch {
      /* 观测不能改变探测结果。 */
    }
  }

  private noticeMissingConfig(providerId: string): void {
    const now = this.#now();
    const last = this.#lastNoticeAt.get(providerId) ?? 0;
    if (now - last < OCCUPANCY_NOTICE_INTERVAL_MS) return;
    this.#lastNoticeAt.set(providerId, now);
    try {
      this.#logger?.info("Gateway queue occupancy skipped: missing API key or disabled", {
        event: "model.gateway.occupancy.skipped",
        providerId,
      });
    } catch {
      /* 观测不能改变探测结果。 */
    }
  }

  private noticeFailure(providerId: string, reason: string): void {
    const now = this.#now();
    const last = this.#lastNoticeAt.get(providerId) ?? 0;
    if (now - last < OCCUPANCY_NOTICE_INTERVAL_MS) return;
    this.#lastNoticeAt.set(providerId, now);
    try {
      this.#logger?.info("Gateway queue occupancy unavailable", {
        event: "model.gateway.occupancy.failed",
        providerId,
        reason,
      });
    } catch {
      /* 观测不能改变探测结果。 */
    }
  }
}

export function createQueueOccupancyProbe(
  options: QueueOccupancyProbeOptions = {},
): QueueOccupancyProbe {
  return new QueueOccupancyProbe(options);
}

/**
 * 解析请求目标；未启用、缺少可用 API Key 或 origin 不一致直接返回 null。
 * 默认路径相对 Provider baseUrl 拼接：`baseUrl=https://gateway/v1` →
 * `https://gateway/v1/models/gpt-4o/occupancy`。以 `/` 开头的自定义 path 仍按 origin 解析。
 */
export function resolveQueueOccupancyRequest(
  input: Pick<QueueOccupancyReadInput, "api" | "modelId" | "apiKey">,
): ResolvedQueueOccupancyRequest | null {
  const occupancy = input.api.queueOccupancy;
  if (occupancy?.enabled !== true) {
    return null;
  }
  const baseUrl = input.api.baseUrl?.trim();
  if (!baseUrl) {
    return null;
  }

  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  const authorization = resolveQueueOccupancyAuthorization(input.apiKey, input.api.headers);
  if (!authorization) {
    return null;
  }

  const path = occupancy.path?.trim() || DEFAULT_QUEUE_OCCUPANCY_PATH;
  const pathWithModel = path.includes(MODEL_PATH_PLACEHOLDER)
    ? path.replaceAll(MODEL_PATH_PLACEHOLDER, encodeURIComponent(input.modelId))
    : path;
  const basePath = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
  let url: URL;
  try {
    url = new URL(
      pathWithModel,
      pathWithModel.startsWith("/") ? base.origin : `${base.origin}${basePath}`,
    );
  } catch {
    return null;
  }
  if (url.origin !== base.origin) {
    return null;
  }

  return {
    url,
    authorization,
    timeoutMs: occupancy.timeoutMs ?? DEFAULT_QUEUE_OCCUPANCY_TIMEOUT_MS,
  };
}

/**
 * 认证直接复用模型 API Key；缺失时回退该 Provider 已有的 Bearer 授权头。
 * 返回值统一带 `Bearer ` 前缀，避免配置里写不写前缀产生两种行为。
 */
export function resolveQueueOccupancyAuthorization(
  apiKey: string | null | undefined,
  headers: Readonly<Record<string, string>> | null | undefined,
): string | null {
  if (apiKey?.trim()) {
    return normalizeBearer(apiKey);
  }
  const headerValue = findHeader(headers, "authorization");
  return headerValue ? normalizeBearer(headerValue) : null;
}

function normalizeBearer(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return /^Bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
}

function findHeader(
  headers: Readonly<Record<string, string>> | null | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const expected = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === expected) return value;
  }
  return undefined;
}

export function parseQueueOccupancyRoutes(text: string): QueueOccupancyRoute[] | null {
  if (text.length > MAX_RESPONSE_CHARS) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) {
    return null;
  }
  return parsed.flatMap((entry) => {
    const route = parseQueueOccupancyRoute(entry);
    return route ? [route] : [];
  });
}

function parseQueueOccupancyRoute(value: unknown): QueueOccupancyRoute | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const maxConcurrent = readPositiveNumber(record.maxConcurrent);
  if (maxConcurrent === undefined) {
    return null;
  }
  const active = readNonNegativeNumber(record.active) ?? 0;
  const queued = readNonNegativeNumber(record.queued) ?? 0;
  const routeId = readString(record.routeId) ?? readString(record.routeName) ?? "route";
  return {
    routeId,
    routeName: readString(record.routeName) ?? routeId,
    model: readString(record.model) ?? "",
    maxConcurrent,
    active,
    queued,
    activePercent: readNonNegativeNumber(record.activePercent) ?? (active / maxConcurrent) * 100,
    activePlusQueuedPercent:
      readNonNegativeNumber(record.activePlusQueuedPercent) ??
      ((active + queued) / maxConcurrent) * 100,
  };
}

export function summarizeQueueOccupancy(
  providerId: string,
  modelId: string,
  routes: readonly QueueOccupancyRoute[],
  observedAt: number,
): QueueOccupancySnapshot | null {
  if (routes.length === 0) {
    return null;
  }
  let active = 0;
  let maxConcurrent = 0;
  let queued = 0;
  let worstPercent = 0;
  for (const route of routes) {
    active += route.active;
    maxConcurrent += route.maxConcurrent;
    queued += route.queued;
    worstPercent = Math.max(worstPercent, route.activePlusQueuedPercent);
  }
  const capacity = Math.max(maxConcurrent, 1);
  return {
    providerId,
    modelId,
    routes: [...routes],
    active,
    maxConcurrent,
    queued,
    loadPercent: (active / capacity) * 100,
    pressurePercent: ((active + queued) / capacity) * 100,
    worstPercent,
    state: resolveQueueOccupancyState(worstPercent, queued),
    personCount: resolveQueueOccupancyPersonCount(worstPercent),
    observedAt,
  };
}

/** 状态阈值集中在这里，UI 与服务端聚合共用同一口径。 */
export function resolveQueueOccupancyState(
  worstPercent: number,
  queued: number,
): QueueOccupancyKnownState {
  if (worstPercent >= 100) return "queued";
  // 网关已经明确有排队时，即使最忙路由的占用率还没到 100%，也按拥堵提示。
  if (worstPercent >= 85 || queued > 0) return "congested";
  if (worstPercent >= 60) return "busy";
  return "idle";
}

export function resolveQueueOccupancyPersonCount(worstPercent: number): number {
  return Math.min(Math.max(Math.ceil(worstPercent / 10), 1), 10);
}

function cacheKey(providerId: string, modelId: string): string {
  return `${providerId}\0${modelId}`;
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* 失败响应体不影响分类。 */
  }
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function readNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
