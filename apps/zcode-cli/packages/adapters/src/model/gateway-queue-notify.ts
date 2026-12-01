import type { Logger } from "@zcode/contracts";

type ProviderFetch = typeof globalThis.fetch;

/** 内网 AI 网关的排队进度声明头；网关侧还有总开关，未开启时带头无效。 */
export const GATEWAY_QUEUE_NOTIFY_HEADER = "x-queue-notify";
export const GATEWAY_QUEUE_NOTIFY_VALUE = "true";

const EVENT_STREAM_CONTENT_TYPE = "text/event-stream";
const SSE_FRAME_SEPARATOR_PATTERN = /\r\n\r\n|\n\n|\r\r/;
const QUEUE_FIELD = "queue";
const QUEUE_POSITION_FIELD = "position";
const QUEUE_STATUS_FIELD = "status";
const QUEUE_CAPACITY_FIELD = "capacity";
const QUEUE_MAX_WAIT_SECONDS_FIELD = "max_wait_seconds";

/** 网关排队进度；position 缺失时 UI 只显示「排队中」，不伪造位置。 */
export interface GatewayQueueProgress {
  position: number | null;
  status?: string;
  capacity?: number;
  maxWaitSeconds?: number;
}

/**
 * 每次请求独立的进度出口。fetch 在模型执行装配时创建，runner 在 resolved model
 * 产出后挂上回调，因此这里只持有对象引用，不跨请求共享。
 */
export interface GatewayQueueNotifyTiming {
  onQueueProgress?: (progress: GatewayQueueProgress | null) => void;
}

export interface GatewayQueueNotifyOptions {
  enabled: boolean;
  logger?: Logger;
  providerId: string;
  streamTiming?: GatewayQueueNotifyTiming;
}

/**
 * 在 provider fetch 最外层补 `x-queue-notify` 并消费排队帧。
 *
 * 必须包在 ANTHROPIC/Response 兼容层和 provider business error 层之外：
 * - 排队 chunk 在到达 AI SDK 前被吃掉，避免空 delta / 无 type 的占位 chunk 干扰空回复判定；
 * - `event: error` 仍由内层 business error fetch 先识别，不会被排队解析吞掉。
 */
export function createGatewayQueueNotifyFetch(
  baseFetch: ProviderFetch,
  options: GatewayQueueNotifyOptions,
): ProviderFetch {
  if (!options.enabled) {
    return baseFetch;
  }

  return async (input, init) => {
    const response = await baseFetch(input, withGatewayQueueNotifyHeader(input, init));
    if (!isEventStreamResponse(response)) {
      return response;
    }
    return createQueueSseResponse(response, options);
  };
}

function withGatewayQueueNotifyHeader(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): RequestInit | undefined {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  // Provider 静态头与调用方显式头优先：同名头存在（哪怕值是 false）时不再覆盖。
  if (headers.has(GATEWAY_QUEUE_NOTIFY_HEADER)) {
    return init;
  }
  headers.set(GATEWAY_QUEUE_NOTIFY_HEADER, GATEWAY_QUEUE_NOTIFY_VALUE);
  return { ...init, headers };
}

function isEventStreamResponse(response: Response): boolean {
  return (
    response.body !== null &&
    response.headers.get("content-type")?.toLowerCase().includes(EVENT_STREAM_CONTENT_TYPE) === true
  );
}

