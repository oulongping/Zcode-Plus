import { z } from "zod";
import {
  ApiKeyAccessConfig,
  ModelConfig,
  ProviderApiConfig,
  ProviderConfig,
  type ModelConfigObject,
  type PersonalProviderConfigRepository,
  type ProviderConfigLayerSnapshot,
  type ProviderConfigLayerUpdate,
} from "@zcode/provider";
import {
  createLocalAccountManagedProviderId,
  isLocalAccountManagedProviderId,
  type ApiClient,
  type ZCodeJwtTokenResolver,
} from "@zcode/shared";
import type { ModelSelection } from "@zcode/shared/model-selection";
import { createServiceLogger } from "#src/logger/serviceLogger.js";

/**
 * 本地账号管理端模型配置自动同步。
 *
 * 背景：桌面端原先只有一个手工维护模型列表的网关供应商；管理端推送新模型后
 * 客户端不会变化。这里按 `/api/v1/client/config` 的 revision 周期性同步，并为每个
 * 管理端供应商写入一个 `local-gateway:<providerId>` 只读 Provider，展示真实供应商名；
 * 同时使用 `/api/v1/gateway/token` 续期网关 Key。
 */
const log = createServiceLogger("local-account-model-sync");

const DEFAULT_INTERVAL_MS = 60_000;
const GATEWAY_TOKEN_REFRESH_MS = 10 * 60_000;
const GATEWAY_TOKEN_MIN_REMAINING_MS = 60_000;
const SUPPORTED_API_TYPES = [
  "openai-chat-completions",
  "openai-responses",
  "anthropic-messages",
] as const;

const modelSchema = z.object({
  modelId: z.string().min(1),
  displayName: z.string().optional(),
  apiType: z.enum(SUPPORTED_API_TYPES).optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  optionSpecs: z.record(z.string(), z.unknown()).optional(),
});

const queueOccupancySchema = z.object({
  enabled: z.boolean().optional(),
  path: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().optional(),
});

const providerSchema = z.object({
  providerId: z.string().min(1),
  displayName: z.string().optional(),
  baseUrl: z.string().min(1),
  enabled: z.boolean().optional(),
  queueOccupancy: queueOccupancySchema.optional(),
  models: z.array(modelSchema).default([]),
});

const clientConfigSchema = z.object({
  code: z.number(),
  data: z.object({
    config: z
      .object({
        schemaVersion: z.number().optional(),
        revision: z.number(),
        managed: z.boolean(),
        source: z.object({ configName: z.string().optional() }).passthrough().nullable().optional(),
        defaults: z
          .object({ providerId: z.string().min(1), modelId: z.string().min(1) })
          .nullable()
          .optional(),
        providers: z.array(providerSchema).default([]),
      })
      .nullable()
      .optional(),
  }),
});

const gatewayTokenSchema = z.object({
  code: z.number(),
  data: z.object({
    token: z.string().min(1),
    expires_at: z.string().optional(),
    base_url: z.string().optional(),
  }),
});

export interface LocalAccountModel {
  readonly providerId: string;
  readonly providerName: string;
  readonly modelId: string;
  readonly qualifiedModelId: string;
  readonly displayName: string;
  readonly apiType: (typeof SUPPORTED_API_TYPES)[number];
  readonly properties?: Record<string, unknown>;
  readonly optionSpecs?: Record<string, unknown>;
}

/** 管理端下发的内置模型繁忙度探针配置。 */
export interface LocalAccountQueueOccupancyConfig {
  readonly enabled: true;
  readonly path?: string;
  readonly timeoutMs?: number;
}

/** 一个管理端供应商在客户端对应的只读 Provider。 */
export interface LocalAccountProviderModels {
  /** 管理端 providerId，同时是模型限定 ID 的前缀。 */
  readonly providerId: string;
  /** 客户端 personal provider ID：local-gateway:<管理端 providerId>。 */
  readonly clientProviderId: string;
  /** 管理端配置的供应商显示名，设置页直接展示该名称。 */
  readonly providerName: string;
  readonly queueOccupancy?: LocalAccountQueueOccupancyConfig;
  readonly models: readonly LocalAccountModel[];
}

