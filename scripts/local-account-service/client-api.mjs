/** Client API 增补：/api/v1/me、/client/config、/gateway/token、/usage/report。 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createLocalAccountToken, readLocalAccountToken } from "./tokens.mjs";
import { resolveDeploymentLinks } from "./deployment-links.mjs";
import { FEEDBACK_LINK_TOKEN_TTL_SECONDS, FEEDBACK_LINK_TOKEN_TYP } from "./feedback.mjs";
import { readBearer, readJsonBody, sendJson } from "./http-utils.mjs";
import { createOpaqueToken, hashToken } from "./ids.mjs";
import { buildClientModelConfig, computeEtag } from "./model-config-schema.mjs";
import { readClientDeviceInfo } from "./client-presence.mjs";
import { resolveClientUpdateConfig } from "./client-update-config.mjs";
import {
  normalizeQuotaPeriod,
  resolveEffectiveQuotaLimits,
  resolvePeriodWindow,
  resolveQuotaLimits,
  utcDateString,
} from "./quotas.mjs";

const GATEWAY_TOKEN_TTL_MS = 15 * 60 * 1000;
const USAGE_REPORT_MAX_EVENTS = 500;
const USAGE_REPORT_BODY_LIMIT = 1024 * 1024;

export const CLIENT_API_PATHS = new Set([
  "/api/v1/me",
  "/api/v1/me/quota",
  "/api/v1/me/feedback-submissions",
  "/api/v1/me/feedback-notifications",
  "/api/v1/me/feedback-notifications/read",
  "/api/v1/feedback/link-token",
  "/api/v1/client/config",
  "/api/v1/client/configs",
  "/api/v1/client/scenes",
  "/api/v1/gateway/token",
  "/api/v1/usage/report",
]);

/** 不依赖管理端数据的客户端接口；--no-admin 调试模式也必须可用。 */
export const PUBLIC_CLIENT_API_PATHS = new Set([
  "/api/v1/client/configs",
  "/api/v1/client/scenes",
  "/api/v1/feedback/link-token",
  "/api/v1/me/feedback-submissions",
  "/api/v1/me/feedback-notifications",
  "/api/v1/me/feedback-notifications/read",
]);

function sendClientError(response, status, message) {
  sendJson(response, status, { code: status, msg: message });
}

const FORCE_UPDATE_VERSION_PATTERN = /^\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/u;

/** 管理端/环境变量下发的强制更新下限；非法值忽略，避免误锁启动。 */
function resolveForceUpdateConfig(env) {
  const minimalVersion =
    typeof env.LOCAL_ACCOUNT_FORCE_UPDATE_MINIMAL_VERSION === "string"
      ? env.LOCAL_ACCOUNT_FORCE_UPDATE_MINIMAL_VERSION.trim()
      : "";
  return FORCE_UPDATE_VERSION_PATTERN.test(minimalVersion) ? { minimalVersion } : null;
}

function readHttpUrl(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return "";
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? text : "";
  } catch {
    return "";
  }
}

/** 自建控制面只声明自己确实提供的能力；未下发的键继续使用构建期默认值。 */
function resolveClientDeploymentCapabilities({ deploymentLinks, pluginMarketplace }) {
  return {
    pluginMarketplace: Boolean(pluginMarketplace?.directory),
    productDocs: Boolean(deploymentLinks.docsUrl),
    community: Boolean(deploymentLinks.communityUrl),
    loginLegalLinks: Boolean(deploymentLinks.termsUrl && deploymentLinks.privacyUrl),
  };
}

function isClientScene(value) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof value.namespace === "string" &&
    typeof value.scene === "string" &&
    value.options &&
    typeof value.options === "object" &&
    !Array.isArray(value.options)
  );
}

