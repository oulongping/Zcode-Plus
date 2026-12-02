import { describe, expect, it } from "vitest";
import {
  ModelConfigRules,
  ProviderConfigMap,
  type PersonalProviderConfigRepository,
  type ProviderConfigLayerSnapshot,
  type ProviderConfigLayerUpdate,
} from "@zcode/provider";
import type { ApiClient } from "@zcode/shared";
import {
  buildManagedProviderUpdate,
  createLocalAccountModelConfigSync,
  projectLocalAccountClientConfig,
} from "../src/local-account-model-sync/sync.js";

const NOW = Date.parse("2026-11-28T05:00:00.000Z");

const clientConfig = {
  schemaVersion: 1,
  revision: 7,
  managed: true,
  source: { type: "admin", configId: "cfg-1", configName: "生产模型" },
  defaults: { providerId: "DeepSeek", modelId: "deepseek-flash" },
  providers: [
    {
      providerId: "DeepSeek",
      displayName: "DeepSeek",
      kind: "openai-compatible",
      baseUrl: "http://127.0.0.1:4780/gateway/v1",
      authMode: "gateway",
      enabled: true,
      locked: true,
      queueOccupancy: {
        enabled: true,
        path: "models/{model}/occupancy",
        timeoutMs: 1500,
      },
      models: [
        {
          modelId: "deepseek-flash",
          displayName: "deepseek-flash",
          apiType: "openai-chat-completions",
          contextWindow: 128000,
          capabilities: ["text"],
          properties: {
            contextWindow: 128000,
            inputFormat: { supportsText: true },
          },
          optionSpecs: { maxOutputTokens: { max: 8192 } },
        },
      ],
    },
  ],
  features: {},
} as const;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

class MemoryPersonalRepository implements PersonalProviderConfigRepository {
  snapshot: ProviderConfigLayerSnapshot = {
    revision: "personal-0",
    providers: ProviderConfigMap.empty(),
    models: ModelConfigRules.empty(),
    providerOrder: [],
  };
  updateCount = 0;

  async read(): Promise<ProviderConfigLayerSnapshot> {
    return this.snapshot;
  }

  async update(
    transform: (current: ProviderConfigLayerSnapshot) => ProviderConfigLayerUpdate,
  ): Promise<ProviderConfigLayerSnapshot> {
    const next = transform(this.snapshot);
    this.snapshot = {
      revision: `personal-${this.updateCount + 1}`,
      providers: next.providers,
      models: next.models,
      providerOrder: next.providerOrder,
      defaultModelSelection: next.defaultModelSelection,
    };
    this.updateCount += 1;
    return this.snapshot;
  }

  onDidChange(): () => void {
    return () => {};
  }
}

