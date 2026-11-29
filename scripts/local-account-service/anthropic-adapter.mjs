/** Anthropic Messages 适配：把 OpenAI Chat Completions 请求/响应/SSE 双向翻译。 */

function collectContentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && typeof part.text === "string") return part.text;
      return "";
    })
    .join("");
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function isAnthropicUpstream(model) {
  return model?.apiType === "anthropic-messages";
}

/** Anthropic Base URL 通常配置到 /v1；兼容只填域名的情况。 */
export function anthropicMessagesUrl(baseUrl) {
  const base = String(baseUrl).replace(/\/+$/u, "");
  return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
}

function mapAnthropicStopReason(stopReason, toolCallCount) {
  if (toolCallCount > 0 || stopReason === "tool_use") return "tool_calls";
  if (stopReason === "max_tokens") return "length";
  if (stopReason === "stop_sequence" || stopReason === "end_turn") return "stop";
  return "stop";
}

function mapOpenAiToolChoice(toolChoice) {
  if (!toolChoice) return undefined;
  if (toolChoice === "auto") return { type: "auto" };
  if (toolChoice === "none") return { type: "none" };
  if (toolChoice === "required") return { type: "any" };
  if (toolChoice?.type === "function" && toolChoice.function?.name) {
    return { type: "tool", name: toolChoice.function.name };
  }
  return undefined;
}

function parseToolArguments(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** 把客户端发来的 OpenAI Chat Completions 请求翻译成 Anthropic Messages 请求。 */
export function translateOpenAiChatToAnthropic(body, model) {
  const systemParts = [];
  const messages = [];
  const append = (role, blocks) => {
    if (blocks.length === 0) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) {
      last.content.push(...blocks);
      return;
    }
    messages.push({ role, content: blocks });
  };
  for (const message of Array.isArray(body?.messages) ? body.messages : []) {
    const role = message?.role;
    if (role === "system" || role === "developer") {
      const text = collectContentText(message.content);
      if (text) systemParts.push(text);
      continue;
    }
    if (role === "tool") {
      append("user", [
        {
          type: "tool_result",
          tool_use_id: String(message.tool_call_id ?? ""),
          content: collectContentText(message.content),
        },
      ]);
      continue;
    }
    if (role === "assistant") {
      const blocks = [];
      const text = collectContentText(message.content);
      if (text) blocks.push({ type: "text", text });
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        if (!call?.function?.name) continue;
        blocks.push({
          type: "tool_use",
          id: String(call.id || `toolu_${blocks.length}`),
          name: String(call.function.name),
          input: parseToolArguments(call.function.arguments),
        });
      }
      append("assistant", blocks);
      continue;
    }
    const blocks = [];
    if (typeof message?.content === "string") {
      blocks.push({ type: "text", text: message.content });
    } else if (Array.isArray(message?.content)) {
      for (const part of message.content) {
        if (typeof part === "string") {
          blocks.push({ type: "text", text: part });
        } else if (part?.type === "text" && typeof part.text === "string") {
          blocks.push({ type: "text", text: part.text });
        } else if (part?.type === "image_url" && part.image_url?.url) {
          const url = String(part.image_url.url);
          const dataUrl = /^data:([^;]+);base64,(.+)$/u.exec(url);
          blocks.push(
            dataUrl
              ? {
                  type: "image",
                  source: { type: "base64", media_type: dataUrl[1], data: dataUrl[2] },
                }
              : { type: "image", source: { type: "url", url } },
          );
        }
      }
    }
    append("user", blocks);
  }

  const tools = (Array.isArray(body?.tools) ? body.tools : [])
    .filter((tool) => tool?.type === "function" && tool.function?.name)
    .map((tool) => ({
      name: String(tool.function.name),
      ...(tool.function.description ? { description: String(tool.function.description) } : {}),
      input_schema:
        tool.function.parameters && typeof tool.function.parameters === "object"
          ? tool.function.parameters
          : { type: "object", properties: {} },
    }));
  const maxTokens = Number(
    body?.max_tokens ?? body?.max_completion_tokens ?? model?.maxOutputTokens ?? 4096,
  );
  const toolChoice = mapOpenAiToolChoice(body?.tool_choice);
  return {
    model: model.modelId,
    max_tokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens) : 4096,
    messages,
    ...(systemParts.length > 0 ? { system: systemParts.join("\n\n") } : {}),
    ...(typeof body?.temperature === "number" ? { temperature: body.temperature } : {}),
    ...(typeof body?.top_p === "number" ? { top_p: body.top_p } : {}),
    ...(body?.stop
      ? { stop_sequences: Array.isArray(body.stop) ? body.stop : [String(body.stop)] }
      : {}),
    ...(body?.stream === true ? { stream: true } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(toolChoice ? { tool_choice: toolChoice } : {}),
  };
}

/** 把 Anthropic Messages 非流式响应翻译回 OpenAI Chat Completions 响应。 */
export function translateAnthropicMessageToOpenAi(payload, requestModel) {
  const content = Array.isArray(payload?.content) ? payload.content : [];
  const text = content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
  const toolCalls = content
    .filter((block) => block?.type === "tool_use")
    .map((block, index) => ({
      id: String(block.id || `call_${index}`),
      type: "function",
      function: {
        name: String(block.name ?? ""),
        arguments: JSON.stringify(block.input ?? {}),
      },
    }));
  const inputUsage = readAnthropicUsageTokens(payload?.usage);
  const inputTokens = inputUsage?.inputTokens ?? 0;
  const outputTokens = numberOrNull(payload?.usage?.output_tokens) ?? 0;
  return {
    id: String(payload?.id ?? `chatcmpl-${Date.now()}`),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: requestModel,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: text || null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: mapAnthropicStopReason(payload?.stop_reason, toolCalls.length),
      },
    ],
    usage: {
      prompt_tokens: inputTokens,
      completion_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
      ...(inputUsage?.cachedInputTokens
        ? { prompt_tokens_details: { cached_tokens: inputUsage.cachedInputTokens } }
        : {}),
    },
  };
}

