import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  parseCookies,
} from "../local-account-service/admin-auth.mjs";
import { hasPermission } from "../local-account-service/admin-store.mjs";
import {
  buildClientModelConfig,
  computeEtag,
  resolveGatewayModel,
  validateModelConfig,
} from "../local-account-service/model-config-schema.mjs";
import {
  estimateInputTokens,
  estimateTokensFromText,
  extractUsageFromJson,
  parseSsePayload,
} from "../local-account-service/gateway-usage.mjs";
import {
  createAnthropicStreamTranslation,
  translateAnthropicMessageToOpenAi,
  translateAnthropicStreamEvent,
  translateOpenAiChatToAnthropic,
} from "../local-account-service/anthropic-adapter.mjs";
import {
  buildDailyUsageSeries,
  formatChange,
  miniStats,
} from "../local-account-service/admin-ui/components.mjs";
import { createRpmLimiter, resolveQuotaLimits } from "../local-account-service/quotas.mjs";
import {
  formatDateInTimeZone,
  resolveAdminTimeZone,
  shiftDate,
} from "../local-account-service/admin-time.mjs";
import { createPostgresUsageStore } from "../local-account-service/usage-store.mjs";

test("miniStats() 渲染一组 .ms 统计块并支持 tone", () => {
  const html = miniStats([
    { iconName: "users", value: "12", label: "账号总数" },
    { iconName: "lock", tone: "bad", value: "2", label: "已禁用" },
  ]);
  assert.match(html, /class="mini-stats"/u);
  assert.match(html, /class="ms bad"/u);
  assert.match(html, /class="ms-ico"/u);
  assert.match(html, /class="ms-v"/u);
  assert.match(html, /class="ms-k"/u);
  assert.match(html, /账号总数/u);
  // 普通 block 不带 tone 类，两类 .ms 合计正好 2 个
  assert.equal([...html.matchAll(/class="ms(?: [a-z]+)?"/gu)].length, 2);
});

test("miniStats() 转义来自查询结果的数值与标签", () => {
  const html = miniStats([
    { iconName: "users", value: "<script>alert(1)</script>", label: "<b>标签</b>" },
  ]);
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<b>"));
  assert.match(html, /&lt;script&gt;/u);
});

test("miniStats() 忽略未知 tone，避免 class 注入", () => {
  const html = miniStats([{ iconName: "users", value: "1", label: "A", tone: 'bad" onclick="x' }]);
  assert.ok(!html.includes("onclick"));
  assert.match(html, /class="ms"/u);
});
import {
  computeUsageCredits,
  resolveEffectiveQuotaLimits,
  resolvePeriodWindow,
  validateOrganizationQuota,
  validatePersonalQuota,
} from "../local-account-service/quotas.mjs";
import { createSecretCipher, formatSecretHint } from "../local-account-service/secrets.mjs";
import { normalizePresenceWindows } from "../local-account-service/client-store.mjs";
import {
  normalizeClientIp,
  readClientDeviceInfo,
} from "../local-account-service/client-presence.mjs";
import { formatClientOs } from "../local-account-service/admin-pages-clients.mjs";

const BASE_CONFIG = {
  schemaVersion: 1,
  defaults: { providerId: "corp", modelId: "m1" },
  providers: [
    {
      providerId: "corp",
      displayName: "Corp",
      kind: "openai-compatible",
      upstreamBaseUrl: "https://api.example.com/v1/",
      upstreamSecretRef: "secret-corp",
      models: [
        { modelId: "m1", displayName: "M1", contextWindow: 128000 },
        { modelId: "m2", displayName: "M2" },
      ],
      enabled: true,
      locked: true,
    },
  ],
};

test("model config validation normalizes providers and defaults", () => {
  const normalized = validateModelConfig(BASE_CONFIG);
  assert.equal(normalized.schemaVersion, 1);
  assert.equal(normalized.providers[0].upstreamBaseUrl, "https://api.example.com/v1");
  assert.equal(normalized.providers[0].locked, true);
  assert.deepEqual(normalized.defaults, { providerId: "corp", modelId: "m1" });

  assert.throws(() => validateModelConfig({ ...BASE_CONFIG, schemaVersion: 2 }), /schemaVersion/u);
  assert.throws(
    () =>
      validateModelConfig({
        ...BASE_CONFIG,
        providers: [{ ...BASE_CONFIG.providers[0], kind: "anthropic" }],
      }),
    /openai-compatible/u,
  );
  assert.throws(
    () =>
      validateModelConfig({
        ...BASE_CONFIG,
        providers: [{ ...BASE_CONFIG.providers[0], upstreamBaseUrl: "file:///tmp/x" }],
      }),
    /http\/https/u,
  );
  assert.throws(
    () =>
      validateModelConfig({ ...BASE_CONFIG, defaults: { providerId: "corp", modelId: "nope" } }),
    /modelId/u,
  );
});