describe("localAccountModelConfigSync", () => {
  it("projects admin client config into qualified gateway models", () => {
    const projection = projectLocalAccountClientConfig(clientConfig, "http://127.0.0.1:4780");
    expect(projection).not.toBeNull();
    expect(projection?.revision).toBe(7);
    expect(projection?.configName).toBe("生产模型");
    expect(projection?.gatewayBaseUrl).toBe("http://127.0.0.1:4780/gateway/v1");
    expect(projection?.models.map((model) => model.qualifiedModelId)).toEqual([
      "DeepSeek/deepseek-flash",
    ]);
    expect(projection?.providers.map((provider) => provider.clientProviderId)).toEqual([
      "local-gateway:DeepSeek",
    ]);
    expect(projection?.providers[0]?.providerName).toBe("DeepSeek");
    expect(projection?.providers[0]?.queueOccupancy).toEqual({
      enabled: true,
      path: "models/{model}/occupancy",
      timeoutMs: 1500,
    });
    expect(projection?.defaultProviderId).toBe("local-gateway:DeepSeek");
    expect(projection?.defaultModelId).toBe("DeepSeek/deepseek-flash");
  });

  it("ignores disabled queue occupancy from admin config", () => {
    const projection = projectLocalAccountClientConfig(
      {
        ...clientConfig,
        providers: [
          {
            ...clientConfig.providers[0],
            queueOccupancy: { enabled: false, timeoutMs: 1500 },
          },
        ],
      },
      "http://127.0.0.1:4780",
    );
    expect(projection?.providers[0]?.queueOccupancy).toBeUndefined();
  });

  it("maps anthropic upstream models to the gateway chat endpoint", () => {
    const projection = projectLocalAccountClientConfig(
      {
        ...clientConfig,
        providers: [
          {
            ...clientConfig.providers[0],
            models: [{ ...clientConfig.providers[0].models[0], apiType: "anthropic-messages" }],
          },
        ],
      },
      "http://127.0.0.1:4780",
    );
    expect(projection?.clientApiType).toBe("openai-chat-completions");
  });

  it("writes one managed provider per admin provider with its display name", async () => {
    const repository = new MemoryPersonalRepository();
    const projection = projectLocalAccountClientConfig(clientConfig, "http://127.0.0.1:4780")!;
    const update = buildManagedProviderUpdate(repository.snapshot, projection, {
      gatewayToken: "zgw_test",
    });
    const snapshot = await repository.update(() => update);
    const provider = snapshot.providers.get("local-gateway:DeepSeek");
    expect(snapshot.providers.getRule("local-gateway:DeepSeek")?.providerName).toBe("DeepSeek");
    expect(provider?.api?.baseUrl).toBe("http://127.0.0.1:4780/gateway/v1");
    expect(provider?.api?.queueOccupancy).toEqual({
      enabled: true,
      path: "models/{model}/occupancy",
      timeoutMs: 1500,
    });
    expect(provider?.access?.type === "api-key" ? provider.access.apiKey : null).toBe("zgw_test");
    expect(provider?.personalModelIds).toEqual(["DeepSeek/deepseek-flash"]);
    expect(snapshot.defaultModelSelection).toEqual({
      providerId: "local-gateway:DeepSeek",
      modelId: "DeepSeek/deepseek-flash",
    });
  });

  it("removes stale managed providers and keeps legacy selection remapped", async () => {
    const repository = new MemoryPersonalRepository();
    const projection = projectLocalAccountClientConfig(clientConfig, "http://127.0.0.1:4780")!;
    // 旧版同步器只写一个 local-gateway；升级后应被拆分并清理。
    const legacy = buildManagedProviderUpdate(
      repository.snapshot,
      {
        ...projection,
        providers: [
          {
            ...projection.providers[0]!,
            clientProviderId: "local-gateway",
            providerName: "Local Gateway",
          },
        ],
        defaultProviderId: "local-gateway",
      },
      { gatewayToken: "zgw_legacy" },
    );
    const seeded = await repository.update(() => legacy);
    expect(seeded.providers.get("local-gateway")).toBeDefined();
    expect(seeded.defaultModelSelection?.providerId).toBe("local-gateway");

    const update = buildManagedProviderUpdate(seeded, projection, { gatewayToken: "zgw_test" });
    const snapshot = await repository.update(() => update);
    expect(snapshot.providers.get("local-gateway")).toBeUndefined();
    expect(snapshot.providers.get("local-gateway:DeepSeek")).toBeDefined();
    expect(snapshot.defaultModelSelection).toEqual({
      providerId: "local-gateway:DeepSeek",
      modelId: "DeepSeek/deepseek-flash",
    });
    expect(snapshot.models.getExact("local-gateway", "DeepSeek/deepseek-flash")).toBeUndefined();
  });

  it("applies once per revision and skips unchanged polls", async () => {
    const repository = new MemoryPersonalRepository();
    const calls: string[] = [];
    let refreshes = 0;
    const apiClient: ApiClient = {
      async request(input) {
        const url = String(input);
        calls.push(url);
        if (url.endsWith("/api/v1/client/config")) {
          return jsonResponse({ code: 0, msg: "", data: { config: clientConfig } });
        }
        if (url.endsWith("/api/v1/gateway/token")) {
          return jsonResponse({
            code: 0,
            msg: "",
            data: { token: "zgw_test", expires_at: "2026-11-28T05:15:00.000Z" },
          });
        }
        return jsonResponse({ code: 404, msg: "not found" }, 404);
      },
    };
    const sync = createLocalAccountModelConfigSync({
      apiClient,
      resolveEndpointOrigin: () => "http://127.0.0.1:4780",
      loadZcodeJwtToken: () => "local-jwt",
      personalRepository: repository,
      refreshProviders: () => {
        refreshes += 1;
      },
      now: () => NOW,
    });
    const first = await sync.sync();
    expect(first).toMatchObject({ result: "applied", revision: 7, modelCount: 1 });
    expect(repository.updateCount).toBe(1);
    expect(refreshes).toBe(1);
    const second = await sync.sync();
    expect(second).toEqual({ result: "unchanged", revision: 7 });
    expect(repository.updateCount).toBe(1);
    expect(calls.filter((url) => url.endsWith("/api/v1/gateway/token"))).toHaveLength(1);
  });

  it("clears managed models when the admin assignment is revoked", async () => {
    const repository = new MemoryPersonalRepository();
    let payload: unknown = { code: 0, msg: "", data: { config: clientConfig } };
    const apiClient: ApiClient = {
      async request(input) {
        const url = String(input);
        if (url.endsWith("/api/v1/client/config")) return jsonResponse(payload);
        if (url.endsWith("/api/v1/gateway/token")) {
          return jsonResponse({
            code: 0,
            msg: "",
            data: { token: "zgw_test", expires_at: "2026-11-28T05:15:00.000Z" },
          });
        }
        return jsonResponse({ code: 404, msg: "not found" }, 404);
      },
    };
    const sync = createLocalAccountModelConfigSync({
      apiClient,
      resolveEndpointOrigin: () => "http://127.0.0.1:4780",
      loadZcodeJwtToken: () => "local-jwt",
      personalRepository: repository,
      now: () => NOW,
    });
    await expect(sync.sync()).resolves.toMatchObject({ result: "applied", modelCount: 1 });
    payload = {
      code: 0,
      msg: "",
      data: {
        config: {
          schemaVersion: 1,
          revision: 0,
          managed: false,
          source: null,
          defaults: null,
          providers: [],
          features: {},
        },
      },
    };
    await expect(sync.sync()).resolves.toMatchObject({ result: "applied", modelCount: 0 });
    expect(repository.snapshot.providers.get("local-gateway:DeepSeek")?.personalModelIds).toEqual(
      [],
    );
    expect(repository.snapshot.defaultModelSelection).toBeUndefined();
  });

  it("does not poll public production endpoints", async () => {
    const repository = new MemoryPersonalRepository();
    let requests = 0;
    const apiClient: ApiClient = {
      async request() {
        requests += 1;
        return jsonResponse({ code: 404, msg: "not found" }, 404);
      },
    };
    const sync = createLocalAccountModelConfigSync({
      apiClient,
      resolveEndpointOrigin: () => "https://api.z.ai",
      loadZcodeJwtToken: () => "remote-jwt",
      personalRepository: repository,
      now: () => NOW,
    });
    await expect(sync.sync()).resolves.toEqual({
      result: "skipped",
      reason: "not-private-endpoint",
    });
    expect(requests).toBe(0);
    expect(repository.updateCount).toBe(0);
  });
});