export interface LocalAccountModelProjection {
  readonly revision: number;
  readonly configName: string | null;
  /** 客户端到网关使用的协议；Anthropic 上游统一走聊天补全入口。 */
  readonly clientApiType: (typeof SUPPORTED_API_TYPES)[number];
  readonly providers: readonly LocalAccountProviderModels[];
  readonly models: readonly LocalAccountModel[];
  /** 默认模型对应的客户端 Provider ID。 */
  readonly defaultProviderId: string;
  readonly defaultModelId: string;
  readonly gatewayBaseUrl: string;
}

export type LocalAccountModelSyncResult =
  | { readonly result: "applied"; readonly revision: number; readonly modelCount: number }
  | { readonly result: "unchanged"; readonly revision: number }
  | { readonly result: "skipped"; readonly reason: string }
  | { readonly result: "unauthenticated" }
  | { readonly result: "disposed" };

export interface LocalAccountModelConfigSyncOptions {
  readonly apiClient: ApiClient;
  readonly resolveEndpointOrigin: () => string | Promise<string>;
  readonly loadZcodeJwtToken: ZCodeJwtTokenResolver;
  readonly personalRepository: PersonalProviderConfigRepository;
  readonly refreshProviders?: (reason: string) => Promise<unknown> | unknown;
  readonly intervalMs?: number;
  readonly now?: () => number;
}

export class LocalAccountModelConfigSync {
  readonly #options: LocalAccountModelConfigSyncOptions;
  readonly #now: () => number;
  #started = false;
  #disposed = false;
  #unsupported = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #inFlight: Promise<LocalAccountModelSyncResult> | null = null;
  #lastAppliedRevision: number | null = null;
  #lastAppliedToken: string | null = null;
  #gatewayToken: { token: string; expiresAt: number } | null = null;

  constructor(options: LocalAccountModelConfigSyncOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  start(): void {
    if (this.#started || this.#disposed) return;
    this.#started = true;
    void this.sync();
    this.#timer = setInterval(
      () => void this.sync(),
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

  sync(): Promise<LocalAccountModelSyncResult> {
    if (this.#disposed) return Promise.resolve({ result: "disposed" });
    if (this.#inFlight) return this.#inFlight;
    const promise = this.#run().finally(() => {
      if (this.#inFlight === promise) this.#inFlight = null;
    });
    this.#inFlight = promise;
    return promise;
  }

  async #run(): Promise<LocalAccountModelSyncResult> {
    try {
      const token = (await this.#options.loadZcodeJwtToken())?.trim();
      if (!token) return { result: "unauthenticated" };
      const origin = (await this.#options.resolveEndpointOrigin()).trim();
      if (!origin) return { result: "skipped", reason: "no-endpoint" };
      if (this.#unsupported) return { result: "skipped", reason: "unsupported" };
      // 本地账号服务只部署在私有网络；不对生产 Z.ai/BigModel 每分钟发额外请求。
      if (!isPrivateEndpoint(origin)) {
        return { result: "skipped", reason: "not-private-endpoint" };
      }

      const response = await this.#options.apiClient.request(
        new URL("/api/v1/client/config", origin).href,
        {
          method: "GET",
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        },
      );
      if (response.status === 404) this.#unsupported = true;
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        log.debug(undefined, "本地账号未提供管理端模型配置", { status: response.status });
        return { result: "skipped", reason: `http-${response.status}` };
      }
      if (!response.ok) {
        throw new Error(`读取客户端模型配置失败（HTTP ${response.status}）`);
      }
      const parsed = clientConfigSchema.safeParse(await response.json());
      if (!parsed.success) return { result: "skipped", reason: "invalid-payload" };
      const config = parsed.data.data.config;
      if (!config?.managed) {
        const cleared = await this.#clearManagedModels("unmanaged");
        return cleared
          ? { result: "applied", revision: 0, modelCount: 0 }
          : { result: "skipped", reason: "not-managed" };
      }
      const projection = projectLocalAccountClientConfig(config, origin);
      if (!projection) {
        const cleared = await this.#clearManagedModels("no-models");
        return cleared
          ? { result: "applied", revision: config.revision, modelCount: 0 }
          : { result: "skipped", reason: "no-models" };
      }

      const gatewayToken = await this.#resolveGatewayToken(origin, token);
      if (!gatewayToken) return { result: "skipped", reason: "gateway-token-unavailable" };

      const current = await this.#options.personalRepository.read();
      const desiredSignature = projection.providers
        .map((provider) =>
          [
            provider.clientProviderId,
            provider.providerName,
            provider.models.map((model) => model.qualifiedModelId).join("\u0000"),
          ].join("\u0001"),
        )
        .sort()
        .join("\u0002");
      const currentSignature = current.providers
        .keys()
        .filter(isLocalAccountManagedProviderId)
        .map((providerId) =>
          [
            providerId,
            current.providers.getRule(providerId)?.providerName?.trim() ?? "",
            (current.providers.get(providerId)?.personalModelIds ?? []).join("\u0000"),
          ].join("\u0001"),
        )
        .sort()
        .join("\u0002");
      // 多窗口各有自己的 gateway token，不能把“文件里的 token 不是本进程的”当成变更，
      // 否则两个 Host 会每轮互相覆盖。token 只在本地缓存到期时才需要重写。
      const unchanged =
        this.#lastAppliedRevision === projection.revision &&
        this.#lastAppliedToken === gatewayToken.token &&
        desiredSignature === currentSignature;
      if (unchanged) return { result: "unchanged", revision: projection.revision };

      await this.#options.personalRepository.update((snapshot) =>
        buildManagedProviderUpdate(snapshot, projection, {
          gatewayToken: gatewayToken.token,
        }),
      );
      this.#lastAppliedRevision = projection.revision;
      this.#lastAppliedToken = gatewayToken.token;
      await this.#options.refreshProviders?.("local-account-model-config");
      log.info(undefined, "已同步管理端模型配置", {
        revision: projection.revision,
        modelCount: projection.models.length,
        providerCount: projection.providers.length,
      });
      return {
        result: "applied",
        revision: projection.revision,
        modelCount: projection.models.length,
      };
    } catch (error) {
      log.warn(undefined, "同步管理端模型配置失败，将在下一轮重试", { error });
      return { result: "skipped", reason: "error" };
    }
  }

  async #clearManagedModels(reason: string): Promise<boolean> {
    const current = await this.#options.personalRepository.read();
    const managedProviderIds = current.providers.keys().filter(isLocalAccountManagedProviderId);
    const hasModels = managedProviderIds.some(
      (providerId) => (current.providers.get(providerId)?.personalModelIds?.length ?? 0) > 0,
    );
    if (!hasModels) return false;
    await this.#options.personalRepository.update((snapshot) => {
      let providers = snapshot.providers;
      for (const providerId of managedProviderIds) {
        const provider = providers.get(providerId);
        if (!provider) continue;
        providers = providers.set(
          providerId,
          new ProviderConfig({
            group: provider.group,
            logo: provider.logo,
            access: provider.access,
            api: provider.api,
            personalModelIds: [],
            modelOrder: [],
            visibility: provider.visibility,
          }),
        );
      }
      const defaultModelSelection =
        snapshot.defaultModelSelection &&
        isLocalAccountManagedProviderId(snapshot.defaultModelSelection.providerId)
          ? undefined
          : snapshot.defaultModelSelection;
      return {
        providers,
        models: snapshot.models,
        providerOrder: snapshot.providerOrder,
        defaultModelSelection,
      };
    });
    this.#lastAppliedRevision = null;
    this.#lastAppliedToken = null;
    await this.#options.refreshProviders?.("local-account-model-config-cleared");
    log.info(undefined, "管理端已撤销模型推送，清空本地网关模型列表", {
      reason,
      providerCount: managedProviderIds.length,
    });
    return true;
  }

