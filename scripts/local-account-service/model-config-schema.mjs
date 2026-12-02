/** 模型配置文档的校验、客户端投影与模型路由纯函数。 */
import { createHash } from "node:crypto";

const PROVIDER_ID_PATTERN = /^[A-Za-z0-9._-]+$/u;
const MODEL_ID_PATTERN = /^[A-Za-z0-9._:/@-]+$/u;
const MODEL_API_TYPES = new Set([
  "openai-chat-completions",
  "openai-responses",
  "anthropic-messages",
]);
const REASONING_LEVELS = new Set(["disabled", "low", "high", "max"]);
const DEFAULT_QUEUE_OCCUPANCY_PATH = "models/{model}/occupancy";

function requireString(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} 不能为空`);
  }
  return value.trim();
}

function normalizeBoolean(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}

function normalizePositiveInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : undefined;
}

function normalizeNonNegativeNumber(value, label) {
  if (value == null || value === "") {
    return undefined;
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw new Error(`${label} 必须是非负数字`);
  }
  return number;
}

/**
 * 模型积分定价：每百万 input/output token 的积分单价。
 * 只在管理端与网关内部使用，不进入客户端投影。
 */
function normalizePricing(raw, index) {
  if (raw == null) {
    return undefined;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`models[${index}].pricing 必须是对象`);
  }
  const inputPerMillionCredits = normalizeNonNegativeNumber(
    raw.inputPerMillionCredits,
    `models[${index}].pricing.inputPerMillionCredits`,
  );
  const outputPerMillionCredits = normalizeNonNegativeNumber(
    raw.outputPerMillionCredits,
    `models[${index}].pricing.outputPerMillionCredits`,
  );
  if (inputPerMillionCredits === undefined && outputPerMillionCredits === undefined) {
    return undefined;
  }
  return {
    ...(inputPerMillionCredits === undefined ? {} : { inputPerMillionCredits }),
    ...(outputPerMillionCredits === undefined ? {} : { outputPerMillionCredits }),
  };
}

function normalizeApiType(value, label) {
  const apiType =
    typeof value === "string" && value.trim() ? value.trim() : "openai-chat-completions";
  if (!MODEL_API_TYPES.has(apiType)) {
    throw new Error(
      `${label} 目前只支持 openai-chat-completions / openai-responses / anthropic-messages`,
    );
  }
  return apiType;
}

/**
 * 内置模型繁忙度探针配置。只在 enabled=true 时下发；关闭视为未配置，
 * 客户端下一次同步会移除该字段并隐藏繁忙度 UI。
 */
function normalizeQueueOccupancy(raw, index) {
  if (raw == null) {
    return undefined;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`providers[${index}].queueOccupancy 必须是对象`);
  }
  if (raw.enabled !== true) {
    return undefined;
  }
  const path = typeof raw.path === "string" && raw.path.trim() ? raw.path.trim() : "";
  if (path && path !== DEFAULT_QUEUE_OCCUPANCY_PATH) {
    // 管理端网关只代理标准路径；允许自定义会让客户端请求落到未实现的网关路由。
    throw new Error(
      `providers[${index}].queueOccupancy.path 固定为 ${DEFAULT_QUEUE_OCCUPANCY_PATH}`,
    );
  }
  const timeoutMs = normalizePositiveInteger(raw.timeoutMs);
  return {
    enabled: true,
    path: DEFAULT_QUEUE_OCCUPANCY_PATH,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

function normalizeReasoningLevels(value, reasonLabel) {
  if (value == null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`${reasonLabel} 必须是数组`);
  }
  const levels = [...new Set(value.map((item) => String(item ?? "").trim()).filter(Boolean))];
  for (const level of levels) {
    if (!REASONING_LEVELS.has(level)) {
      throw new Error(`${reasonLabel} 包含不支持的档位：${level}`);
    }
  }
  return levels;
}

function normalizeInputFormat(raw, capabilities) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const capabilitySet = new Set(capabilities);
  return {
    supportsText: normalizeBoolean(source.supportsText, true),
    supportsImage: normalizeBoolean(
      source.supportsImage,
      capabilitySet.has("image") || capabilitySet.has("vision"),
    ),
    supportsVideo: normalizeBoolean(source.supportsVideo, capabilitySet.has("video")),
    supportsAudio: normalizeBoolean(source.supportsAudio, capabilitySet.has("audio")),
    supportsPdf: normalizeBoolean(source.supportsPdf, capabilitySet.has("pdf")),
  };
}

function deriveCapabilities(model) {
  const capabilities = [];
  if (model.inputFormat.supportsText) capabilities.push("text");
  if (model.inputFormat.supportsImage) capabilities.push("image");
  if (model.inputFormat.supportsVideo) capabilities.push("video");
  if (model.inputFormat.supportsAudio) capabilities.push("audio");
  if (model.inputFormat.supportsPdf) capabilities.push("pdf");
  if (model.supportsToolCall) capabilities.push("tools");
  if (model.reasoningLevels.length) capabilities.push("reasoning");
  return capabilities;
}

function normalizeModel(raw, index) {
  if (!raw || typeof raw !== "object") {
    throw new Error(`models[${index}] 必须是对象`);
  }
  const modelId = requireString(raw.modelId, `models[${index}].modelId`);
  if (!MODEL_ID_PATTERN.test(modelId)) {
    throw new Error(
      `models[${index}].modelId 只能包含字母、数字、点、下划线、冒号、斜杠、@ 和短横线`,
    );
  }
  const rawCapabilities = Array.isArray(raw.capabilities)
    ? raw.capabilities.filter((item) => typeof item === "string" && item.trim())
    : [];
  const inputFormat = normalizeInputFormat(raw.inputFormat, rawCapabilities);
  const optionSpecs =
    raw.optionSpecs && typeof raw.optionSpecs === "object" && !Array.isArray(raw.optionSpecs)
      ? raw.optionSpecs
      : {};
  const reasoningLevels = normalizeReasoningLevels(
    raw.reasoningLevels ?? optionSpecs.reasoningLevel?.values,
    `models[${index}].reasoningLevels`,
  );
  const pricing = normalizePricing(raw.pricing, index);
  const model = {
    modelId,
    displayName: requireString(raw.displayName ?? modelId, `models[${index}].displayName`),
    apiType: normalizeApiType(raw.apiType, `models[${index}].apiType`),
    contextWindow: normalizePositiveInteger(raw.contextWindow),
    inputFormat,
    maxOutputTokens: normalizePositiveInteger(
      raw.maxOutputTokens ?? optionSpecs.maxOutputTokens?.max,
    ),
    reasoningLevels,
    supportsToolCall: normalizeBoolean(
      raw.supportsToolCall,
      rawCapabilities.includes("tools") || rawCapabilities.includes("tool_call"),
    ),
    supportsJsonSchemaOutput: normalizeBoolean(raw.supportsJsonSchemaOutput, false),
    supportsNativeWebSearch: normalizeBoolean(raw.supportsNativeWebSearch, false),
    supportsMidConversationSystem: normalizeBoolean(raw.supportsMidConversationSystem, false),
    ...(pricing ? { pricing } : {}),
  };
  model.capabilities = rawCapabilities.length ? rawCapabilities : deriveCapabilities(model);
  return model;
}

function normalizeProvider(raw, index) {
  if (!raw || typeof raw !== "object") {
    throw new Error(`providers[${index}] 必须是对象`);
  }
  const providerId = requireString(raw.providerId, `providers[${index}].providerId`);
  if (!PROVIDER_ID_PATTERN.test(providerId)) {
    throw new Error(`providers[${index}].providerId 只能包含字母、数字、点、下划线和短横线`);
  }
  const kind =
    typeof raw.kind === "string" && raw.kind.trim() ? raw.kind.trim() : "openai-compatible";
  if (kind !== "openai-compatible") {
    throw new Error(`providers[${index}].kind 目前只支持 openai-compatible`);
  }
  const upstreamBaseUrl = requireString(raw.upstreamBaseUrl, `providers[${index}].upstreamBaseUrl`);
  let parsedUrl;
  try {
    parsedUrl = new URL(upstreamBaseUrl);
  } catch {
    throw new Error(`providers[${index}].upstreamBaseUrl 不是合法 URL`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`providers[${index}].upstreamBaseUrl 只支持 http/https`);
  }
  if (!Array.isArray(raw.models) || raw.models.length === 0) {
    throw new Error(`providers[${index}].models 至少需要一个模型`);
  }
  const queueOccupancy = normalizeQueueOccupancy(raw.queueOccupancy, index);
  return {
    providerId,
    displayName: requireString(raw.displayName ?? providerId, `providers[${index}].displayName`),
    kind,
    upstreamBaseUrl: upstreamBaseUrl.replace(/\/+$/u, ""),
    upstreamSecretRef:
      typeof raw.upstreamSecretRef === "string" && raw.upstreamSecretRef.trim()
        ? raw.upstreamSecretRef.trim()
        : providerId,
    models: raw.models.map(normalizeModel),
    ...(queueOccupancy ? { queueOccupancy } : {}),
    enabled: raw.enabled !== false,
    locked: raw.locked !== false,
  };
}

export function validateModelConfig(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("配置必须是 JSON 对象");
  }
  const schemaVersion = Number(input.schemaVersion ?? 1);
  if (schemaVersion !== 1) {
    throw new Error("目前只支持 schemaVersion=1");
  }
  if (!Array.isArray(input.providers) || input.providers.length === 0) {
    throw new Error("providers 至少需要一个供应商");
  }
  const providers = input.providers.map(normalizeProvider);
  const enabledProviders = providers.filter((provider) => provider.enabled);
  if (enabledProviders.length === 0) {
    throw new Error("至少需要一个 enabled=true 的供应商");
  }
  const defaultsInput = input.defaults && typeof input.defaults === "object" ? input.defaults : {};
  const firstProvider = enabledProviders[0];
  const firstModel = firstProvider.models[0];
  const defaultProviderId =
    typeof defaultsInput.providerId === "string" && defaultsInput.providerId.trim()
      ? defaultsInput.providerId.trim()
      : firstProvider.providerId;
  const defaultModelId =
    typeof defaultsInput.modelId === "string" && defaultsInput.modelId.trim()
      ? defaultsInput.modelId.trim()
      : firstModel.modelId;
  const defaultProvider = enabledProviders.find(
    (provider) => provider.providerId === defaultProviderId,
  );
  if (!defaultProvider) {
    throw new Error(`defaults.providerId 不存在或未启用：${defaultProviderId}`);
  }
  if (!defaultProvider.models.some((model) => model.modelId === defaultModelId)) {
    throw new Error(`defaults.modelId 不在供应商 ${defaultProviderId} 的模型清单中`);
  }
  return {
    schemaVersion: 1,
    defaults: { providerId: defaultProviderId, modelId: defaultModelId },
    providers,
    features:
      input.features && typeof input.features === "object" && !Array.isArray(input.features)
        ? input.features
        : {},
  };
}

export function listGatewayModels(configJson) {
  const models = [];
  for (const provider of configJson.providers ?? []) {
    if (provider.enabled === false) {
      continue;
    }
    for (const model of provider.models ?? []) {
      models.push({
        id: `${provider.providerId}/${model.modelId}`,
        providerId: provider.providerId,
        providerDisplayName: provider.displayName,
        modelId: model.modelId,
        displayName: model.displayName ?? model.modelId,
        apiType: model.apiType,
        contextWindow: model.contextWindow,
        capabilities: model.capabilities ?? [],
        inputFormat: model.inputFormat,
        maxOutputTokens: model.maxOutputTokens,
        reasoningLevels: model.reasoningLevels,
        supportsToolCall: model.supportsToolCall,
      });
    }
  }
  return models;
}

export function resolveGatewayModel(configJson, requestedModel) {
  const requested = typeof requestedModel === "string" ? requestedModel.trim() : "";
  if (!requested) {
    return { error: "缺少 model" };
  }
  const providers = (configJson.providers ?? []).filter((provider) => provider.enabled !== false);
  if (requested.includes("/")) {
    const [providerId, ...rest] = requested.split("/");
    const modelId = rest.join("/");
    const provider = providers.find((item) => item.providerId === providerId);
    const model = provider?.models.find((item) => item.modelId === modelId);
    if (!provider || !model) {
      return { error: `模型未授权或不存在：${requested}`, code: "model_not_found" };
    }
    return { provider, model, gatewayModelId: requested };
  }
  const candidates = [];
  for (const provider of providers) {
    for (const model of provider.models) {
      if (model.modelId === requested) {
        candidates.push({ provider, model });
      }
    }
  }
  if (candidates.length === 0) {
    return { error: `模型未授权或不存在：${requested}`, code: "model_not_found" };
  }
  const defaultProviderId = configJson.defaults?.providerId;
  const preferred = candidates.find((item) => item.provider.providerId === defaultProviderId);
  const selected = preferred ?? (candidates.length === 1 ? candidates[0] : null);
  if (!selected) {
    return {
      error: `模型 ${requested} 在多个供应商中存在，请使用 providerId/modelId 指定`,
      code: "model_ambiguous",
    };
  }
  return {
    provider: selected.provider,
    model: selected.model,
    gatewayModelId: `${selected.provider.providerId}/${selected.model.modelId}`,
  };
}

export function buildClientModelConfig({ configJson, revision, source, gatewayBaseUrl }) {
  const baseUrl = `${String(gatewayBaseUrl).replace(/\/+$/u, "")}/gateway/v1`;
  return {
    schemaVersion: 1,
    revision,
    managed: true,
    source,
    defaults: { ...configJson.defaults },
    providers: (configJson.providers ?? []).map((provider) => ({
      providerId: provider.providerId,
      displayName: provider.displayName,
      kind: provider.kind,
      baseUrl,
      authMode: "gateway",
      ...(provider.queueOccupancy ? { queueOccupancy: { ...provider.queueOccupancy } } : {}),
      models: (provider.models ?? []).map((model) => ({
        modelId: model.modelId,
        displayName: model.displayName ?? model.modelId,
        apiType: model.apiType,
        contextWindow: model.contextWindow,
        capabilities: model.capabilities ?? [],
        properties: {
          contextWindow: model.contextWindow,
          inputFormat: model.inputFormat,
          outputFormat: { supportsText: true },
          supportsToolCall: model.supportsToolCall === true,
          supportsJsonSchemaOutput: model.supportsJsonSchemaOutput === true,
          supportsNativeWebSearch: model.supportsNativeWebSearch === true,
          supportsMidConversationSystem: model.supportsMidConversationSystem === true,
        },
        optionSpecs: {
          ...(model.maxOutputTokens ? { maxOutputTokens: { max: model.maxOutputTokens } } : {}),
          ...(model.reasoningLevels?.length
            ? { reasoningLevel: { values: [...model.reasoningLevels] } }
            : {}),
        },
      })),
      enabled: provider.enabled !== false,
      locked: true,
    })),
    features: configJson.features ?? {},
  };
}

export function computeEtag(value) {
  return `"${createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32)}"`;
}