async function readClientScenes(env) {
  const configuredPath =
    typeof env.LOCAL_ACCOUNT_CLIENT_SCENES_FILE === "string"
      ? env.LOCAL_ACCOUNT_CLIENT_SCENES_FILE.trim()
      : "";
  if (!configuredPath) return [];
  try {
    const parsed = JSON.parse(await readFile(resolve(configuredPath), "utf8"));
    return Array.isArray(parsed) ? parsed.filter(isClientScene) : [];
  } catch (error) {
    console.warn("[local-account] client scenes unavailable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

function readAccountIdFromToken(payload) {
  const subject = typeof payload?.sub === "string" ? payload.sub : "";
  return subject.startsWith("local-") ? subject.slice("local-".length) : subject;
}

async function resolveClientAccount(request, context, options = {}) {
  const payload = readLocalAccountToken(readBearer(request), { now: context.now() });
  if (!payload) {
    return null;
  }
  const accountId = readAccountIdFromToken(payload);
  if (!accountId) {
    return null;
  }
  const account = await context.accountStore.getById(accountId);
  if (!account || account.disabled) {
    return null;
  }
  if (Number(payload.tv ?? 0) !== Number(account.tokenVersion ?? account.token_version ?? 0)) {
    return null;
  }
  const device = readClientDeviceInfo(request);
  if (device.deviceId && context.clientStore) {
    if (await context.clientStore.isDeviceBlocked(device.deviceId)) {
      return { blocked: true };
    }
    // 在线记录是观测数据：写入失败不能阻断鉴权后的业务请求（表由 ensureSchema 保证存在）。
    try {
      await context.clientStore.recordPresence({
        accountId: account.id,
        ...device,
        usageReported: options.usageReported === true,
      });
    } catch {
      // 忽略：下一轮客户端轮询会再次尝试记录。
    }
  }
  return { account, payload };
}

function sendClientAuthError(response, resolved) {
  if (resolved?.blocked) {
    sendClientError(response, 403, "device_blocked");
    return;
  }
  sendClientError(response, 401, "unauthorized");
}

/** 管理端配置读取失败时回退环境变量；公开配置接口不能因为数据库异常而整体失败。 */
async function readAdminOverride(context, method) {
  try {
    return (await context.adminService?.[method]?.()) ?? null;
  } catch {
    return null;
  }
}

async function resolveUserConfig(context, accountId) {
  const access = await context.adminStore.getAccountAccess(accountId);
  const effective = await context.modelConfigStore.resolveEffectiveConfig({
    accountId,
    roleIds: access.roles.map((role) => role.id),
    organizationIds: access.organizations.map((organization) => organization.id),
  });
  return { access, effective };
}

export async function handleClientApiRequest({ request, response, url, context }) {
  const method = request.method ?? "GET";

  if (url.pathname === "/api/v1/client/configs" && method === "GET") {
    // 公开链接配置：允许匿名读取，不写在线记录；管理端配置优先，环境变量兜底。
    const [overrides, clientUpdateOverrides] = await Promise.all([
      readAdminOverride(context, "getDeploymentLinks"),
      readAdminOverride(context, "getClientUpdateConfig"),
    ]);
    const deploymentLinks = resolveDeploymentLinks({
      origin: context.publicOrigin,
      env: context.env,
      overrides,
    });
    const forceUpdate = resolveForceUpdateConfig(context.env);
    const clientUpdate = resolveClientUpdateConfig({
      env: context.env,
      overrides: clientUpdateOverrides,
      platform: url.searchParams.get("platform") ?? "",
      origin: context.publicOrigin,
    });
    const builtinProviderConfigUrl = readHttpUrl(
      context.env.LOCAL_ACCOUNT_BUILTIN_PROVIDER_CONFIG_URL,
    );
    sendJson(response, 200, {
      code: 0,
      msg: "",
      data: {
        configs: {
          deploymentLinks,
          deploymentCapabilities: resolveClientDeploymentCapabilities({
            deploymentLinks,
            pluginMarketplace: context.pluginMarketplace,
          }),
          // 管理端链接修改后最多 60 秒生效；客户端服务会把下限钳到 60 秒。
          clientConfigRefreshIntervalSeconds: 60,
          ...(forceUpdate ? { forceUpdate } : {}),
          // 私有化构建关闭自动更新后，客户端据此提示手动下载安装包。
          ...(clientUpdate ? { clientUpdate } : {}),
          // 客户端内置 Provider 刷新读取该 URL；未配置时保持 bundled 基线，不发起远端刷新。
          ...(builtinProviderConfigUrl
            ? { builtin_provider_config_json: builtinProviderConfigUrl }
            : {}),
        },
      },
    });
    return true;
  }

  if (url.pathname === "/api/v1/client/scenes" && method === "GET") {
    sendJson(response, 200, { code: 0, msg: "", data: await readClientScenes(context.env) });
    return true;
  }

  if (url.pathname === "/api/v1/me" && method === "GET") {
    const resolved = await resolveClientAccount(request, context);
    if (!resolved || resolved.blocked) {
      sendClientAuthError(response, resolved);
      return true;
    }
    const { access, effective } = await resolveUserConfig(context, resolved.account.id);
    sendJson(response, 200, {
      code: 0,
      msg: "",
      data: {
        user: {
          id: resolved.account.id,
          user_id: resolved.account.userId,
          username: resolved.account.username,
          name: resolved.account.displayName,
          email: resolved.account.email,
        },
        roles: access.roles,
        permissions: access.permissions,
        organizations: access.organizations,
        model_config: effective
          ? {
              config_id: effective.config.id,
              name: effective.config.name,
              revision: effective.revision,
              assignment_id: effective.assignment.id,
              target_type: effective.assignment.targetType,
              target_id: effective.assignment.targetId,
            }
          : null,
        // 私有化部署的分享信息：部署地址与注册开关由服务端事实决定。
        deployment: {
          origin: context.apiOrigin,
          registration_enabled: context.allowRegistration !== false,
          registration_url: new URL("/register", context.apiOrigin).href,
        },
      },
    });
    return true;
  }

  if (url.pathname === "/api/v1/me/quota" && method === "GET") {
    const resolved = await resolveClientAccount(request, context);
    if (!resolved) {
      sendClientError(response, 401, "unauthorized");
      return true;
    }
    const { access } = await resolveUserConfig(context, resolved.account.id);
    const personal = await context.quotaStore.getQuota("account", resolved.account.id);
    const organizationId = access.primaryOrganizationId ?? null;
    const organization = organizationId
      ? await context.quotaStore.getQuota("organization", organizationId)
      : null;
    const effective = resolveEffectiveQuotaLimits({
      roleLimits: resolveQuotaLimits(access.roles),
      personal,
      organization,
    });
    const window = resolvePeriodWindow(effective.period);
    const [periodUsage, dailyTokens] = await Promise.all([
      context.usageStore.getPeriodUsage([resolved.account.id], window.from, window.to),
      context.usageStore.getDailyTotalTokens(resolved.account.id, utcDateString()),
    ]);
    const usage = {
      window,
      periodTokens: periodUsage.totalTokens,
      periodCredits: periodUsage.credits,
      dailyTokens,
    };
    const organizationName =
      access.organizations.find((item) => item.id === organizationId)?.name ?? null;
    sendJson(response, 200, {
      code: 0,
      msg: "",
      data: {
        effective: {
          rpm_limit: effective.rpmLimit,
          daily_token_limit: effective.dailyTokenLimit,
          period: effective.period,
          period_token_limit: effective.periodTokenLimit,
          credit_limit: effective.creditLimit,
        },
        personal: personal
          ? {
              rpm_limit: personal.rpmLimit,
              daily_token_limit: personal.dailyTokenLimit,
              // 客户端额度协议要求 limits 带 period；个人周期跟随主组织，缺省按月。
              period: normalizeQuotaPeriod(personal.period),
              period_token_limit: personal.periodTokenLimit,
              credit_limit: personal.creditLimit,
            }
          : null,
        organization:
          organization && organizationId
            ? {
                id: organizationId,
                name: organizationName,
                rpm_limit: organization.rpmLimit,
                daily_token_limit: organization.dailyTokenLimit,
                period: organization.period,
                period_token_limit: organization.periodTokenLimit,
                credit_limit: organization.creditLimit,
              }
            : null,
        usage: {
          window: usage.window,
          period_tokens: usage.periodTokens,
          period_credits: usage.periodCredits,
          daily_tokens: usage.dailyTokens,
        },
      },
    });
    return true;
  }

  // 客户端打开自建反馈页前换取短时效 token；反馈页提交时用它关联登录账号。
  if (url.pathname === "/api/v1/feedback/link-token" && method === "POST") {
    const resolved = await resolveClientAccount(request, context);
    if (!resolved || resolved.blocked) {
      sendClientAuthError(response, resolved);
      return true;
    }
    const token = createLocalAccountToken({
      userId: resolved.account.id,
      name: resolved.account.displayName,
      email: resolved.account.email ?? "",
      typ: FEEDBACK_LINK_TOKEN_TYP,
      ttlSeconds: FEEDBACK_LINK_TOKEN_TTL_SECONDS,
      now: context.now(),
    });
    sendJson(response, 200, {
      code: 0,
      msg: "",
      data: { token, expires_in: FEEDBACK_LINK_TOKEN_TTL_SECONDS },
    });
    return true;
  }

  // 我的反馈：只返回通过 link token 关联到当前账号的提交；匿名反馈不可见。
  if (url.pathname === "/api/v1/me/feedback-submissions" && method === "GET") {
    const resolved = await resolveClientAccount(request, context);
    if (!resolved || resolved.blocked) {
      sendClientAuthError(response, resolved);
      return true;
    }
    if (!context.feedbackStore) {
      sendClientError(response, 503, "feedback store unavailable");
      return true;
    }
    const submissions = await context.feedbackStore.listAccountSubmissions(resolved.account.id, 50);
    sendJson(response, 200, {
      code: 0,
      msg: "",
      data: {
        items: submissions.map((item) => ({
          id: item.id,
          kind: item.kind,
          title: item.title,
          status: item.status,
          created_at: item.createdAt,
          updated_at: item.updatedAt,
          unread: item.unread === true,
        })),
      },
    });
    return true;
  }

  // 反馈状态变更通知：只返回当前账号未读事件，客户端展示后调用 read 标记已读。
  if (url.pathname === "/api/v1/me/feedback-notifications" && method === "GET") {
    const resolved = await resolveClientAccount(request, context);
    if (!resolved || resolved.blocked) {
      sendClientAuthError(response, resolved);
      return true;
    }
    if (!context.feedbackStore) {
      sendClientError(response, 503, "feedback store unavailable");
      return true;
    }
    const events = await context.feedbackStore.listUnreadStatusEvents(resolved.account.id, 20);
    sendJson(response, 200, {
      code: 0,
      msg: "",
      data: {
        items: events.map((item) => ({
          id: item.id,
          submission_id: item.submissionId,
          status: item.status,
          title: item.title,
          created_at: item.createdAt,
        })),
      },
    });
    return true;
  }

  if (url.pathname === "/api/v1/me/feedback-notifications/read" && method === "POST") {
    const resolved = await resolveClientAccount(request, context);
    if (!resolved || resolved.blocked) {
      sendClientAuthError(response, resolved);
      return true;
    }
    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      sendClientError(response, 400, "invalid payload");
      return true;
    }
    const updated = context.feedbackStore
      ? await context.feedbackStore.markStatusEventsRead(resolved.account.id, body?.ids)
      : 0;
    sendJson(response, 200, { code: 0, msg: "", data: { updated } });
    return true;
  }

  if (url.pathname === "/api/v1/client/config" && method === "GET") {
    const resolved = await resolveClientAccount(request, context);
    if (!resolved || resolved.blocked) {
      sendClientAuthError(response, resolved);
      return true;
    }
    const { effective } = await resolveUserConfig(context, resolved.account.id);
    const config = effective
      ? buildClientModelConfig({
          configJson: effective.configJson,
          revision: effective.revision,
          source: {
            type: "admin",
            configId: effective.config.id,
            configName: effective.config.name,
            assignmentId: effective.assignment.id,
            targetType: effective.assignment.targetType,
            targetId: effective.assignment.targetId,
          },
          gatewayBaseUrl: context.apiOrigin,
        })
      : {
          schemaVersion: 1,
          revision: 0,
          managed: false,
          source: null,
          defaults: null,
          providers: [],
          features: {},
        };
    const etag = computeEtag(config);
    if ((request.headers["if-none-match"] ?? "").trim() === etag) {
      response.writeHead(304, { etag, "cache-control": "no-store" });
      response.end();
      return true;
    }
    sendJson(response, 200, { code: 0, msg: "", data: { config, etag } }, { etag });
    return true;
  }

  if (url.pathname === "/api/v1/gateway/token" && method === "POST") {
    const resolved = await resolveClientAccount(request, context);
    if (!resolved || resolved.blocked) {
      sendClientAuthError(response, resolved);
      return true;
    }
    const token = createOpaqueToken("zgw_");
    const record = await context.adminStore.createGatewayToken({
      accountId: resolved.account.id,
      tokenHash: hashToken(token),
      ttlMs: GATEWAY_TOKEN_TTL_MS,
    });
    sendJson(response, 200, {
      code: 0,
      msg: "",
      data: {
        token,
        token_type: "Bearer",
        expires_at: record.expiresAt,
        base_url: `${context.apiOrigin}/gateway/v1`,
      },
    });
    return true;
  }

  if (url.pathname === "/api/v1/usage/report" && method === "POST") {
    const resolved = await resolveClientAccount(request, context, { usageReported: true });
    if (!resolved || resolved.blocked) {
      sendClientAuthError(response, resolved);
      return true;
    }
    let body;
    try {
      body = await readJsonBody(request, { maxBytes: USAGE_REPORT_BODY_LIMIT });
    } catch {
      sendClientError(response, 400, "请求体不合法");
      return true;
    }
    const events = Array.isArray(body.events) ? body.events : null;
    if (!events || events.length === 0 || events.length > USAGE_REPORT_MAX_EVENTS) {
      sendClientError(response, 400, `events 必须是 1-${USAGE_REPORT_MAX_EVENTS} 条`);
      return true;
    }
    const normalized = [];
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index];
      if (
        !event ||
        typeof event !== "object" ||
        typeof event.idempotencyKey !== "string" ||
        !event.idempotencyKey.trim() ||
        typeof event.providerId !== "string" ||
        !event.providerId.trim() ||
        typeof event.modelId !== "string" ||
        !event.modelId.trim()
      ) {
        sendClientError(response, 400, `events[${index}] 字段不完整`);
        return true;
      }
      normalized.push({
        ...event,
        accountId: resolved.account.id,
        source: "client",
        idempotencyKey: event.idempotencyKey.trim(),
      });
    }
    const result = await context.usageStore.recordUsageEvents(normalized);
    sendJson(response, 200, {
      code: 0,
      msg: "",
      data: {
        batch_id: body.batchId ?? null,
        accepted: result.accepted,
        duplicates: result.duplicates,
      },
    });
    return true;
  }

  return false;
}