test("model config normalizes protocol, modalities, output limit and reasoning", () => {
  const normalized = validateModelConfig({
    ...BASE_CONFIG,
    providers: [
      {
        ...BASE_CONFIG.providers[0],
        models: [
          {
            modelId: "m1",
            displayName: "M1",
            apiType: "openai-responses",
            contextWindow: 200000,
            maxOutputTokens: 16384,
            inputFormat: {
              supportsText: true,
              supportsImage: true,
              supportsVideo: true,
              supportsAudio: false,
              supportsPdf: true,
            },
            reasoningLevels: ["disabled", "high"],
            supportsToolCall: true,
          },
        ],
      },
    ],
  });
  const model = normalized.providers[0].models[0];
  assert.equal(model.apiType, "openai-responses");
  assert.equal(model.maxOutputTokens, 16384);
  assert.equal(model.inputFormat.supportsImage, true);
  assert.equal(model.inputFormat.supportsVideo, true);
  assert.deepEqual(model.reasoningLevels, ["disabled", "high"]);
  assert.deepEqual(model.capabilities, ["text", "image", "video", "pdf", "tools", "reasoning"]);

  const client = buildClientModelConfig({
    configJson: normalized,
    revision: 1,
    source: { type: "admin", configId: "cfg-1", assignmentId: "asg-1" },
    gatewayBaseUrl: "http://127.0.0.1:4780",
  });
  const clientModel = client.providers[0].models[0];
  assert.equal(clientModel.apiType, "openai-responses");
  assert.equal(clientModel.properties.inputFormat.supportsVideo, true);
  assert.equal(clientModel.optionSpecs.maxOutputTokens.max, 16384);
  assert.deepEqual(clientModel.optionSpecs.reasoningLevel.values, ["disabled", "high"]);

  const anthropic = validateModelConfig({
    ...BASE_CONFIG,
    providers: [
      {
        ...BASE_CONFIG.providers[0],
        models: [{ modelId: "m1", apiType: "anthropic-messages" }],
      },
    ],
  });
  assert.equal(anthropic.providers[0].models[0].apiType, "anthropic-messages");
  assert.throws(
    () =>
      validateModelConfig({
        ...BASE_CONFIG,
        providers: [
          {
            ...BASE_CONFIG.providers[0],
            models: [{ modelId: "m1", apiType: "invalid-api" }],
          },
        ],
      }),
    /apiType/u,
  );
  assert.throws(
    () =>
      validateModelConfig({
        ...BASE_CONFIG,
        providers: [
          {
            ...BASE_CONFIG.providers[0],
            models: [{ modelId: "m1", reasoningLevels: ["extreme"] }],
          },
        ],
      }),
    /reasoningLevels/u,
  );
});

test("client projection never exposes upstream URL or secret reference", () => {
  const normalized = validateModelConfig(BASE_CONFIG);
  const client = buildClientModelConfig({
    configJson: normalized,
    revision: 3,
    source: { type: "admin", configId: "cfg-1", assignmentId: "asg-1" },
    gatewayBaseUrl: "http://127.0.0.1:4780",
  });
  assert.equal(client.revision, 3);
  assert.equal(client.managed, true);
  assert.equal(client.providers[0].baseUrl, "http://127.0.0.1:4780/gateway/v1");
  assert.equal(client.providers[0].authMode, "gateway");
  assert.equal(client.providers[0].locked, true);
  assert.equal("upstreamBaseUrl" in client.providers[0], false);
  assert.equal("upstreamSecretRef" in client.providers[0], false);
  assert.equal(JSON.stringify(client).includes("api.example.com"), false);
});

