/**
 * 内置 OpenAI 兼容网关：/gateway/v1/chat/completions、/gateway/v1/responses、/gateway/v1/models。
 * 只转发请求并记录计数；不记录 prompt、回复、文件或工具参数。
 */
import { readBearer, readJsonBody, sendJson } from "./http-utils.mjs";
import {
  anthropicMessagesUrl,
  createAnthropicStreamTranslation,
  isAnthropicUpstream,
  readAnthropicUsageTokens,
  translateAnthropicErrorText,
  translateAnthropicMessageToOpenAi,
  translateAnthropicStreamEvent,
  translateOpenAiChatToAnthropic,
} from "./anthropic-adapter.mjs";
import { createRequestId, hashToken } from "./ids.mjs";
import { listGatewayModels, resolveGatewayModel } from "./model-config-schema.mjs";
import {
  computeUsageCredits,
  resolveEffectiveQuotaLimits,
  resolvePeriodWindow,
  resolveQuotaLimits,
  utcDateString,
} from "./quotas.mjs";
import { isBlockedClientDevice } from "./client-presence.mjs";
import {
  estimateInputTokens,
  extractUsageFromJson,
  normalizeUsage,
  parseSsePayload,
} from "./gateway-usage.mjs";

const GATEWAY_BODY_LIMIT = 8 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 10 * 60 * 1000;
// 客户端探针 2s 超时；网关提前返回，避免管理端代理把客户端拖到超时之后。
const OCCUPANCY_UPSTREAM_TIMEOUT_MS = 1_500;
const DEVICE_BLOCKED_ERROR = { type: "permission_error", code: "device_blocked" };

function sendOpenAiError(
  response,
  status,
  message,
  { code = null, type = "invalid_request_error", headers = {} } = {},
) {
  sendJson(response, status, { error: { message, type, code, param: null } }, headers);
}

function joinUpstreamUrl(baseUrl, endpoint) {
  return `${String(baseUrl).replace(/\/+$/u, "")}/${endpoint}`;
}

async function recordUsage(context, event) {
  try {
    await context.usageStore.recordUsageEvents([event]);
  } catch (error) {
    console.error(
      "[local-account] gateway usage record failed",
      error instanceof Error ? error.message : String(error),
    );
  }
}

function buildUsageEvent({
  gatewayToken,
  requestId,
  providerId,
  modelId,
  usage,
  pricing,
  statusCode,
  latencyMs,
  startedAt,
  toolCalls,
}) {
  return {
    accountId: gatewayToken.accountId,
    sessionId: gatewayToken.id,
    requestId,
    source: "gateway",
    providerId,
    modelId,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    toolCalls,
    credits: computeUsageCredits(usage, pricing),
    estimated: usage.estimated,
    statusCode,
    latencyMs,
    startedAt: new Date(startedAt).toISOString(),
    endedAt: new Date().toISOString(),
    idempotencyKey: `gw-${requestId}`,
  };
}

async function authenticateGateway(context, request) {
  const token = readBearer(request);
  if (!token) {
    return { error: "缺少 Bearer gateway token" };
  }
  const gatewayToken = await context.adminStore.findGatewayToken(hashToken(token), context.now());
  if (!gatewayToken) {
    return { error: "gateway token 无效、过期或已撤销" };
  }
  return { gatewayToken };
}

async function resolveGatewayContext(context, gatewayToken) {
  const access = await context.adminStore.getAccountAccess(gatewayToken.accountId);
  const effective = await context.modelConfigStore.resolveEffectiveConfig({
    accountId: gatewayToken.accountId,
    roleIds: access.roles.map((role) => role.id),
    organizationIds: access.organizations.map((organization) => organization.id),
  });
  if (!effective) {
    return { error: "当前用户没有可用的模型配置", code: "no_model_config" };
  }
  return { access, effective };
}

async function resolveQuotaContext(context, access, gatewayToken) {
  const accountId = gatewayToken.accountId;
  const organizationId = access.primaryOrganizationId ?? null;
  const [personal, organization, organizationAccountIds] = await Promise.all([
    context.quotaStore.getQuota("account", accountId),
    organizationId ? context.quotaStore.getQuota("organization", organizationId) : null,
    organizationId ? context.quotaStore.listOrganizationMemberAccountIds(organizationId) : [],
  ]);
  const limits = resolveEffectiveQuotaLimits({
    roleLimits: resolveQuotaLimits(access.roles),
    personal,
    organization,
  });
  return {
    accountId,
    organizationId,
    organizationAccountIds,
    personal,
    organization,
    limits,
    window: resolvePeriodWindow(limits.period),
  };
}

