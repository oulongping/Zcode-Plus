import { describe, expect, it, vi } from "vitest";
import type { ModelNetworkStatusEvent, ModelStreamEvent } from "@zcode/contracts";
import { classifyModelFailure } from "../src/model/failure-classifier.js";
import { ProviderBusinessError } from "../src/model/model-execution.js";
import {
  GATEWAY_QUEUE_NOTIFY_HEADER,
  createGatewayQueueNotifyFetch,
} from "../src/model/gateway-queue-notify.js";
import {
  createStreamActivitySignal,
  readNextWithStreamIdleTimeout,
} from "../src/model/stream-idle-timeout.js";
import {
  TestProviderConfigFixture,
  createTestAiSdkModelAdapter,
} from "./test-provider-config.js";
import { executeAdapterStreamText } from "./test-adapter-model.js";

const PROVIDER_ID = "gateway";
const MODEL_ID = "gateway-model";
const JSON_HEADERS = { "content-type": "application/json" };

function sseResponse(frames: readonly string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) {
          controller.enqueue(encoder.encode(frame));
        }
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function sseFrame(data: unknown, event?: string): string {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  return `${event ? `event: ${event}\n` : ""}data: ${body}\n\n`;
}

function chatChunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return sseFrame({
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: 1,
    model: MODEL_ID,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
}

function queueChunk(position: number): string {
  return sseFrame({
    id: "chatcmpl-queue",
    object: "chat.completion.chunk",
    created: 1,
    model: MODEL_ID,
    choices: [{ index: 0, delta: { content: "" }, finish_reason: null }],
    queue: { position, status: "queued", max_wait_seconds: 600 },
  });
}

function queueErrorFrame(code: string, retryAfter: number): string {
  return sseFrame(
    {
      error: {
        type: "server_busy",
        code,
        message: "gateway queue is busy",
        retry_after: retryAfter,
        queue: { position: 128, capacity: 300, max_wait_seconds: 600 },
      },
    },
    "error",
  );
}

function createQueueTransport(responses: Array<() => Response>) {
  const requests: RequestInit[] = [];
  let index = 0;
  const transport = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(init ?? {});
    const next = responses[index++];
    if (!next) throw new Error("unexpected provider request");
    return next();
  }) as unknown as typeof globalThis.fetch;
  return { requests, transport };
}

function createGatewayAdapter(options: {
  modelQueueNotify?: boolean;
  status?: ModelNetworkStatusEvent[];
  transport: typeof globalThis.fetch;
  maxAttempts?: number;
}) {
  return createTestAiSdkModelAdapter({
    env: {},
    ...(options.modelQueueNotify === undefined ? {} : { queueNotify: options.modelQueueNotify }),
    registry: new TestProviderConfigFixture({
      env: {},
      providers: {
        [PROVIDER_ID]: {
          kind: "openai-compatible",
          baseURL: "https://gateway.test/v1",
          apiKey: "test-key",
        },
      },
    }),
    retry: { maxAttempts: options.maxAttempts ?? 1, baseDelayMs: 0, maxDelayMs: 0, jitter: false },
    statusSink: {
      publish: (event) => {
        options.status?.push(event);
      },
    },
    transport: options.transport,
  });
}

async function drainStream(adapter: ReturnType<typeof createGatewayAdapter>): Promise<ModelStreamEvent[]> {
  const events: ModelStreamEvent[] = [];
  for await (const event of executeAdapterStreamText(adapter, {
    providerId: PROVIDER_ID as never,
    modelId: MODEL_ID as never,
    messages: [{ role: "user", content: "hello" }],
  })) {
    events.push(event);
  }
  return events;
}