test("gateway model resolution supports qualified and unambiguous plain ids", () => {
  const normalized = validateModelConfig(BASE_CONFIG);
  const qualified = resolveGatewayModel(normalized, "corp/m2");
  assert.equal(qualified.model.modelId, "m2");
  assert.equal(qualified.gatewayModelId, "corp/m2");

  const plain = resolveGatewayModel(normalized, "m1");
  assert.equal(plain.provider.providerId, "corp");
  assert.equal(plain.model.modelId, "m1");

  const missing = resolveGatewayModel(normalized, "nope");
  assert.ok(missing.error);

  const duplicate = validateModelConfig({
    ...BASE_CONFIG,
    defaults: { providerId: "corp", modelId: "m1" },
    providers: [
      BASE_CONFIG.providers[0],
      {
        ...BASE_CONFIG.providers[0],
        providerId: "other",
        upstreamBaseUrl: "https://other.example.com/v1",
      },
    ],
  });
  assert.equal(resolveGatewayModel(duplicate, "m2").provider.providerId, "corp");

  const ambiguous = validateModelConfig({
    schemaVersion: 1,
    defaults: { providerId: "third", modelId: "m3" },
    providers: [
      BASE_CONFIG.providers[0],
      {
        ...BASE_CONFIG.providers[0],
        providerId: "other",
        upstreamBaseUrl: "https://other.example.com/v1",
      },
      {
        providerId: "third",
        upstreamBaseUrl: "https://third.example.com/v1",
        models: [{ modelId: "m3" }],
      },
    ],
  });
  assert.equal(resolveGatewayModel(ambiguous, "m2").code, "model_ambiguous");
});

test("SSE and JSON usage extraction covers chat and responses", () => {
  assert.deepEqual(parseSsePayload("chat", { choices: [{ delta: { content: "abc" } }] }), {
    outputText: "abc",
    toolCalls: 0,
  });
  assert.deepEqual(
    parseSsePayload("chat", {
      choices: [],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    }),
    { inputTokens: 11, outputTokens: 7, totalTokens: 18 },
  );
  assert.deepEqual(
    parseSsePayload("chat", { choices: [{ delta: { tool_calls: [{ id: "1" }] } }] }),
    { outputText: "", toolCalls: 1 },
  );
  assert.deepEqual(
    parseSsePayload("responses", {
      type: "response.completed",
      response: { usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 } },
    }),
    { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
  );
  assert.deepEqual(
    parseSsePayload("responses", { type: "response.output_text.delta", delta: "hi" }),
    {
      outputText: "hi",
    },
  );
  assert.deepEqual(
    extractUsageFromJson("chat", {
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    }),
    { inputTokens: 2, outputTokens: 1, totalTokens: 3 },
  );
  // 缓存命中 token 是输入子集，需单独上报供积分计价扣除。
  assert.deepEqual(
    parseSsePayload("chat", {
      choices: [],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 2,
        total_tokens: 12,
        prompt_tokens_details: { cached_tokens: 6 },
      },
    }),
    { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: 6 },
  );
  assert.deepEqual(
    parseSsePayload("responses", {
      type: "response.completed",
      response: {
        usage: {
          input_tokens: 10,
          output_tokens: 2,
          total_tokens: 12,
          input_tokens_details: { cached_tokens: 4 },
        },
      },
    }),
    { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: 4 },
  );
  assert.deepEqual(
    extractUsageFromJson("chat", {
      usage: {
        prompt_tokens: 10,
        completion_tokens: 2,
        total_tokens: 12,
        prompt_cache_hit_tokens: 7,
      },
    }),
    { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: 7 },
  );
  assert.deepEqual(extractUsageFromJson("responses", { usage: { input_tokens: 4 } }), {
    inputTokens: 4,
    outputTokens: null,
    totalTokens: null,
  });
  assert.equal(extractUsageFromJson("chat", {}), null);
});