async function checkQuotas(context, quotaContext) {
  const { accountId, organizationId, organizationAccountIds, organization, limits, window } =
    quotaContext;
  if (
    limits.rpmLimit != null &&
    context.rpmLimiter.count(`account:${accountId}`) >= limits.rpmLimit
  ) {
    return { error: `超过每分钟请求限额（${limits.rpmLimit} RPM）` };
  }
  if (
    organization?.rpmLimit != null &&
    context.rpmLimiter.count(`org:${organizationId}`) >= organization.rpmLimit
  ) {
    return { error: `超过组织每分钟请求限额（${organization.rpmLimit} RPM）` };
  }
  const today = utcDateString();
  if (limits.dailyTokenLimit != null) {
    const used = await context.usageStore.getDailyTotalTokens(accountId, today);
    if (used >= limits.dailyTokenLimit) {
      return { error: `超过每日 token 限额（${limits.dailyTokenLimit}）` };
    }
  }
  if (organization?.dailyTokenLimit != null) {
    const used = await context.usageStore.getDailyTotalTokensForAccounts(
      organizationAccountIds,
      today,
    );
    if (used >= organization.dailyTokenLimit) {
      return { error: `超过组织每日 token 限额（${organization.dailyTokenLimit}）` };
    }
  }
  if (limits.periodTokenLimit != null || limits.creditLimit != null) {
    const usage = await context.usageStore.getPeriodUsage([accountId], window.from, window.to);
    if (limits.periodTokenLimit != null && usage.totalTokens >= limits.periodTokenLimit) {
      return { error: `超过周期 token 配额（${limits.periodTokenLimit}）` };
    }
    if (limits.creditLimit != null && usage.credits >= limits.creditLimit) {
      return { error: `超过周期积分配额（${limits.creditLimit}）` };
    }
  }
  if (organization?.periodTokenLimit != null || organization?.creditLimit != null) {
    const usage = await context.usageStore.getPeriodUsage(
      organizationAccountIds,
      window.from,
      window.to,
    );
    if (
      organization.periodTokenLimit != null &&
      usage.totalTokens >= organization.periodTokenLimit
    ) {
      return { error: `超过组织周期 token 配额（${organization.periodTokenLimit}）` };
    }
    if (organization.creditLimit != null && usage.credits >= organization.creditLimit) {
      return { error: `超过组织周期积分配额（${organization.creditLimit}）` };
    }
  }
  return { limits };
}

function readSseLines(buffer, onLine) {
  let start = 0;
  let index = buffer.indexOf("\n");
  while (index >= 0) {
    onLine(buffer.slice(start, index));
    start = index + 1;
    index = buffer.indexOf("\n", start);
  }
  return buffer.slice(start);
}

function forwardStreamUsage(line, kind, state) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) {
    return;
  }
  const data = trimmed.slice(5).trim();
  if (!data || data === "[DONE]") {
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(data);
  } catch {
    return;
  }
  const result = parseSsePayload(kind, parsed);
  if (!result) {
    return;
  }
  if (result.inputTokens != null) {
    state.inputTokens = result.inputTokens;
  }
  if (result.outputTokens != null) {
    state.outputTokens = result.outputTokens;
  }
  if (result.totalTokens != null) {
    state.totalTokens = result.totalTokens;
  }
  if (result.cachedInputTokens != null) {
    state.cachedInputTokens = result.cachedInputTokens;
  }
  if (typeof result.outputText === "string") {
    state.collectedChars += result.outputText.length;
  }
  if (result.toolCalls) {
    state.toolCalls += result.toolCalls;
  }
}