function createQueueSseResponse(response: Response, options: GatewayQueueNotifyOptions): Response {
  const body = response.body;
  if (!body) {
    return response;
  }

  // 排队 frame 被丢弃，改写后的 body 与原始 content-length/encoding 不再一致。
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(body.pipeThrough(createQueueSseTransform(options)), {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

function createQueueSseTransform(
  options: GatewayQueueNotifyOptions,
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  let queueing = false;

  const emitFrame = (
    frame: string,
    separator: string,
    controller: TransformStreamDefaultController<Uint8Array>,
  ): void => {
    const parsed = parseSseFrame(frame);
    const errorEvent = parsed.event?.toLowerCase() === "error";
    if (parsed.queue && !errorEvent) {
      queueing = true;
      reportQueueProgress(options, parsed.queue);
      // 排队占位 chunk 不交给 AI SDK；位置变化/心跳由这里统一转成运行态。
      return;
    }

    if (queueing && parsed.hasData && !errorEvent) {
      // 第一条真实数据 frame 代表上游开始响应；注释行和纯心跳不会走到这里。
      queueing = false;
      reportQueueProgress(options, null);
    }
    controller.enqueue(encoder.encode(`${frame}${separator}`));
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      pending = emitCompleteFrames(pending, controller, emitFrame);
    },
    flush(controller) {
      pending += decoder.decode();
      pending = emitCompleteFrames(pending, controller, emitFrame);
      if (pending.length > 0) {
        emitFrame(pending, "", controller);
      }
    },
  });
}

function emitCompleteFrames(
  input: string,
  controller: TransformStreamDefaultController<Uint8Array>,
  emitFrame: (
    frame: string,
    separator: string,
    controller: TransformStreamDefaultController<Uint8Array>,
  ) => void,
): string {
  let pending = input;
  for (;;) {
    const match = SSE_FRAME_SEPARATOR_PATTERN.exec(pending);
    if (!match) {
      return pending;
    }
    const separator = match[0] ?? "";
    const frame = pending.slice(0, match.index);
    pending = pending.slice(match.index + separator.length);
    emitFrame(frame, separator, controller);
  }
}

interface ParsedSseFrame {
  event?: string;
  /** 存在非空 data 行；注释行和空 frame 不算。 */
  hasData: boolean;
  /** 顶层 `queue` 字段解析出的排队进度。 */
  queue?: GatewayQueueProgress;
}

function parseSseFrame(frame: string): ParsedSseFrame {
  const dataLines: string[] = [];
  let event: string | undefined;
  for (const rawLine of frame.split(/\r\n|\n|\r/)) {
    if (rawLine.startsWith("event:")) {
      event = trimSseFieldValue(rawLine.slice("event:".length));
      continue;
    }
    if (rawLine.startsWith("data:")) {
      dataLines.push(trimSseFieldValue(rawLine.slice("data:".length)));
    }
  }

  const data = dataLines.join("\n");
  const hasData = data.trim().length > 0;
  if (!hasData) {
    return { event, hasData };
  }

  const body = safeParseRecord(data);
  const queue = readQueueProgress(body);
  return { event, hasData, ...(queue ? { queue } : {}) };
}

function readQueueProgress(
  body: Record<string, unknown> | undefined,
): GatewayQueueProgress | undefined {
  const queue = asRecord(body?.[QUEUE_FIELD]);
  if (!queue) {
    return undefined;
  }

  const position = readNonNegativeInteger(queue[QUEUE_POSITION_FIELD]) ?? null;
  const capacity = readNonNegativeInteger(queue[QUEUE_CAPACITY_FIELD]);
  const maxWaitSeconds = readNonNegativeNumber(queue[QUEUE_MAX_WAIT_SECONDS_FIELD]);
  return {
    position,
    ...(typeof queue[QUEUE_STATUS_FIELD] === "string"
      ? { status: queue[QUEUE_STATUS_FIELD] }
      : {}),
    ...(capacity === undefined ? {} : { capacity }),
    ...(maxWaitSeconds === undefined ? {} : { maxWaitSeconds }),
  };
}

function reportQueueProgress(
  options: GatewayQueueNotifyOptions,
  progress: GatewayQueueProgress | null,
): void {
  try {
    options.logger?.debug("Gateway queue progress", {
      event: "model.gateway.queue",
      providerId: options.providerId,
      ...(progress === null
        ? { status: "started" as const }
        : {
            position: progress.position,
            // 网关的 queued 等状态与日志 status 枚举不同名，单独字段避免类型收窄冲突。
            queueStatus: progress.status,
            capacity: progress.capacity,
            maxWaitSeconds: progress.maxWaitSeconds,
          }),
    });
    options.streamTiming?.onQueueProgress?.(progress);
  } catch {
    /* 观测不能改变 provider 流的转发。 */
  }
}

function trimSseFieldValue(value: string): string {
  return value.startsWith(" ") ? value.slice(1) : value;
}

function safeParseRecord(value: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function readNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
