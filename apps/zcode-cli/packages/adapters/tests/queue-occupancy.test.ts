import { describe, expect, it, vi } from "vitest";
import { createRegistryProviderConfig, parseProviderConfig } from "@zcode/provider";
import {
  createQueueOccupancyProbe,
  parseQueueOccupancyRoutes,
  resolveQueueOccupancyAuthorization,
  resolveQueueOccupancyPersonCount,
  resolveQueueOccupancyRequest,
  resolveQueueOccupancyState,
  summarizeQueueOccupancy,
  type QueueOccupancyApiConfig,
} from "../src/model/queue-occupancy.js";

function createApi(overrides: {
  baseUrl?: string;
  headers?: Record<string, string>;
  queueOccupancy?: Record<string, unknown>;
}): QueueOccupancyApiConfig {
  const provider = createRegistryProviderConfig(
    parseProviderConfig({
      group: "standard-personal",
      access: { type: "api-key", apiKey: "key" },
      api: {
        type: "openai-chat-completions",
        baseUrl: overrides.baseUrl ?? "https://gateway.example.com/gateway/v1",
        ...(overrides.headers ? { headers: overrides.headers } : {}),
        ...(overrides.queueOccupancy ? { queueOccupancy: overrides.queueOccupancy } : {}),
      },
    }),
  );
  if (!provider.ok) throw new Error("invalid provider fixture");
  return provider.config.api;
}

function route(overrides: Record<string, unknown> = {}) {
  return {
    routeId: "route-1",
    routeName: "gpt-4o-prod",
    model: "gpt-4o",
    maxConcurrent: 50,
    active: 32,
    queued: 5,
    activePercent: 64,
    activePlusQueuedPercent: 74,
    ...overrides,
  };
}

describe("网关繁忙度配置与请求解析", () => {
  it("只在显式 enabled 且有可用 API Key 时构造请求，默认路径拼接在 baseUrl 后", () => {
    expect(resolveQueueOccupancyRequest({ api: createApi({}), modelId: "gpt-4o" })).toBeNull();
    expect(
      resolveQueueOccupancyRequest({
        api: createApi({ queueOccupancy: { enabled: false } }),
        modelId: "gpt-4o",
        apiKey: "ag-xxx",
      }),
    ).toBeNull();

    const request = resolveQueueOccupancyRequest({
      api: createApi({ queueOccupancy: { enabled: true } }),
      modelId: "gpt-4o mini",
      apiKey: "ag-xxx",
    });
    expect(request?.url.toString()).toBe(
      "https://gateway.example.com/gateway/v1/models/gpt-4o%20mini/occupancy",
    );
    expect(request?.authorization).toBe("Bearer ag-xxx");
    expect(request?.timeoutMs).toBe(2_000);
  });

  it("API Key 缺失时复用 Provider 的 Bearer 头，两者都没有则不探测", () => {
    const fallback = createApi({
      headers: { authorization: "Bearer header-token" },
      queueOccupancy: { enabled: true },
    });
    expect(resolveQueueOccupancyRequest({ api: fallback, modelId: "gpt-4o" })?.authorization).toBe(
      "Bearer header-token",
    );
    expect(
      resolveQueueOccupancyAuthorization("ag-xxx", { Authorization: "Bearer header-token" }),
    ).toBe("Bearer ag-xxx");
    expect(resolveQueueOccupancyAuthorization(undefined, undefined)).toBeNull();

    const noAuth = createApi({ queueOccupancy: { enabled: true } });
    expect(resolveQueueOccupancyRequest({ api: noAuth, modelId: "gpt-4o" })).toBeNull();
  });

  it("目标 origin 与 Provider baseUrl 不一致时拒绝发送 API Key", () => {
    const request = resolveQueueOccupancyRequest({
      api: createApi({
        queueOccupancy: {
          enabled: true,
          path: "https://evil.example.com/v1/models/{model}/occupancy",
        },
      }),
      modelId: "gpt-4o",
      apiKey: "ag-xxx",
    });
    expect(request).toBeNull();
  });

  it("支持自定义 path 与超时", () => {
    const request = resolveQueueOccupancyRequest({
      api: createApi({
        queueOccupancy: {
          enabled: true,
          path: "/v1/models/{model}/occupancy",
          timeoutMs: 800,
        },
      }),
      modelId: "gpt-4o",
      apiKey: "ag-xxx",
    });
    expect(request?.url.toString()).toBe("https://gateway.example.com/v1/models/gpt-4o/occupancy");
    expect(request?.authorization).toBe("Bearer ag-xxx");
    expect(request?.timeoutMs).toBe(800);
  });

  it("配置 schema 拒绝非法超时、未知字段与旧 jwt 字段", () => {
    expect(() =>
      parseProviderConfig({
        group: "standard-personal",
        access: { type: "api-key", apiKey: "key" },
        api: {
          type: "openai-chat-completions",
          baseUrl: "https://gateway.example.com/v1",
          queueOccupancy: { enabled: true, timeoutMs: 0 },
        },
      }),
    ).toThrow();
    expect(() =>
      parseProviderConfig({
        group: "standard-personal",
        access: { type: "api-key", apiKey: "key" },
        api: {
          type: "openai-chat-completions",
          baseUrl: "https://gateway.example.com/v1",
          queueOccupancy: { enabled: true, unknownField: true },
        },
      }),
    ).toThrow();
    expect(() =>
      parseProviderConfig({
        group: "standard-personal",
        access: { type: "api-key", apiKey: "key" },
        api: {
          type: "openai-chat-completions",
          baseUrl: "https://gateway.example.com/v1",
          queueOccupancy: { enabled: true, jwt: "legacy" },
        },
      }),
    ).toThrow();
  });
});

