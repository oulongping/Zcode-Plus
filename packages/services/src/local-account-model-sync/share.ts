/**
 * 本地账号分享信息读取。
 *
 * 只读 `GET /api/v1/me` 的 deployment 字段；不持久化，不写服务端状态。
 */
import {
  localAccountShareResponseSchema,
  type ApiClient,
  type LocalAccountShareInfo,
  type ZCodeJwtTokenResolver,
} from "@zcode/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { isPrivateEndpoint } from "./sync.js";

const log = createServiceLogger("local-account-share");
const DEFAULT_CACHE_TTL_MS = 60_000;

export interface LocalAccountShareProvider {
  getInfo(): Promise<LocalAccountShareInfo>;
}

export interface LocalAccountShareProviderOptions {
  readonly apiClient: ApiClient;
  readonly resolveEndpointOrigin: () => string | Promise<string>;
  readonly loadZcodeJwtToken: ZCodeJwtTokenResolver;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

function unavailable(
  now: number,
  reason: NonNullable<LocalAccountShareInfo["reason"]>,
): LocalAccountShareInfo {
  return {
    available: false,
    generatedAt: now,
    reason,
    origin: null,
    registrationEnabled: false,
    registrationUrl: null,
  };
}

export function createLocalAccountShareProvider(
  options: LocalAccountShareProviderOptions,
): LocalAccountShareProvider {
  const now = options.now ?? Date.now;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  let cached: { info: LocalAccountShareInfo; expiresAt: number } | null = null;
  let inFlight: Promise<LocalAccountShareInfo> | null = null;

  async function load(): Promise<LocalAccountShareInfo> {
    const token = (await options.loadZcodeJwtToken())?.trim();
    if (!token) {
      return unavailable(now(), "unauthenticated");
    }
    const origin = (await options.resolveEndpointOrigin()).trim();
    if (!origin || !isPrivateEndpoint(origin)) {
      return unavailable(now(), "not-local-account");
    }
    let response: Response;
    try {
      response = await options.apiClient.request(new URL("/api/v1/me", origin).href, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      });
    } catch (error) {
      log.warn(undefined, "读取本地账号分享信息失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      return unavailable(now(), "unavailable");
    }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      log.debug(undefined, "本地账号分享接口不可用", { status: response.status });
      return unavailable(now(), "not-local-account");
    }
    if (!response.ok) {
      log.warn(undefined, "读取本地账号分享信息失败", { status: response.status });
      return unavailable(now(), "unavailable");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return unavailable(now(), "invalid-payload");
    }
    const parsed = localAccountShareResponseSchema.safeParse(body);
    if (!parsed.success || parsed.data.code !== 0) {
      return unavailable(now(), "invalid-payload");
    }
    const deployment = parsed.data.data.deployment;
    if (!deployment) {
      // 旧版服务端没有 deployment 字段：按非本地账号能力安全跳过。
      return unavailable(now(), "not-local-account");
    }
    return {
      available: true,
      generatedAt: now(),
      origin: deployment.origin,
      registrationEnabled: deployment.registration_enabled,
      registrationUrl: deployment.registration_url,
    };
  }

  return {
    getInfo(): Promise<LocalAccountShareInfo> {
      if (cached && cached.expiresAt > now()) {
        return Promise.resolve(cached.info);
      }
      if (inFlight) {
        return inFlight;
      }
      const promise = load()
        .catch(() => unavailable(now(), "unavailable"))
        .then((info) => {
          if (info.available) {
            cached = { info, expiresAt: now() + cacheTtlMs };
          }
          return info;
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