test("Anthropic adapter translates requests, responses and streams", () => {
  const request = translateOpenAiChatToAnthropic(
    {
      model: "corp/claude",
      max_tokens: 100,
      stream: true,
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: [{ type: "text", text: "hi" }] },
        {
          role: "assistant",
          content: "ok",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"NY"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "sunny" },
      ],
      tools: [
        {
          type: "function",
          function: { name: "get_weather", description: "weather", parameters: { type: "object" } },
        },
      ],
      tool_choice: "auto",
    },
    { modelId: "claude-3-7-sonnet", maxOutputTokens: 4096 },
  );
  assert.equal(request.model, "claude-3-7-sonnet");
  assert.equal(request.system, "sys");
  assert.equal(request.max_tokens, 100);
  assert.equal(request.stream, true);
  assert.equal(request.messages[1].content[1].type, "tool_use");
  assert.equal(request.messages[2].content[0].type, "tool_result");
  assert.equal(request.tools[0].name, "get_weather");
  assert.deepEqual(request.tool_choice, { type: "auto" });

  const translated = translateAnthropicMessageToOpenAi(
    {
      id: "msg_1",
      content: [
        { type: "text", text: "hello" },
        { type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "NY" } },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 6 },
    },
    "corp/claude",
  );
  assert.equal(translated.choices[0].message.content, "hello");
  assert.equal(translated.choices[0].finish_reason, "tool_calls");
  assert.equal(translated.choices[0].message.tool_calls[0].function.arguments, '{"city":"NY"}');
  // Anthropic 的 input_tokens 不含缓存读取；总量需补上缓存 token。
  assert.equal(translated.usage.total_tokens, 21);
  assert.equal(translated.usage.prompt_tokens_details.cached_tokens, 6);

  const state = createAnthropicStreamTranslation("corp/claude", true);
  const events = [
    ...translateAnthropicStreamEvent(
      {
        type: "message_start",
        message: { id: "msg_1", usage: { input_tokens: 10, cache_read_input_tokens: 6 } },
      },
      state,
    ),
    ...translateAnthropicStreamEvent(
      {
        type: "content_block_start",
        content_block: { type: "tool_use", id: "toolu_1", name: "get_weather" },
      },
      state,
    ),
    ...translateAnthropicStreamEvent(
      {
        type: "content_block_delta",
        delta: { type: "input_json_delta", partial_json: '{"city":"NY"}' },
      },
      state,
    ),
    ...translateAnthropicStreamEvent(
      { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } },
      state,
    ),
    ...translateAnthropicStreamEvent(
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
      state,
    ),
    ...translateAnthropicStreamEvent({ type: "message_stop" }, state),
  ];
  assert.equal(state.done, true);
  assert.equal(state.inputTokens, 16);
  assert.equal(state.cachedInputTokens, 6);
  assert.equal(state.outputTokens, 5);
  assert.equal(state.toolCalls, 1);
  assert.equal(state.outputChars, 2);
  assert.ok(events.some((event) => event.choices?.[0]?.delta?.tool_calls));
  assert.equal(events.find((event) => event.usage)?.usage.total_tokens, 21);
  assert.equal(events.find((event) => event.usage)?.usage.prompt_tokens_details.cached_tokens, 6);
});

test("token estimation is deterministic", () => {
  assert.equal(estimateTokensFromText(""), 0);
  assert.equal(estimateTokensFromText("abcd"), 1);
  assert.equal(estimateTokensFromText("abcde"), 2);
  assert.equal(
    estimateInputTokens({
      messages: [{ role: "user", content: "hello world" }],
      input: "extra",
      instructions: "sys",
    }),
    5,
  );
});

test("quota resolution takes the most permissive role and RPM window expires", () => {
  assert.deepEqual(resolveQuotaLimits([]), { rpmLimit: null, dailyTokenLimit: null });
  assert.deepEqual(
    resolveQuotaLimits([
      { rpmLimit: 10, dailyTokenLimit: 100 },
      { rpmLimit: 20, dailyTokenLimit: 50 },
    ]),
    { rpmLimit: 20, dailyTokenLimit: 100 },
  );
  assert.deepEqual(
    resolveQuotaLimits([{ rpmLimit: 10, dailyTokenLimit: 100 }, { rpmLimit: null }]),
    { rpmLimit: null, dailyTokenLimit: null },
  );

  let now = 1_700_000_000_000;
  const limiter = createRpmLimiter({ now: () => now });
  assert.equal(limiter.count("a"), 0);
  limiter.record("a");
  limiter.record("a");
  assert.equal(limiter.count("a"), 2);
  now += 60_001;
  assert.equal(limiter.count("a"), 0);
});