describe("网关繁忙度聚合与阈值", () => {
  it("数字视图求和、状态视图取最忙路由", () => {
    const snapshot = summarizeQueueOccupancy(
      "gateway",
      "gpt-4o",
      [
        route({ active: 4, queued: 1, maxConcurrent: 10, activePlusQueuedPercent: 50 }),
        route({ routeId: "route-2", active: 6, queued: 0, maxConcurrent: 10, activePlusQueuedPercent: 60 }),
      ],
      1_000,
    );
    expect(snapshot).toMatchObject({
      active: 10,
      maxConcurrent: 20,
      queued: 1,
      worstPercent: 60,
      state: "congested",
      personCount: 6,
      observedAt: 1_000,
    });
    expect(snapshot?.loadPercent).toBe(50);
    expect(snapshot?.pressurePercent).toBeCloseTo(55);
  });

  it("阈值按 60 / 85 / 100 分档，小人数量按 10% 一档并夹在 1~10", () => {
    expect(resolveQueueOccupancyState(59.9, 0)).toBe("idle");
    expect(resolveQueueOccupancyState(60, 0)).toBe("busy");
    expect(resolveQueueOccupancyState(85, 0)).toBe("congested");
    expect(resolveQueueOccupancyState(10, 1)).toBe("congested");
    expect(resolveQueueOccupancyState(100, 0)).toBe("queued");
    expect(resolveQueueOccupancyPersonCount(0)).toBe(1);
    expect(resolveQueueOccupancyPersonCount(60)).toBe(6);
    expect(resolveQueueOccupancyPersonCount(64)).toBe(7);
    expect(resolveQueueOccupancyPersonCount(100)).toBe(10);
    expect(resolveQueueOccupancyPersonCount(180)).toBe(10);
  });

  it("忽略 maxConcurrent<=0 的路由，缺失百分比由客户端计算", () => {
    const routes = parseQueueOccupancyRoutes(
      JSON.stringify([
        route({ maxConcurrent: 0 }),
        route({ active: 5, queued: 5, maxConcurrent: 10, activePercent: undefined, activePlusQueuedPercent: undefined }),
      ]),
    );
    expect(routes).toHaveLength(1);
    expect(routes?.[0]?.activePercent).toBe(50);
    expect(routes?.[0]?.activePlusQueuedPercent).toBe(100);
    expect(parseQueueOccupancyRoutes("not json")).toBeNull();
    expect(parseQueueOccupancyRoutes("{}")).toBeNull();
    expect(summarizeQueueOccupancy("gateway", "gpt-4o", [], 1)).toBeNull();
  });
});

