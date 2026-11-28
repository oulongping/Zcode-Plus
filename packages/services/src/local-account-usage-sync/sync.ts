import {
  isLocalAccountManagedProviderId,
  type ApiClient,
  type ModelUsageEvent,
  type ModelUsageEventsResult,
  type ZCodeJwtTokenResolver,
} from "@zcode/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";

export interface LocalAccountUsageCursor {
  readonly sinceMs: number;
  readonly sinceId: string;
}

export interface LocalAccountUsageCursorStore {
  read(): Promise<LocalAccountUsageCursor | null>;
  write(cursor: LocalAccountUsageCursor): Promise<void>;
}

export type LocalAccountUsageSyncResult =
  | {
      readonly result: "applied";
      readonly uploaded: number;
      readonly managedSkipped: number;
    }
  | { readonly result: "unchanged" }
  | { readonly result: "skipped"; readonly reason: string }
  | { readonly result: "unauthenticated" }
  | { readonly result: "disposed" };

export interface LocalAccountUsageSyncOptions {
  readonly apiClient: ApiClient;
  readonly resolveEndpointOrigin: () => string | Promise<string>;
  readonly loadZcodeJwtToken: ZCodeJwtTokenResolver;
  readonly cursorStore: LocalAccountUsageCursorStore;
  /** 读取本地 Agent 已完成的模型用量事件；缺失时跳过。 */
  readonly getModelUsageEvents?: (params: {
    sinceMs: number;
    sinceId?: string;
    limit?: number;
  }) => Promise<ModelUsageEventsResult>;
  readonly intervalMs?: number;
  readonly pageSize?: number;
}

export interface LocalAccountUsageSync {
  start(): void;
  stop(): void;
  /** 会话结束等时机可主动触发一次上报；与定时上报共用同一串行边界。 */
  trigger(): void;
  sync(): Promise<LocalAccountUsageSyncResult>;
}

/**
 * 本地 Agent 用量上报。
 *
 * 网关只记录经过 `/gateway/v1/*` 的请求；用户选择本地/个人 Provider 时，
 * 这部分用量只存在于 Agent 的 model_usage 表。这里按完成时间游标增量读取，
 * 只上报非管理端托管 Provider，并把游标持久化到本地，失败时保留游标重试。
 * 幂等由 Agent 事件 ID（model_usage.id）保证，服务端按 idempotency_key 去重。
 */
const log = createServiceLogger("local-account-usage-sync");

const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_PAGE_SIZE = 200;
const MAX_PAGES_PER_SYNC = 5;

export class LocalAccountUsageSyncService implements LocalAccountUsageSync {
  readonly #options: LocalAccountUsageSyncOptions;
  readonly #pageSize: number;
  #started = false;
  #disposed = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #inFlight: Promise<LocalAccountUsageSyncResult> | null = null;
  /** undefined 表示尚未从磁盘恢复；null 表示确实没有游标。 */
  #cursor: LocalAccountUsageCursor | null | undefined;

  constructor(options: LocalAccountUsageSyncOptions) {
    this.#options = options;
    this.#pageSize = Math.min(Math.max(Math.trunc(options.pageSize ?? DEFAULT_PAGE_SIZE), 1), 500);
  }

  start(): void {
    if (this.#started || this.#disposed) return;
    this.#started = true;
    this.trigger();
    this.#timer = setInterval(
      () => this.trigger(),
      this.#options.intervalMs ?? DEFAULT_INTERVAL_MS,
    );
    this.#timer.unref?.();
  }

  stop(): void {
    this.#disposed = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#inFlight = null;
  }

  trigger(): void {
    void this.sync();
  }