describe("gateway queue notify request header", () => {
  it("adds x-queue-notify by default and keeps an explicit provider value", async () => {
    const requests: RequestInit[] = [];
    const transport = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init ?? {});
      return Response.json({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 1,
        model: MODEL_ID,
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }) as unknown as typeof globalThis.fetch;

    const adapter = createGatewayAdapter({ transport });
    const model = adapter.createModel({ providerId: PROVIDER_ID as never, modelId: MODEL_ID as never });
    await model.generateText({ messages: [{ role: "user", content: "hello" }] });

    expect(new Headers(requests[0]?.headers).get(GATEWAY_QUEUE_NOTIFY_HEADER)).toBe("true");
  });

  it("does not override an explicit provider header", async () => {
    const requests: RequestInit[] = [];
    const transport = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init ?? {});
      return Response.json({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 1,
        model: MODEL_ID,
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }) as unknown as typeof globalThis.fetch;

    const adapter = createTestAiSdkModelAdapter({
      env: {},
      registry: new TestProviderConfigFixture({
        env: {},
        providers: {
          [PROVIDER_ID]: {
            kind: "openai-compatible",
            baseURL: "https://gateway.test/v1",
            apiKey: "test-key",
            headers: { [GATEWAY_QUEUE_NOTIFY_HEADER]: "false" },
          },
        },
      }),
      retry: { maxAttempts: 1 },
      transport,
    });
    const model = adapter.createModel({ providerId: PROVIDER_ID as never, modelId: MODEL_ID as never });
    await model.generateText({ messages: [{ role: "user", content: "hello" }] });

    expect(new Headers(requests[0]?.headers).get(GATEWAY_QUEUE_NOTIFY_HEADER)).toBe("false");
  });

  it("keeps the old request shape when modelStream.queueNotify is off", async () => {
    const requests: RequestInit[] = [];
    const transport = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init ?? {});
      return Response.json({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 1,
        model: MODEL_ID,
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }) as unknown as typeof globalThis.fetch;

    const adapter = createGatewayAdapter({ transport, modelQueueNotify: false });
    const model = adapter.createModel({ providerId: PROVIDER_ID as never, modelId: MODEL_ID as never });
    await model.generateText({ messages: [{ role: "user", content: "hello" }] });

    expect(new Headers(requests[0]?.headers).has(GATEWAY_QUEUE_NOTIFY_HEADER)).toBe(false);
  });
});

describe("gateway queue SSE frames", () => {
  it("consumes queue progress frames, keeps comments, and reports queue end", async () => {
    const progress: Array<Record<string, unknown> | null> = [];
    const frames = [
      queueChunk(37),
      ": queued 37\n\n",
      sseFrame({ type: "ping", queue: { position: 36, status: "queued", max_wait_seconds: 600 } }, "ping"),
      chatChunk({ content: "hi" }),
      sseFrame("[DONE]"),
    ];
    const fetch = createGatewayQueueNotifyFetch(
      async () => sseResponse(frames),
      {
        enabled: true,
        providerId: PROVIDER_ID,
        streamTiming: {
          onQueueProgress: (value) => {
            progress.push(value === null ? null : { ...value });
          },
        },
      },
    );

    const response = await fetch("https://gateway.test/v1/chat/completions", {});
    const body = await response.text();

    expect(body).toContain(": queued 37");
    expect(body).toContain('"content":"hi"');
    expect(body).not.toContain('"queue"');
    expect(progress).toEqual([
      { position: 37, status: "queued", maxWaitSeconds: 600 },
      { position: 36, status: "queued", maxWaitSeconds: 600 },
      null,
    ]);
  });

  it("buffers frames split across transport chunks and preserves CRLF framing", async () => {
    const encoder = new TextEncoder();
    const pieces = [
      'event: ping\r\ndata: {"type":"ping","queue":{"position":12,"status":"queued"}}\r\n\r\n',
      'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}\r\n\r\n',
    ];
    const fetch = createGatewayQueueNotifyFetch(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(pieces[0]!.slice(0, 20)));
              controller.enqueue(encoder.encode(pieces[0]!.slice(20)));
              controller.enqueue(encoder.encode(pieces[1]!));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
      { enabled: true, providerId: PROVIDER_ID },
    );

    const body = await (await fetch("https://gateway.test/v1/chat/completions", {})).text();
    expect(body).toBe(pieces[1]);
  });
});