test("quota period windows and effective limits", () => {
  const now = new Date("2026-11-28T10:00:00Z"); // 周六
  assert.deepEqual(resolvePeriodWindow("day", now), {
    period: "day",
    from: "2026-11-28",
    to: "2026-11-28",
  });
  assert.deepEqual(resolvePeriodWindow("week", now), {
    period: "week",
    from: "2026-11-23",
    to: "2026-11-29",
  });
  assert.deepEqual(resolvePeriodWindow("month", now), {
    period: "month",
    from: "2026-11-01",
    to: "2026-11-30",
  });
  assert.deepEqual(resolvePeriodWindow("unknown", now), {
    period: "month",
    from: "2026-11-01",
    to: "2026-11-30",
  });

  const effective = resolveEffectiveQuotaLimits({
    roleLimits: { rpmLimit: 100, dailyTokenLimit: 2000 },
    personal: { rpmLimit: 50, dailyTokenLimit: null, periodTokenLimit: 800, creditLimit: 5 },
    organization: {
      rpmLimit: 60,
      dailyTokenLimit: 1500,
      period: "week",
      periodTokenLimit: 1000,
      creditLimit: 10,
    },
  });
  assert.equal(effective.rpmLimit, 50);
  assert.equal(effective.dailyTokenLimit, 1500);
  assert.equal(effective.period, "week");
  assert.equal(effective.periodTokenLimit, 800);
  assert.equal(effective.creditLimit, 5);

  const fallback = resolveEffectiveQuotaLimits({
    roleLimits: { rpmLimit: 20, dailyTokenLimit: 300 },
    personal: null,
    organization: null,
  });
  assert.equal(fallback.rpmLimit, 20);
  assert.equal(fallback.dailyTokenLimit, 300);
  assert.equal(fallback.period, "month");
});

test("credits use per-million token pricing", () => {
  assert.equal(
    computeUsageCredits(
      { inputTokens: 1_000_000, outputTokens: 500_000 },
      { inputPerMillionCredits: 2, outputPerMillionCredits: 4 },
    ),
    4,
  );
  assert.equal(computeUsageCredits({ inputTokens: 100, outputTokens: 100 }, undefined), 0);
  assert.equal(
    computeUsageCredits({ inputTokens: 100, outputTokens: 100 }, { inputPerMillionCredits: 0 }),
    0,
  );
  // 缓存命中的输入 token 不计积分。
  assert.equal(
    computeUsageCredits(
      { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 1_000_000 },
      { inputPerMillionCredits: 2 },
    ),
    0,
  );
  assert.equal(
    computeUsageCredits(
      { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 400_000 },
      { inputPerMillionCredits: 2 },
    ),
    1.2,
  );
});

test("personal quota cannot exceed organization pool", () => {
  const organization = {
    rpmLimit: 10,
    dailyTokenLimit: 1000,
    periodTokenLimit: 5000,
    creditLimit: 100,
  };
  assert.match(validatePersonalQuota({ personal: { rpmLimit: 11 }, organization }), /每分钟/u);
  assert.match(
    validatePersonalQuota({ personal: { dailyTokenLimit: 1001 }, organization }),
    /每日/u,
  );
  assert.equal(
    validatePersonalQuota({
      personal: { rpmLimit: 10, periodTokenLimit: 5000, creditLimit: 100 },
      organization,
      assigned: [],
    }),
    null,
  );
  assert.match(
    validatePersonalQuota({
      personal: { periodTokenLimit: 3000 },
      organization,
      assigned: [{ periodTokenLimit: 3000 }],
    }),
    /分配之和/u,
  );
  assert.match(
    validateOrganizationQuota({
      organization: { periodTokenLimit: 100 },
      memberQuotas: [
        { name: "a", periodTokenLimit: 60 },
        { name: "b", periodTokenLimit: 60 },
      ],
    }),
    /分配之和/u,
  );
});

test("model pricing is validated and preserved", () => {
  const normalized = validateModelConfig({
    ...BASE_CONFIG,
    providers: [
      {
        ...BASE_CONFIG.providers[0],
        models: [
          {
            modelId: "m1",
            pricing: { inputPerMillionCredits: 2, outputPerMillionCredits: 4.5 },
          },
        ],
      },
    ],
  });
  assert.deepEqual(normalized.providers[0].models[0].pricing, {
    inputPerMillionCredits: 2,
    outputPerMillionCredits: 4.5,
  });
  assert.throws(
    () =>
      validateModelConfig({
        ...BASE_CONFIG,
        providers: [
          {
            ...BASE_CONFIG.providers[0],
            models: [{ modelId: "m1", pricing: { inputPerMillionCredits: -1 } }],
          },
        ],
      }),
    /非负/u,
  );
});

