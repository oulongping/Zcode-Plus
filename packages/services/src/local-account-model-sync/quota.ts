/**
 * 本地账号额度快照拉取。
 *
 * 只读取 `GET /api/v1/me/quota`，不做本地缓存持久化；结果仅供设置页只读展示。
 * 网关仍按账号/组织额度独立校验，客户端展示不参与鉴权。
 */
import {
  localAccountQuotaResponseSchema,
  type ApiClient,
  type LocalAccountQuotaLimits,
  type LocalAccountQuotaSnapshot,
  type ZCodeJwtTokenResolver,
} from "@zcode/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { isPrivateEndpoint } from "./sync.js";

const log = createServiceLogger("local-account-quota");
const DEFAULT_CACHE_TTL_MS = 30_000;

export interface LocalAccountQuotaProvider {
  getSnapshot(): Promise<LocalAccountQuotaSnapshot>;
}

export interface LocalAccountQuotaProviderOptions {
  readonly apiClient: ApiClient;
  readonly resolveEndpointOrigin: () => string | Promise<string>;
  readonly loadZcodeJwtToken: ZCodeJwtTokenResolver;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

type QuotaLimitsApi = {
  rpm_limit: number | null;
  daily_token_limit: number | null;
  period: LocalAccountQuotaLimits["period"];
  period_token_limit: number | null;
  credit_limit: number | null;
};

function toLimits(api: QuotaLimitsApi): LocalAccountQuotaLimits {
  return {
    rpmLimit: api.rpm_limit,
    dailyTokenLimit: api.daily_token_limit,
    period: api.period,
    periodTokenLimit: api.period_token_limit,
    creditLimit: api.credit_limit,
  };
}

function unavailable(
  now: number,
  reason: NonNullable<LocalAccountQuotaSnapshot["reason"]>,
): LocalAccountQuotaSnapshot {
  return {
    available: false,
    generatedAt: now,
    reason,
    effective: null,
    personal: null,
    organization: null,
    usage: null,
  };
}

export function createLocalAccountQuotaProvider(
  options: LocalAccountQuotaProviderOptions,
): LocalAccountQuotaProvider {
  const now = options.now ?? Date.now;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  let cached: { snapshot: LocalAccountQuotaSnapshot; expiresAt: number } | null = null;
  let inFlight: Promise<LocalAccountQuotaSnapshot> | null = null;

  async function load(): Promise<LocalAccountQuotaSnapshot> {
    const token = (await options.loadZcodeJwtToken())?.trim();
    if (!token) {
      return unavailable(now(), "unauthenticated");
    }
    const origin = (await options.resolveEndpointOrigin()).trim();
    if (!origin || !isPrivateEndpoint(origin)) {
      // 本地账号服务只部署在私有网络；不对生产 Z.ai/BigModel 发额度查询。
      return unavailable(now(), "not-local-account");
    }
    let response: Response;
    try {
      response = await options.apiClient.request(new URL("/api/v1/me/quota", origin).href, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      });
    } catch (error) {
      log.warn(undefined, "读取本地账号额度失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      return unavailable(now(), "unavailable");
    }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      // 404 表示服务端版本尚未提供额度接口；按非本地账号能力安全跳过。
      log.debug(undefined, "本地账号额度接口不可用", { status: response.status });
      return unavailable(now(), "not-local-account");
    }
    if (!response.ok) {
      log.warn(undefined, "读取本地账号额度失败", { status: response.status });
      return unavailable(now(), "unavailable");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return unavailable(now(), "invalid-payload");
    }
    const parsed = localAccountQuotaResponseSchema.safeParse(body);
    if (!parsed.success || parsed.data.code !== 0) {
      return unavailable(now(), "invalid-payload");
    }
    const data = parsed.data.data;
    return {
      available: true,
      generatedAt: now(),
      effective: toLimits(data.effective),
      personal: data.personal ? toLimits(data.personal) : null,
      organization: data.organization
        ? {
            id: data.organization.id,
            name: data.organization.name,
            ...toLimits(data.organization),
          }
        : null,
      usage: {
        window: data.usage.window,
        periodTokens: data.usage.period_tokens,
        periodCredits: data.usage.period_credits,
        dailyTokens: data.usage.daily_tokens,
      },
    };
  }

  return {
    getSnapshot(): Promise<LocalAccountQuotaSnapshot> {
      if (cached && cached.expiresAt > now()) {
        return Promise.resolve(cached.snapshot);
      }
      if (inFlight) {
        return inFlight;
      }
      const promise = load()
        .catch(() => unavailable(now(), "unavailable"))
        .then((snapshot) => {
          // 只缓存成功快照；未登录/不可用不长期缓存，便于登录或部署变化后自动恢复。
          if (snapshot.available) {
            cached = { snapshot, expiresAt: now() + cacheTtlMs };
          }
          return snapshot;
        })
        .finally(() => {
          if (inFlight === promise) {
            inFlight = null;
          }
        });
      inFlight = promise;
      return promise;
    },
  };
}