describe("gateway queue integration", () => {
  it("does not treat queue placeholders as empty completion and publishes position updates", async () => {
    const status: ModelNetworkStatusEvent[] = [];
    const { requests, transport } = createQueueTransport([
      () =>
        sseResponse([
          queueChunk(37),
          queueChunk(12),
          chatChunk({ role: "assistant", content: "" }),
          chatChunk({ content: "hello" }),
          chatChunk({}, "stop"),
          sseFrame("[DONE]"),
        ]),
    ]);
    const adapter = createGatewayAdapter({ status, transport });

    const events = await drainStream(adapter);
    const text = events
      .filter((event): event is Extract<ModelStreamEvent, { type: "text_delta" }> => event.type === "text_delta")
      .map((event) => event.text)
      .join("");

    expect(text).toBe("hello");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(new Headers(requests[0]?.headers).get(GATEWAY_QUEUE_NOTIFY_HEADER)).toBe("true");
    expect(status.filter((event) => event.type === "model_request_queue_wait")).toEqual([
      expect.objectContaining({ queue: { position: 37, status: "queued", maxWaitSeconds: 600 } }),
      expect.objectContaining({ queue: { position: 12, status: "queued", maxWaitSeconds: 600 } }),
      expect.objectContaining({ queue: null }),
    ]);
  });

  it(
    "retries a queue_saturated SSE error with the body retry_after",
    async () => {
    const status: ModelNetworkStatusEvent[] = [];
    const { transport } = createQueueTransport([
      () => sseResponse([queueErrorFrame("queue_saturated", 5)]),
      () =>
        sseResponse([
          chatChunk({ content: "after retry" }),
          chatChunk({}, "stop"),
          sseFrame("[DONE]"),
        ]),
    ]);
    const adapter = createGatewayAdapter({ status, transport, maxAttempts: 2 });

    const events = await drainStream(adapter);
    const text = events
      .filter((event): event is Extract<ModelStreamEvent, { type: "text_delta" }> => event.type === "text_delta")
      .map((event) => event.text)
      .join("");

    expect(text).toBe("after retry");
    expect(transport).toHaveBeenCalledTimes(2);
    expect(status).toContainEqual(
      expect.objectContaining({
        type: "model_retry_scheduled",
        reason: "provider_overloaded",
        retryAfterMs: 5_000,
        delayMs: 5_000,
      }),
    );
    },
    // 真实等待 retry_after=5s，避免 5s 默认超时误判为挂起。
    15_000,
  );

  it("maps an HTTP 499 queue_timeout JSON body to a retryable timeout", async () => {
    const status: ModelNetworkStatusEvent[] = [];
    const { transport } = createQueueTransport([
      () =>
        new Response(
          JSON.stringify({
            error: {
              type: "server_busy",
              code: "queue_timeout",
              message: "queue wait timed out",
              retry_after: 1,
              queue: { position: 120, capacity: 300, max_wait_seconds: 600 },
            },
          }),
          { status: 499, headers: JSON_HEADERS },
        ),
      () =>
        sseResponse([
          chatChunk({ content: "after timeout" }),
          chatChunk({}, "stop"),
          sseFrame("[DONE]"),
        ]),
    ]);
    const adapter = createGatewayAdapter({ status, transport, maxAttempts: 2 });

    const events = await drainStream(adapter);
    expect(
      events
        .filter((event) => event.type === "text_delta")
        .map((event) => (event as Extract<ModelStreamEvent, { type: "text_delta" }>).text)
        .join(""),
    ).toBe("after timeout");
    expect(status).toContainEqual(
      expect.objectContaining({
        type: "model_retry_scheduled",
        reason: "timeout",
        retryAfterMs: 1_000,
        statusCode: 499,
      }),
    );
  });
});

describe("gateway queue idle timeout", () => {
  it("queue progress resets the stream idle timeout while waiting", async () => {
    vi.useFakeTimers();
    try {
      let resolveNext!: (value: IteratorResult<unknown>) => void;
      const iterator = {
        next: () => new Promise<IteratorResult<unknown>>((resolve) => (resolveNext = resolve)),
      };
      const controller = new AbortController();
      const activity = createStreamActivitySignal();
      const read = readNextWithStreamIdleTimeout(iterator, {
        abortController: controller,
        activitySignal: activity,
        timeoutMs: 1_000,
      });

      await vi.advanceTimersByTimeAsync(800);
      activity.touch();
      await vi.advanceTimersByTimeAsync(800);
      expect(controller.signal.aborted).toBe(false);

      resolveNext({ done: true, value: undefined });
      await expect(read).resolves.toEqual({ done: true, value: undefined });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("gateway queue failure classification scope", () => {
  it("keeps non-queue 499 business errors terminal", () => {
    const failure = classifyModelFailure(
      new ProviderBusinessError({
        providerCode: "unknown_auth_problem",
        providerId: PROVIDER_ID,
        providerKind: "openai-compatible",
        providerMessage: "not a queue error",
        responseStatus: 499,
        statusCode: 499,
      }),
    );

    expect(failure.retryable).toBe(false);
  });

  it("classifies queue_full as retryable overload", () => {
    const failure = classifyModelFailure(
      new ProviderBusinessError({
        providerCode: "queue_full",
        providerId: PROVIDER_ID,
        providerKind: "openai-compatible",
        responseStatus: 503,
        retryAfterMs: 2_000,
      }),
    );

    expect(failure).toMatchObject({
      retryable: true,
      reason: "provider_overloaded",
      retryAfterMs: 2_000,
    });
  });
});