/**
 * Anthropic 的 `input_tokens` 不含缓存读写 token：
 * 总量 = input_tokens + cache_creation_input_tokens + cache_read_input_tokens。
 * 返回的 cachedInputTokens 仅表示缓存命中（cache_read），供积分计价扣除。
 */
export function readAnthropicUsageTokens(usage) {
  const input = numberOrNull(usage?.input_tokens);
  const cacheCreation = numberOrNull(usage?.cache_creation_input_tokens);
  const cacheRead = numberOrNull(usage?.cache_read_input_tokens);
  if (input == null && cacheCreation == null && cacheRead == null) {
    return null;
  }
  return {
    inputTokens: (input ?? 0) + (cacheCreation ?? 0) + (cacheRead ?? 0),
    cachedInputTokens: cacheRead ?? 0,
  };
}

export function translateAnthropicErrorText(text, status) {
  let message = typeof text === "string" ? text : "";
  let code = `anthropic_http_${status}`;
  try {
    const parsed = JSON.parse(text);
    message = parsed?.error?.message ?? parsed?.message ?? message;
    code = parsed?.error?.type ?? code;
  } catch {
    /* 保留原始文本 */
  }
  return JSON.stringify({
    error: { message: message || "上游 Anthropic 请求失败", type: "upstream_error", code },
  });
}

export function createAnthropicStreamTranslation(requestModel, includeUsage) {
  return {
    id: `chatcmpl-${Date.now()}`,
    created: Math.floor(Date.now() / 1000),
    requestModel,
    includeUsage,
    started: false,
    finished: false,
    done: false,
    sentDone: false,
    toolIndex: 0,
    toolCalls: 0,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    outputChars: 0,
  };
}

/** 把单条 Anthropic SSE 事件翻译为 OpenAI chat.completion.chunk 列表。 */
export function translateAnthropicStreamEvent(payload, state) {
  const chunk = (delta, finishReason = null) => ({
    id: state.id,
    object: "chat.completion.chunk",
    created: state.created,
    model: state.requestModel,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
  if (payload?.type === "message_start") {
    state.id = String(payload.message?.id ?? state.id);
    const inputUsage = readAnthropicUsageTokens(payload.message?.usage);
    if (inputUsage) {
      state.inputTokens = inputUsage.inputTokens;
      state.cachedInputTokens = inputUsage.cachedInputTokens;
    }
    state.outputTokens = numberOrNull(payload.message?.usage?.output_tokens) ?? state.outputTokens;
    if (!state.started) {
      state.started = true;
      return [chunk({ role: "assistant", content: "" })];
    }
    return [];
  }
  if (payload?.type === "content_block_start") {
    const block = payload.content_block;
    if (block?.type === "tool_use") {
      const index = state.toolIndex;
      state.toolIndex += 1;
      state.toolCalls += 1;
      return [
        chunk({
          tool_calls: [
            {
              index,
              id: String(block.id || `call_${index}`),
              type: "function",
              function: { name: String(block.name ?? ""), arguments: "" },
            },
          ],
        }),
      ];
    }
    return [];
  }
  if (payload?.type === "content_block_delta") {
    const delta = payload.delta;
    if (delta?.type === "text_delta" && typeof delta.text === "string" && delta.text) {
      state.outputChars += delta.text.length;
      return [chunk({ content: delta.text })];
    }
    if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
      return [
        chunk({
          tool_calls: [
            {
              index: Math.max(state.toolIndex - 1, 0),
              function: { arguments: delta.partial_json },
            },
          ],
        }),
      ];
    }
    return [];
  }
  if (payload?.type === "message_delta") {
    state.outputTokens = numberOrNull(payload.usage?.output_tokens) ?? state.outputTokens;
    if (!state.finished) {
      state.finished = true;
      return [chunk({}, mapAnthropicStopReason(payload.delta?.stop_reason, state.toolCalls))];
    }
    return [];
  }
  if (payload?.type === "message_stop") {
    const events = [];
    if (!state.finished) {
      state.finished = true;
      events.push(chunk({}, mapAnthropicStopReason(undefined, state.toolCalls)));
    }
    if (state.includeUsage) {
      events.push({
        id: state.id,
        object: "chat.completion.chunk",
        created: state.created,
        model: state.requestModel,
        choices: [],
        usage: {
          prompt_tokens: state.inputTokens ?? 0,
          completion_tokens: state.outputTokens ?? 0,
          total_tokens: (state.inputTokens ?? 0) + (state.outputTokens ?? 0),
          ...(state.cachedInputTokens
            ? { prompt_tokens_details: { cached_tokens: state.cachedInputTokens } }
            : {}),
        },
      });
    }
    state.done = true;
    return events;
  }
  if (payload?.type === "error") {
    return [
      {
        error: {
          message: payload.error?.message ?? "上游 Anthropic 流式错误",
          type: "upstream_error",
          code: payload.error?.type ?? "anthropic_stream_error",
        },
      },
    ];
  }
  return [];
}