test("provider secrets are encrypted and only hinted", () => {
  const dir = mkdtempSync(join(tmpdir(), "zcode-admin-secret-"));
  try {
    const cipher = createSecretCipher({ keyDir: dir, env: {} });
    const encrypted = cipher.encrypt("sk-1234567890abcd");
    assert.notEqual(encrypted, "sk-1234567890abcd");
    assert.equal(encrypted.includes("sk-1234567890abcd"), false);
    assert.equal(cipher.decrypt(encrypted), "sk-1234567890abcd");
    assert.equal(formatSecretHint("sk-1234567890abcd"), "sk-...abcd");
    assert.equal(formatSecretHint("short"), "****");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("permission checks honor admin bypass and explicit permission lists", () => {
  assert.equal(hasPermission(null, "user.read"), false);
  assert.equal(hasPermission({ isAdmin: false, permissions: ["user.read"] }, "user.read"), true);
  assert.equal(hasPermission({ isAdmin: false, permissions: ["user.read"] }, "user.create"), false);
  assert.equal(hasPermission({ isAdmin: true, permissions: [] }, "model_secret.write"), true);
});

test("admin cookies are HttpOnly and secure when requested", () => {
  const cookie = buildSessionCookie("token-1", { secure: true, maxAgeSeconds: 3600 });
  assert.match(cookie, /HttpOnly/u);
  assert.match(cookie, /SameSite=Lax/u);
  assert.match(cookie, /Secure/u);
  assert.match(cookie, /Max-Age=3600/u);
  assert.match(buildClearSessionCookie({ secure: false }), /Max-Age=0/u);
  assert.deepEqual(parseCookies("a=1; zcode_admin_session=abc%3D"), {
    a: "1",
    zcode_admin_session: "abc=",
  });
});

test("etag changes with config revision and source", () => {
  const normalized = validateModelConfig(BASE_CONFIG);
  const first = buildClientModelConfig({
    configJson: normalized,
    revision: 1,
    source: { configId: "a" },
    gatewayBaseUrl: "http://127.0.0.1:4780",
  });
  const same = buildClientModelConfig({
    configJson: normalized,
    revision: 1,
    source: { configId: "a" },
    gatewayBaseUrl: "http://127.0.0.1:4780",
  });
  const next = buildClientModelConfig({
    configJson: normalized,
    revision: 2,
    source: { configId: "a" },
    gatewayBaseUrl: "http://127.0.0.1:4780",
  });
  assert.equal(computeEtag(first), computeEtag(same));
  assert.notEqual(computeEtag(first), computeEtag(next));
});

test("client presence windows clamp and keep idle above active", () => {
  assert.deepEqual(normalizePresenceWindows({}), { activeMinutes: 5, idleMinutes: 30 });
  assert.deepEqual(normalizePresenceWindows({ activeMinutes: 0, idleMinutes: "abc" }), {
    activeMinutes: 5,
    idleMinutes: 30,
  });
  // 空闲窗口小于活跃窗口时抬升到活跃窗口，避免状态区间倒挂。
  assert.deepEqual(normalizePresenceWindows({ activeMinutes: 60, idleMinutes: 10 }), {
    activeMinutes: 60,
    idleMinutes: 60,
  });
  assert.deepEqual(normalizePresenceWindows({ activeMinutes: 9999, idleMinutes: 99999 }), {
    activeMinutes: 1440,
    idleMinutes: 10_080,
  });
});

test("client presence reads device headers and normalizes loopback IPs", () => {
  const request = {
    headers: {
      "x-device-mid": "device-1",
      "x-platform": "darwin-arm64",
      "x-zcode-app-version": "4.0.0",
      "x-os-version": "24.0.0",
      "x-client-language": "zh-CN",
      "x-client-timezone": "Asia/Shanghai",
    },
    socket: { remoteAddress: "::ffff:192.168.1.8" },
  };
  assert.deepEqual(readClientDeviceInfo(request), {
    deviceId: "device-1",
    platform: "darwin-arm64",
    appVersion: "4.0.0",
    osVersion: "24.0.0",
    clientLanguage: "zh-CN",
    clientTimezone: "Asia/Shanghai",
    ip: "192.168.1.8",
  });
  assert.equal(normalizeClientIp({ socket: { remoteAddress: "::1" } }), "127.0.0.1");
  assert.equal(readClientDeviceInfo({ headers: {}, socket: {} }).deviceId, "");
});

test("client OS label is derived from platform and os version headers", () => {
  assert.deepEqual(
    formatClientOs(
      "darwin-arm64",
      "Darwin Kernel Version 27.0.0: Tue Aug 11 21:05:48 PDT 2026; root:xnu-1/RELEASE_ARM64",
    ),
    { label: "macOS (Darwin 27.0.0)", arch: "arm64" },
  );
  assert.deepEqual(formatClientOs("win32-x64", "10.0.22631"), {
    label: "Windows 10.0.22631",
    arch: "x64",
  });
  assert.deepEqual(formatClientOs("linux-x64", "6.8.0-45-generic"), {
    label: "Linux 6.8.0-45-generic",
    arch: "x64",
  });
  assert.deepEqual(formatClientOs("", ""), { label: "未知系统", arch: "" });
});

test("admin usage dates use the configured time zone", () => {
  assert.equal(
    resolveAdminTimeZone({ LOCAL_ACCOUNT_TIME_ZONE: "Asia/Shanghai", TZ: "UTC" }),
    "Asia/Shanghai",
  );
  assert.equal(resolveAdminTimeZone({ LOCAL_ACCOUNT_TIME_ZONE: "Not/AZone", TZ: "UTC" }), "UTC");
  assert.equal(
    formatDateInTimeZone(new Date("2026-11-28T18:29:39.000Z"), "Asia/Shanghai"),
    "2026-11-29",
  );
  assert.equal(formatDateInTimeZone(new Date("2026-11-28T18:29:39.000Z"), "UTC"), "2026-11-28");
  assert.equal(shiftDate("2026-11-29", -1), "2026-11-28");
  assert.equal(shiftDate("2026-03-01", -1), "2026-02-28");
});

test("usage store applies the configured time zone to date filters", async () => {
  const queries = [];
  const pool = {
    async query(sql, values) {
      queries.push({ sql, values });
      return { rows: [] };
    },
  };
  const store = createPostgresUsageStore({ pool });
  await store.summary({ from: "2026-11-29", to: "2026-11-29", timeZone: "Asia/Shanghai" });
  await store.daily({ from: "2026-11-23", to: "2026-11-29", timeZone: "Asia/Shanghai" });
  await store.summary({ from: "2026-11-29", to: "2026-11-29", timeZone: "Not/AZone" });

  assert.deepEqual(queries[0].values, ["Asia/Shanghai", "2026-11-29", "2026-11-29"]);
  assert.match(queries[0].sql, /AT TIME ZONE \$1::text/u);
  assert.deepEqual(queries[1].values, ["Asia/Shanghai", "2026-11-23", "2026-11-29"]);
  assert.match(queries[1].sql, /GROUP BY \(reported_at AT TIME ZONE \$1::text\)::date/u);
  assert.equal(queries[2].values[0], "UTC");
});

test("dashboard daily series fills missing UTC days", () => {
  const series = buildDailyUsageSeries(
    [
      {
        date: "2026-11-28",
        inputTokens: 24_900,
        outputTokens: 83,
        totalTokens: 24_983,
        requests: 2,
      },
    ],
    "2026-11-22",
    "2026-11-28",
  );
  assert.equal(series.length, 7);
  assert.equal(series[0].date, "2026-11-22");
  assert.equal(series[0].totalTokens, 0);
  assert.equal(series[6].date, "2026-11-28");
  assert.equal(series[6].totalTokens, 24_983);

  // 非法范围时保留原始聚合结果，交给页面空状态兜底。
  assert.equal(buildDailyUsageSeries([{ date: "2026-11-28" }], "", "").length, 1);

  assert.deepEqual(formatChange(120, 100), { text: "+20%", direction: "up" });
  assert.deepEqual(formatChange(80, 100), { text: "-20%", direction: "down" });
  assert.deepEqual(formatChange(5, 0), { text: "新增", direction: "up" });
  assert.equal(formatChange(0, 0), null);
});