describe("QueueOccupancyProbe", () => {
  function readOccupancy(
    probe: ReturnType<typeof createQueueOccupancyProbe>,
    api: QueueOccupancyApiConfig,
    modelId = "gpt-4o",
  ) {
    return probe.read({ providerId: "gateway", modelId, api, apiKey: "ag-xxx" });
  }

  it("5 秒内复用缓存；401 后负缓存不再请求", async () => {
    let now = 10_000;
    const fetchMock = vi.fn(async () => Response.json([route()]));
    const probe = createQueueOccupancyProbe({ fetch: fetchMock, now: () => now });
    const api = createApi({ queueOccupancy: { enabled: true } });

    const first = await readOccupancy(probe, api);
    expect(first?.state).toBe("congested");
    now += 4_000;
    await readOccupancy(probe, api);
    expect(fetchMock).toHaveBeenCalledOnce();

    const unauthorizedFetch = vi.fn(async () => new Response("denied", { status: 401 }));
    const unauthorized = createQueueOccupancyProbe({
      fetch: unauthorizedFetch,
      now: () => now,
    });
    expect(await readOccupancy(unauthorized, api)).toBeNull();
    expect(await readOccupancy(unauthorized, api)).toBeNull();
    expect(unauthorizedFetch).toHaveBeenCalledOnce();
    // 401/403 是 Provider 级结论，同 Provider 其他模型也不再探测。
    expect(await readOccupancy(unauthorized, api, "gpt-4o-mini")).toBeNull();
    expect(unauthorizedFetch).toHaveBeenCalledOnce();
  });

  it("401/404 负缓存 5 分钟，429 退避期间使用旧快照", async () => {
    let now = 0;
    let status = 200;
    const responses = [Response.json([route()])];
    const fetchMock = vi.fn(async () => {
      const next = responses.shift();
      return next ?? new Response("", { status });
    });
    const probe = createQueueOccupancyProbe({ fetch: fetchMock, now: () => now });
    const api = createApi({ queueOccupancy: { enabled: true } });

    const snapshot = await readOccupancy(probe, api);
    expect(snapshot?.active).toBe(32);

    now += 10_000;
    status = 429;
    const degraded = await readOccupancy(probe, api);
    expect(degraded).toEqual(snapshot);
    const callsAfter429 = fetchMock.mock.calls.length;
    await readOccupancy(probe, api);
    expect(fetchMock.mock.calls.length).toBe(callsAfter429);

    now += 31_000;
    status = 404;
    expect(await readOccupancy(probe, api)).toBeNull();
    const callsAfter404 = fetchMock.mock.calls.length;
    now += 60_000;
    expect(await readOccupancy(probe, api)).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(callsAfter404);
  });

  it("5xx 重试一次，仍失败时返回 60 秒内的旧快照", async () => {
    let now = 0;
    const fetchMock = vi.fn(async () => new Response("", { status: 503 }));
    const probe = createQueueOccupancyProbe({ fetch: fetchMock, now: () => now });
    const api = createApi({ queueOccupancy: { enabled: true } });

    const first = await readOccupancy(probe, api);
    // 首次就失败，没有旧快照。
    expect(first).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.mocked(fetchMock).mockImplementation(async () => Response.json([route()]));
    now += 5_000;
    const snapshot = await readOccupancy(probe, api);
    expect(snapshot?.active).toBe(32);

    vi.mocked(fetchMock).mockImplementation(async () => new Response("", { status: 503 }));
    now += 10_000;
    const beforeFailure = fetchMock.mock.calls.length;
    const fallback = await readOccupancy(probe, api);
    expect(fallback).toEqual(snapshot);
    expect(fetchMock.mock.calls.length).toBe(beforeFailure + 2);
  }, 10_000);

  it("请求带 Bearer API Key、Accept 且禁止重定向", async () => {
    const requests: Request[] = [];
    const probe = createQueueOccupancyProbe({
      fetch: async (input, init) => {
        requests.push(new Request(input, init));
        return Response.json([route()]);
      },
      now: () => 0,
    });
    await probe.read({
      providerId: "gateway",
      modelId: "gpt-4o",
      api: createApi({ queueOccupancy: { enabled: true } }),
      apiKey: "ag-xxx",
    });
    expect(requests[0]?.url).toBe(
      "https://gateway.example.com/gateway/v1/models/gpt-4o/occupancy",
    );
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer ag-xxx");
    expect(requests[0]?.headers.get("accept")).toBe("application/json");
    expect(requests[0]?.redirect).toBe("error");
  });
});