export function createGatewayHandler(context) {
  if (
    !context.adminStore ||
    !context.modelConfigStore ||
    !context.usageStore ||
    !context.quotaStore ||
    !context.secretCipher
  ) {
    throw new Error(
      "createGatewayHandler 需要 adminStore、modelConfigStore、usageStore、quotaStore 和 secretCipher",
    );
  }

  return async function handleGatewayRequest({ request, response, url }) {
    if (url.pathname === "/gateway/v1/models" && request.method === "GET") {
      const auth = await authenticateGateway(context, request);
      if (auth.error) {
        sendOpenAiError(response, 401, auth.error, {
          type: "authentication_error",
          code: "invalid_api_key",
          headers: { "www-authenticate": "Bearer" },
        });
        return;
      }
      if (await isBlockedClientDevice(context.clientStore, request)) {
        sendOpenAiError(response, 403, "当前设备已被管理员禁用", DEVICE_BLOCKED_ERROR);
        return;
      }
      const resolved = await resolveGatewayContext(context, auth.gatewayToken);
      if (resolved.error) {
        sendOpenAiError(response, 403, resolved.error, {
          type: "permission_error",
          code: resolved.code,
        });
        return;
      }
      const models = listGatewayModels(resolved.effective.configJson);
      sendJson(response, 200, {
        object: "list",
        data: models.map((model) => ({
          id: model.id,
          object: "model",
          created: 0,
          owned_by: model.providerId,
          provider: model.providerId,
          model: model.modelId,
          display_name: model.displayName,
          api_type: model.apiType,
          context_window: model.contextWindow ?? null,
          capabilities: model.capabilities,
          input_format: model.inputFormat ?? null,
          max_output_tokens: model.maxOutputTokens ?? null,
          reasoning_levels: model.reasoningLevels ?? [],
        })),
      });
      return;
    }

    const occupancyMatch = /^\/gateway\/v1\/models\/([^/]+)\/occupancy$/u.exec(url.pathname);
    if (occupancyMatch && request.method === "GET") {
      let requestedModel;
      try {
        requestedModel = decodeURIComponent(occupancyMatch[1]);
      } catch {
        sendOpenAiError(response, 400, "模型 ID 不合法", { code: "invalid_model" });
        return;
      }
      const auth = await authenticateGateway(context, request);
      if (auth.error) {
        sendOpenAiError(response, 401, auth.error, {
          type: "authentication_error",
          code: "invalid_api_key",
          headers: { "www-authenticate": "Bearer" },
        });
        return;
      }
      if (await isBlockedClientDevice(context.clientStore, request)) {
        sendOpenAiError(response, 403, "当前设备已被管理员禁用", DEVICE_BLOCKED_ERROR);
        return;
      }
      const resolved = await resolveGatewayContext(context, auth.gatewayToken);
      if (resolved.error) {
        sendOpenAiError(response, 403, resolved.error, {
          type: "permission_error",
          code: resolved.code,
        });
        return;
      }
      const selection = resolveGatewayModel(resolved.effective.configJson, requestedModel);
      if (selection.error) {
        sendOpenAiError(response, 404, "接口不存在", { code: "not_found" });
        return;
      }
      // 只有管理端显式开启的内置模型才暴露繁忙度；自定义 Provider 不在下发配置中。
      if (selection.provider.queueOccupancy?.enabled !== true) {
        sendOpenAiError(response, 404, "接口不存在", { code: "not_found" });
        return;
      }
      const secretRecord = await context.modelConfigStore.getProviderSecret(
        selection.provider.providerId,
      );
      let upstreamKey = "";
      try {
        upstreamKey = secretRecord ? context.secretCipher.decrypt(secretRecord.ciphertext) : "";
      } catch {
        upstreamKey = "";
      }
      if (!upstreamKey) {
        sendOpenAiError(response, 502, `供应商 ${selection.provider.providerId} 未配置上游 Key`, {
          type: "upstream_error",
          code: "provider_secret_missing",
        });
        return;
      }

      const upstreamUrl = joinUpstreamUrl(
        selection.provider.upstreamBaseUrl,
        `models/${encodeURIComponent(selection.model.modelId)}/occupancy`,
      );
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), OCCUPANCY_UPSTREAM_TIMEOUT_MS);
      let upstreamResponse;
      try {
        upstreamResponse = await fetch(upstreamUrl, {
          method: "GET",
          headers: {
            authorization: `Bearer ${upstreamKey}`,
            accept: "application/json",
            "user-agent": "zcode-local-account-gateway",
          },
          signal: controller.signal,
        });
      } catch (error) {
        clearTimeout(timeout);
        const aborted = error?.name === "AbortError";
        sendOpenAiError(
          response,
          aborted ? 504 : 502,
          aborted ? "上游繁忙度请求超时" : "无法连接上游繁忙度服务",
          {
            type: "upstream_error",
            code: aborted ? "upstream_timeout" : "upstream_unreachable",
          },
        );
        return;
      }
      clearTimeout(timeout);
      const text = await upstreamResponse.text().catch(() => "");
      response.writeHead(upstreamResponse.status, {
        "content-type": upstreamResponse.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      });
      response.end(text);
      return;
    }

    if (
      !["/gateway/v1/chat/completions", "/gateway/v1/responses"].includes(url.pathname) ||
      request.method !== "POST"
    ) {
      sendOpenAiError(response, 404, "接口不存在", { code: "not_found" });
      return;
    }

    const kind = url.pathname.endsWith("/responses") ? "responses" : "chat";
    const startedAt = Date.now();
    const requestId = createRequestId();
    const auth = await authenticateGateway(context, request);
    if (auth.error) {
      sendOpenAiError(response, 401, auth.error, {
        type: "authentication_error",
        code: "invalid_api_key",
        headers: { "www-authenticate": "Bearer" },
      });
      return;
    }
    if (await isBlockedClientDevice(context.clientStore, request)) {
      sendOpenAiError(response, 403, "当前设备已被管理员禁用", DEVICE_BLOCKED_ERROR);
      return;
    }
    const resolved = await resolveGatewayContext(context, auth.gatewayToken);
    if (resolved.error) {
      sendOpenAiError(response, 403, resolved.error, {
        type: "permission_error",
        code: resolved.code,
      });
      return;
    }
    const quotaContext = await resolveQuotaContext(context, resolved.access, auth.gatewayToken);
    const quota = await checkQuotas(context, quotaContext);
    if (quota.error) {
      sendOpenAiError(response, 429, quota.error, {
        type: "rate_limit_error",
        code: "rate_limit_exceeded",
      });
      return;
    }

    let body;
    try {
      body = await readJsonBody(request, { maxBytes: GATEWAY_BODY_LIMIT });
    } catch (error) {
      sendOpenAiError(
        response,
        400,
        error instanceof Error && error.message.includes("too large")
          ? "请求体过大"
          : "请求体不是合法 JSON",
        { code: "invalid_request_body" },
      );
      return;
    }

    const selection = resolveGatewayModel(resolved.effective.configJson, body.model);
    if (selection.error) {
      const missing = typeof body.model !== "string" || !body.model.trim();
      sendOpenAiError(response, missing ? 400 : 403, selection.error, {
        type: missing ? "invalid_request_error" : "permission_error",
        code: selection.code ?? "model_not_allowed",
      });
      return;
    }
    const provider = selection.provider;
    const model = selection.model;
    const anthropicUpstream = isAnthropicUpstream(model);
    if (anthropicUpstream && kind === "responses") {
      sendOpenAiError(response, 400, "Anthropic 模型请使用 /chat/completions 入口", {
        code: "unsupported_endpoint",
      });
      return;
    }
    const secretRecord = await context.modelConfigStore.getProviderSecret(provider.providerId);
    let upstreamKey;
    try {
      upstreamKey = secretRecord ? context.secretCipher.decrypt(secretRecord.ciphertext) : "";
    } catch {
      upstreamKey = "";
    }
    if (!upstreamKey) {
      sendOpenAiError(response, 502, `供应商 ${provider.providerId} 未配置上游 Key`, {
        type: "upstream_error",
        code: "provider_secret_missing",
      });
      return;
    }

    context.rpmLimiter.record(`account:${auth.gatewayToken.accountId}`);
    if (quotaContext.organizationId) {
      context.rpmLimiter.record(`org:${quotaContext.organizationId}`);
    }
    const streaming = body.stream === true;
    const upstreamBody = anthropicUpstream
      ? translateOpenAiChatToAnthropic(body, model)
      : { ...body, model: model.modelId };
    if (!anthropicUpstream && streaming && kind === "chat") {
      upstreamBody.stream_options = {
        ...(body.stream_options && typeof body.stream_options === "object"
          ? body.stream_options
          : {}),
        include_usage: true,
      };
    }
    const endpoint = kind === "responses" ? "responses" : "chat/completions";
    const upstreamUrl = anthropicUpstream
      ? anthropicMessagesUrl(provider.upstreamBaseUrl)
      : joinUpstreamUrl(provider.upstreamBaseUrl, endpoint);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    let clientClosed = false;
    response.on("close", () => {
      if (!response.writableEnded) {
        clientClosed = true;
        controller.abort();
      }
    });

    let upstreamResponse;
    try {
      upstreamResponse = await fetch(upstreamUrl, {
        method: "POST",
        headers: anthropicUpstream
          ? {
              "x-api-key": upstreamKey,
              "anthropic-version": "2023-06-01",
              "content-type": "application/json",
              accept: streaming ? "text/event-stream" : "application/json",
              "user-agent": "zcode-local-account-gateway",
            }
          : {
              authorization: `Bearer ${upstreamKey}`,
              "content-type": "application/json",
              accept: streaming ? "text/event-stream" : "application/json",
              "user-agent": "zcode-local-account-gateway",
            },
        body: JSON.stringify(upstreamBody),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timeout);
      if (clientClosed) {
        return;
      }
      const aborted = error?.name === "AbortError";
      sendOpenAiError(
        response,
        aborted ? 504 : 502,
        aborted ? "上游请求超时" : "无法连接上游模型服务",
        { type: "upstream_error", code: aborted ? "upstream_timeout" : "upstream_unreachable" },
      );
      await recordUsage(
        context,
        buildUsageEvent({
          gatewayToken: auth.gatewayToken,
          requestId,
          providerId: provider.providerId,
          modelId: model.modelId,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimated: true },
          pricing: model.pricing,
          statusCode: aborted ? 504 : 502,
          latencyMs: Date.now() - startedAt,
          startedAt,
          toolCalls: 0,
        }),
      );
      return;
    }

    const responseRequestId = upstreamResponse.headers.get("x-request-id") ?? requestId;
    if (!upstreamResponse.ok) {
      const rawText = await upstreamResponse.text().catch(() => "");
      const text = anthropicUpstream
        ? translateAnthropicErrorText(rawText, upstreamResponse.status)
        : rawText;
      clearTimeout(timeout);
      if (!response.headersSent) {
        response.writeHead(upstreamResponse.status, {
          "content-type": anthropicUpstream
            ? "application/json"
            : (upstreamResponse.headers.get("content-type") ?? "application/json"),
          "cache-control": "no-store",
          "x-request-id": responseRequestId,
        });
        response.end(text);
      }
      await recordUsage(
        context,
        buildUsageEvent({
          gatewayToken: auth.gatewayToken,
          requestId,
          providerId: provider.providerId,
          modelId: model.modelId,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimated: true },
          pricing: model.pricing,
          statusCode: upstreamResponse.status,
          latencyMs: Date.now() - startedAt,
          startedAt,
          toolCalls: 0,
        }),
      );
      return;
    }

    if (!streaming) {
      const text = await upstreamResponse.text().catch(() => "");
      clearTimeout(timeout);
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      const responseModel =
        typeof body.model === "string" && body.model.trim() ? body.model.trim() : model.modelId;
      const translated =
        anthropicUpstream && parsed
          ? translateAnthropicMessageToOpenAi(parsed, responseModel)
          : parsed;
      const outgoingText = anthropicUpstream && translated ? JSON.stringify(translated) : text;
      const anthropicUsage = anthropicUpstream ? readAnthropicUsageTokens(parsed?.usage) : null;
      const observed = anthropicUpstream
        ? {
            inputTokens: anthropicUsage?.inputTokens ?? null,
            outputTokens: numberOrNull(parsed?.usage?.output_tokens),
            totalTokens: null,
            ...(anthropicUsage?.cachedInputTokens
              ? { cachedInputTokens: anthropicUsage.cachedInputTokens }
              : {}),
          }
        : (extractUsageFromJson(kind, parsed) ?? {});
      const usage = normalizeUsage({
        observed,
        estimatedInput: estimateInputTokens(body),
        collectedChars:
          kind === "chat"
            ? collectContentText(translated?.choices?.[0]?.message?.content).length
            : collectContentText(translated?.output_text ?? "").length,
        kind,
      });
      if (!response.headersSent) {
        response.writeHead(upstreamResponse.status, {
          "content-type": anthropicUpstream
            ? "application/json"
            : (upstreamResponse.headers.get("content-type") ?? "application/json"),
          "cache-control": "no-store",
          "x-request-id": responseRequestId,
        });
        response.end(outgoingText);
      }
      await recordUsage(
        context,
        buildUsageEvent({
          gatewayToken: auth.gatewayToken,
          requestId,
          providerId: provider.providerId,
          modelId: model.modelId,
          usage,
          pricing: model.pricing,
          statusCode: upstreamResponse.status,
          latencyMs: Date.now() - startedAt,
          startedAt,
          toolCalls: translated?.choices?.[0]?.message?.tool_calls?.length ?? 0,
        }),
      );
      return;
    }

    const responseModel =
      typeof body.model === "string" && body.model.trim() ? body.model.trim() : model.modelId;
    const anthropicStream = anthropicUpstream
      ? createAnthropicStreamTranslation(responseModel, body.stream_options?.include_usage === true)
      : null;
    response.writeHead(200, {
      "content-type": anthropicUpstream
        ? "text/event-stream; charset=utf-8"
        : (upstreamResponse.headers.get("content-type") ?? "text/event-stream; charset=utf-8"),
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-request-id": responseRequestId,
    });
    response.flushHeaders?.();
    const state = {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      cachedInputTokens: null,
      collectedChars: 0,
      toolCalls: 0,
    };
    const decoder = new TextDecoder();
    let lineBuffer = "";
    const writeAnthropicEvents = (events) => {
      for (const event of events) {
        if (event.done) continue;
        response.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };
    const finishAnthropicStream = () => {
      if (anthropicStream?.done && !anthropicStream.sentDone) {
        anthropicStream.sentDone = true;
        response.write("data: [DONE]\n\n");
      }
    };
    const handleAnthropicLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") return;
      let parsed;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      writeAnthropicEvents(translateAnthropicStreamEvent(parsed, anthropicStream));
      finishAnthropicStream();
    };
    try {
      for await (const chunk of upstreamResponse.body) {
        if (clientClosed) {
          break;
        }
        if (response.destroyed) {
          clientClosed = true;
          break;
        }
        if (anthropicStream) {
          lineBuffer += decoder.decode(chunk, { stream: true });
          lineBuffer = readSseLines(lineBuffer, handleAnthropicLine);
        } else {
          response.write(chunk);
          lineBuffer += decoder.decode(chunk, { stream: true });
          lineBuffer = readSseLines(lineBuffer, (line) => forwardStreamUsage(line, kind, state));
        }
      }
      lineBuffer += decoder.decode();
      if (anthropicStream) {
        readSseLines(`${lineBuffer}\n`, handleAnthropicLine);
        if (!anthropicStream.done) {
          writeAnthropicEvents(
            translateAnthropicStreamEvent({ type: "message_stop" }, anthropicStream),
          );
        }
        finishAnthropicStream();
        state.inputTokens = anthropicStream.inputTokens;
        state.cachedInputTokens = anthropicStream.cachedInputTokens;
        state.outputTokens = anthropicStream.outputTokens;
        state.toolCalls = anthropicStream.toolCalls;
        state.collectedChars = anthropicStream.outputChars;
      } else {
        readSseLines(`${lineBuffer}\n`, (line) => forwardStreamUsage(line, kind, state));
      }
    } catch (error) {
      if (!clientClosed && !response.destroyed && error?.name !== "AbortError") {
        try {
          response.write(
            `data: ${JSON.stringify({ error: { message: "上游流式响应中断", type: "upstream_error" } })}\n\n`,
          );
        } catch {
          clientClosed = true;
        }
      }
    } finally {
      clearTimeout(timeout);
      if (!response.writableEnded && !response.destroyed) {
        response.end();
      }
    }
    const estimated = estimateInputTokens(body);
    const estimatedOutput = estimateTokensFromChars(state.collectedChars);
    const usage = {
      inputTokens: state.inputTokens ?? estimated,
      outputTokens: state.outputTokens ?? estimatedOutput,
      totalTokens:
        state.totalTokens ??
        (state.inputTokens ?? estimated) + (state.outputTokens ?? estimatedOutput),
      estimated: state.inputTokens == null || state.outputTokens == null,
    };
    await recordUsage(
      context,
      buildUsageEvent({
        gatewayToken: auth.gatewayToken,
        requestId,
        providerId: provider.providerId,
        modelId: model.modelId,
        usage,
        pricing: model.pricing,
        statusCode: clientClosed ? 499 : 200,
        latencyMs: Date.now() - startedAt,
        startedAt,
        toolCalls: state.toolCalls,
      }),
    );
  };
}