  async #resolveGatewayToken(
    origin: string,
    zcodeJwtToken: string,
  ): Promise<{ token: string; expiresAt: number } | null> {
    const now = this.#now();
    const cached = this.#gatewayToken;
    if (cached && cached.expiresAt - GATEWAY_TOKEN_MIN_REMAINING_MS > now) return cached;
    const response = await this.#options.apiClient.request(
      new URL("/api/v1/gateway/token", origin).href,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${zcodeJwtToken}`,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
    if (!response.ok) {
      log.warn(undefined, "换取网关调用 Key 失败", { status: response.status });
      return null;
    }
    const parsed = gatewayTokenSchema.safeParse(await response.json());
    if (!parsed.success) return null;
    const expiresAt = parseExpiry(parsed.data.data.expires_at, now);
    const token = { token: parsed.data.data.token, expiresAt };
    this.#gatewayToken = token;
    return token;
  }
}

export function projectLocalAccountClientConfig(
  config: z.infer<typeof clientConfigSchema>["data"]["config"],
  endpointOrigin: string,
): LocalAccountModelProjection | null {
  if (!config?.managed) return null;
  const providers = config.providers.filter(
    (provider) => provider.enabled !== false && provider.models.length > 0,
  );
  if (providers.length === 0) return null;
  const gatewayBaseUrl =
    providers[0]?.baseUrl?.trim() || `${endpointOrigin.replace(/\/+$/u, "")}/gateway/v1`;
  const projectedProviders: LocalAccountProviderModels[] = [];
  const models: LocalAccountModel[] = [];
  for (const provider of providers) {
    const providerName = provider.displayName?.trim() || provider.providerId;
    const queueOccupancy: LocalAccountQueueOccupancyConfig | undefined =
      provider.queueOccupancy?.enabled === true
        ? {
            enabled: true,
            ...(provider.queueOccupancy.path ? { path: provider.queueOccupancy.path } : {}),
            ...(provider.queueOccupancy.timeoutMs
              ? { timeoutMs: provider.queueOccupancy.timeoutMs }
              : {}),
          }
        : undefined;
    const providerModels: LocalAccountModel[] = [];
    for (const model of provider.models) {
      const qualifiedModelId = qualifyModelId(provider.providerId, model.modelId);
      const apiType = model.apiType ?? "openai-chat-completions";
      const projected: LocalAccountModel = {
        providerId: provider.providerId,
        providerName,
        modelId: model.modelId,
        qualifiedModelId,
        displayName: model.displayName?.trim() || model.modelId,
        apiType,
        properties: model.properties,
        optionSpecs: model.optionSpecs,
      };
      providerModels.push(projected);
      models.push(projected);
    }
    projectedProviders.push({
      providerId: provider.providerId,
      clientProviderId: createLocalAccountManagedProviderId(provider.providerId),
      providerName,
      ...(queueOccupancy ? { queueOccupancy } : {}),
      models: providerModels,
    });
  }
  if (models.length === 0) return null;
  const preferred = config.defaults
    ? qualifyModelId(config.defaults.providerId, config.defaults.modelId)
    : models[0]!.qualifiedModelId;
  const defaultModel = models.find((model) => model.qualifiedModelId === preferred) ?? models[0]!;
  const defaultProvider = projectedProviders.find((provider) =>
    provider.models.some((model) => model.qualifiedModelId === defaultModel.qualifiedModelId),
  )!;
  // Anthropic 与 OpenAI Chat 都通过网关的 /chat/completions 入口；只有全部模型都是
  // Responses 时才让客户端直接使用 Responses 协议。混合协议暂按聊天补全处理。
  const clientApiType = models.every((model) => model.apiType === "openai-responses")
    ? "openai-responses"
    : "openai-chat-completions";
  return {
    revision: config.revision,
    configName: config.source?.configName?.trim() || null,
    clientApiType,
    providers: projectedProviders,
    models,
    defaultProviderId: defaultProvider.clientProviderId,
    defaultModelId: defaultModel.qualifiedModelId,
    gatewayBaseUrl,
  };
}

export function buildManagedProviderUpdate(
  current: ProviderConfigLayerSnapshot,
  projection: LocalAccountModelProjection,
  options: {
    readonly gatewayToken: string;
  },
): ProviderConfigLayerUpdate {
  const desiredProviderIds = new Set(
    projection.providers.map((provider) => provider.clientProviderId),
  );
  let providers = current.providers;
  let models = current.models;
  // 管理端删除供应商后，旧客户端 Provider 不能继续留在设置页；
  // 同时清理其精确模型规则，避免模型规则随推送次数无限累积。
  for (const providerId of providers.keys().filter(isLocalAccountManagedProviderId)) {
    if (desiredProviderIds.has(providerId)) continue;
    providers = providers.delete(providerId);
    models = models.deleteExactForProvider(providerId);
  }
  for (const provider of projection.providers) {
    const existingRule = current.providers.getRule(provider.clientProviderId);
    const existingConfig = existingRule?.config;
    const modelIds = provider.models.map((model) => model.qualifiedModelId);
    const config = new ProviderConfig({
      group: existingConfig?.group ?? "standard-personal",
      logo: existingConfig?.logo,
      access: new ApiKeyAccessConfig({ apiKey: options.gatewayToken }),
      api: new ProviderApiConfig({
        type: projection.clientApiType,
        baseUrl: projection.gatewayBaseUrl,
        ...(provider.queueOccupancy ? { queueOccupancy: provider.queueOccupancy } : {}),
      }),
      personalModelIds: modelIds,
      modelOrder: modelIds,
      visibility: existingConfig?.visibility,
    });
    providers = providers.setRule({
      ...existingRule,
      providerId: provider.clientProviderId,
      providerName: provider.providerName,
      enabled: true,
      config,
    });
    for (const model of provider.models) {
      models = models.setExact(
        provider.clientProviderId,
        model.qualifiedModelId,
        ModelConfig.fromData({
          enabled: true,
          properties: (model.properties ?? null) as ModelConfigObject["properties"],
          optionSpecs: (model.optionSpecs ?? null) as ModelConfigObject["optionSpecs"],
        }),
      );
    }
  }
  const baseProviderOrder = (current.providerOrder ?? []).filter(
    (providerId) => !isLocalAccountManagedProviderId(providerId),
  );
  const providerOrder = [
    ...baseProviderOrder,
    ...projection.providers.map((provider) => provider.clientProviderId),
  ];
  return {
    providers,
    models,
    providerOrder,
    defaultModelSelection: resolveDefaultSelection(current.defaultModelSelection, projection),
  };
}

function resolveDefaultSelection(
  current: ModelSelection | undefined,
  projection: LocalAccountModelProjection,
): ModelSelection {
  // 非托管选择保持不变。
  if (current && !isLocalAccountManagedProviderId(current.providerId)) return current;
  // 用户已在托管 Provider 里选过其他模型时保留选择；只有旧版单 Provider
  // 或模型已下线等失效情况才回到管理端默认值。
  if (current) {
    const provider = projection.providers.find(
      (item) => item.clientProviderId === current.providerId,
    );
    if (provider?.models.some((model) => model.qualifiedModelId === current.modelId)) {
      return current;
    }
  }
  return { providerId: projection.defaultProviderId, modelId: projection.defaultModelId };
}

function qualifyModelId(providerId: string, modelId: string): string {
  const provider = providerId.trim();
  const model = modelId.trim();
  return model.includes("/") ? model : `${provider}/${model}`;
}

function parseExpiry(value: string | undefined, now: number): number {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : now + GATEWAY_TOKEN_REFRESH_MS;
}

/** 本地账号服务只允许私有网络部署；用于避免向公网生产环境轮询本地专属接口。 */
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

export function createLocalAccountModelConfigSync(
  options: LocalAccountModelConfigSyncOptions,
): LocalAccountModelConfigSync {
  return new LocalAccountModelConfigSync(options);
}