  sync(): Promise<LocalAccountUsageSyncResult> {
    if (this.#disposed) return Promise.resolve({ result: "disposed" });
    if (this.#inFlight) return this.#inFlight;
    const promise = this.#run().finally(() => {
      if (this.#inFlight === promise) this.#inFlight = null;
    });
    this.#inFlight = promise;
    return promise;
  }

  async #run(): Promise<LocalAccountUsageSyncResult> {
    try {
      const loadEvents = this.#options.getModelUsageEvents;
      if (!loadEvents) return { result: "skipped", reason: "no-agent-usage-source" };
      const token = (await this.#options.loadZcodeJwtToken())?.trim();
      if (!token) return { result: "unauthenticated" };
      const origin = (await this.#options.resolveEndpointOrigin()).trim();
      if (!origin) return { result: "skipped", reason: "no-endpoint" };
      if (!isPrivateEndpoint(origin)) {
        return { result: "skipped", reason: "not-private-endpoint" };
      }
      if (this.#cursor === undefined) {
        this.#cursor = await this.#readCursor();
      }

      let uploaded = 0;
      let managedSkipped = 0;
      let pages = 0;
      for (let pageIndex = 0; pageIndex < MAX_PAGES_PER_SYNC; pageIndex += 1) {
        const cursor = this.#cursor ?? { sinceMs: 0, sinceId: "" };
        const page = await loadEvents({
          sinceMs: cursor.sinceMs,
          sinceId: cursor.sinceId,
          limit: this.#pageSize,
        });
        if (page.events.length === 0) break;
        const uploadable = page.events.filter(
          (event) => !isLocalAccountManagedProviderId(event.providerId),
        );
        managedSkipped += page.events.length - uploadable.length;
        if (uploadable.length > 0) {
          await this.#upload(origin, token, uploadable);
          uploaded += uploadable.length;
        }
        await this.#advanceCursor(page);
        pages += 1;
        if (!page.hasMore) break;
      }
      if (uploaded === 0 && pages === 0) return { result: "unchanged" };
      if (uploaded > 0) {
        log.info(undefined, "已上报本地 Agent 用量", { uploaded, managedSkipped });
      }
      return { result: "applied", uploaded, managedSkipped };
    } catch (error) {
      log.warn(undefined, "上报本地 Agent 用量失败，将在下一轮重试", { error });
      return { result: "skipped", reason: "error" };
    }
  }

  async #readCursor(): Promise<LocalAccountUsageCursor | null> {
    try {
      const cursor = await this.#options.cursorStore.read();
      if (
        cursor &&
        Number.isFinite(cursor.sinceMs) &&
        cursor.sinceMs >= 0 &&
        typeof cursor.sinceId === "string"
      ) {
        return { sinceMs: cursor.sinceMs, sinceId: cursor.sinceId };
      }
    } catch (error) {
      log.warn(undefined, "读取本地用量上报游标失败，将从最早记录开始", { error });
    }
    return null;
  }

  async #advanceCursor(page: ModelUsageEventsResult): Promise<void> {
    const next = { sinceMs: page.nextSinceMs, sinceId: page.nextSinceId };
    this.#cursor = next;
    try {
      await this.#options.cursorStore.write(next);
    } catch (error) {
      // 上传已成功，游标丢失只会导致重启后重复读取；服务端幂等会去重。
      log.warn(undefined, "保存本地用量上报游标失败", { error });
    }
  }

  async #upload(origin: string, token: string, events: readonly ModelUsageEvent[]): Promise<void> {
    const response = await this.#options.apiClient.request(
      new URL("/api/v1/usage/report", origin).href,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          batchId: `agent-${events[0]?.id ?? ""}-${events.length}`,
          events: events.map((event) => ({
            idempotencyKey: `agent:${event.id}`,
            sessionId: event.sessionId,
            providerId: event.providerId,
            modelId: event.modelId,
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            toolCalls: event.toolCalls,
            startedAt: event.startedAt,
            endedAt: event.endedAt,
          })),
        }),
      },
    );
    if (!response.ok) {
      throw new Error(`上报用量失败（HTTP ${response.status}）`);
    }
  }
}

/** 本地账号服务只允许私有网络部署；避免向公网生产环境发送本地用量。 */
export function isPrivateEndpoint(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host === "::1" || host.endsWith(".local")) return true;
  if (host.startsWith("127.") || host.startsWith("10.") || host.startsWith("192.168.")) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./u.test(host)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u.test(host)) return true;
  return false;
}

export function createLocalAccountUsageSync(
  options: LocalAccountUsageSyncOptions,
): LocalAccountUsageSync {
  return new LocalAccountUsageSyncService(options);
}
