import { describe, expect, it, vi } from "vitest";
import type { ApiClient, ModelUsageEvent, ModelUsageEventsResult } from "@zcode/shared";
import {
  createLocalAccountUsageSync,
  type LocalAccountUsageCursor,
  type LocalAccountUsageCursorStore,
} from "../src/local-account-usage-sync/contract.js";
import { isPrivateEndpoint } from "../src/local-account-usage-sync/sync.js";

function event(id: string, overrides: Partial<ModelUsageEvent> = {}): ModelUsageEvent {
  return {
    id,
    sessionId: "session-1",
    providerId: "personal",
    modelId: "personal/model-a",
    inputTokens: 10,
    outputTokens: 5,
    toolCalls: 0,
    startedAt: "2026-11-28T01:00:00.000Z",
    endedAt: "2026-11-28T01:01:00.000Z",
    ...overrides,
  };
}

function page(
  events: ModelUsageEvent[],
  options: { nextSinceMs?: number; nextSinceId?: string; hasMore?: boolean } = {},
): ModelUsageEventsResult {
  return {
    events,
    nextSinceMs: options.nextSinceMs ?? 0,
    nextSinceId: options.nextSinceId ?? "",
    hasMore: options.hasMore ?? false,
  };
}

class RecordingApiClient implements ApiClient {
  readonly requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  status = 200;

  async request(input: string | URL, init?: RequestInit): Promise<Response> {
    this.requests.push({ url: String(input), init });
    return new Response("{}", { status: this.status });
  }
}

class MemoryCursorStore implements LocalAccountUsageCursorStore {
  cursor: LocalAccountUsageCursor | null = null;
  readonly writes: LocalAccountUsageCursor[] = [];

  async read(): Promise<LocalAccountUsageCursor | null> {
    return this.cursor;
  }

  async write(cursor: LocalAccountUsageCursor): Promise<void> {
    this.cursor = cursor;
    this.writes.push(cursor);
  }
}

function createHarness(
  options: {
    pages?: ModelUsageEventsResult[];
    endpoint?: string;
    token?: string | null;
    cursor?: LocalAccountUsageCursor | null;
  } = {},
) {
  const api = new RecordingApiClient();
  const store = new MemoryCursorStore();
  store.cursor = options.cursor ?? null;
  let pageIndex = 0;
  const pages = options.pages ?? [page([])];
  const getModelUsageEvents = vi.fn(async () => {
    const next = pages[Math.min(pageIndex, pages.length - 1)]!;
    pageIndex += 1;
    return next;
  });
  const sync = createLocalAccountUsageSync({
    apiClient: api,
    resolveEndpointOrigin: () => options.endpoint ?? "http://127.0.0.1:4780",
    loadZcodeJwtToken: () => (options.token === undefined ? "test-jwt" : options.token),
    cursorStore: store,
    getModelUsageEvents,
  });
  return { api, store, getModelUsageEvents, sync };
}

describe("localAccountUsageSync", () => {
  it("uploads completed local events and advances the cursor after success", async () => {
    const { api, store, sync } = createHarness({
      pages: [
        page([event("1"), event("2", { providerId: "local-gateway:DeepSeek" })], {
          nextSinceMs: 1_700_000_000_000,
          nextSinceId: "2",
        }),
      ],
    });

    const result = await sync.sync();

    expect(result).toEqual({ result: "applied", uploaded: 1, managedSkipped: 1 });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.url).toBe("http://127.0.0.1:4780/api/v1/usage/report");
    expect(api.requests[0]?.init?.headers).toMatchObject({
      authorization: "Bearer test-jwt",
      "content-type": "application/json",
    });
    const body = JSON.parse(String(api.requests[0]?.init?.body)) as {
      events: Array<Record<string, unknown>>;
    };
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({
      idempotencyKey: "agent:1",
      sessionId: "session-1",
      providerId: "personal",
      modelId: "personal/model-a",
      inputTokens: 10,
      outputTokens: 5,
      toolCalls: 0,
    });
    expect(store.writes).toEqual([{ sinceMs: 1_700_000_000_000, sinceId: "2" }]);
  });

  it("keeps the cursor when the upload fails so the overlap window is retried", async () => {
    const { api, store, getModelUsageEvents, sync } = createHarness({
      pages: [page([event("1")], { nextSinceMs: 100, nextSinceId: "1" })],
    });
    api.status = 500;

    const failed = await sync.sync();

    expect(failed).toEqual({ result: "skipped", reason: "error" });
    expect(store.writes).toHaveLength(0);
    expect(store.cursor).toBeNull();

    api.status = 200;
    const retried = await sync.sync();

    expect(retried).toMatchObject({ result: "applied", uploaded: 1 });
    expect(getModelUsageEvents).toHaveBeenCalledTimes(2);
    expect(getModelUsageEvents.mock.calls[1]?.[0]).toMatchObject({ sinceMs: 0, sinceId: "" });
    expect(store.writes).toEqual([{ sinceMs: 100, sinceId: "1" }]);
  });

  it("resumes from the persisted cursor and follows hasMore pages", async () => {
    const { store, getModelUsageEvents, sync } = createHarness({
      cursor: { sinceMs: 50, sinceId: "1" },
      pages: [
        page([event("2")], { nextSinceMs: 60, nextSinceId: "2", hasMore: true }),
        page([event("3")], { nextSinceMs: 70, nextSinceId: "3", hasMore: false }),
      ],
    });

    const result = await sync.sync();

    expect(result).toMatchObject({ result: "applied", uploaded: 2 });
    expect(getModelUsageEvents.mock.calls[0]?.[0]).toMatchObject({ sinceMs: 50, sinceId: "1" });
    expect(getModelUsageEvents.mock.calls[1]?.[0]).toMatchObject({ sinceMs: 60, sinceId: "2" });
    expect(store.cursor).toEqual({ sinceMs: 70, sinceId: "3" });
  });

  it("skips upload when there is nothing new or no local account session", async () => {
    const empty = createHarness({ pages: [page([])] });
    expect(await empty.sync.sync()).toEqual({ result: "unchanged" });
    expect(empty.store.writes).toHaveLength(0);

    const signedOut = createHarness({ token: null });
    expect(await signedOut.sync.sync()).toEqual({ result: "unauthenticated" });
    expect(signedOut.getModelUsageEvents).not.toHaveBeenCalled();
    expect(signedOut.api.requests).toHaveLength(0);

    const publicEndpoint = createHarness({ endpoint: "https://api.z.ai" });
    expect(await publicEndpoint.sync.sync()).toEqual({
      result: "skipped",
      reason: "not-private-endpoint",
    });
    expect(publicEndpoint.getModelUsageEvents).not.toHaveBeenCalled();
  });

  it("shares one in-flight run between timer and terminal triggers", async () => {
    const { sync } = createHarness({ pages: [page([event("1")])] });
    const first = sync.sync();
    const second = sync.sync();
    expect(second).toBe(first);
    await first;
  });
});

describe("isPrivateEndpoint", () => {
  it("only allows local and private network origins", () => {
    expect(isPrivateEndpoint("http://127.0.0.1:4780")).toBe(true);
    expect(isPrivateEndpoint("http://localhost:4780")).toBe(true);
    expect(isPrivateEndpoint("http://192.168.1.10:4780")).toBe(true);
    expect(isPrivateEndpoint("http://10.4.0.2:4780")).toBe(true);
    expect(isPrivateEndpoint("http://172.20.0.1:4780")).toBe(true);
    expect(isPrivateEndpoint("https://api.z.ai")).toBe(false);
    expect(isPrivateEndpoint("not-a-url")).toBe(false);
  });
});
