/** 网关的用量解析与估算：从上游响应/SSE 提取 usage，并归一化缓存命中 token。 */

export function estimateTokensFromText(text) {
  return estimateTokensFromChars(typeof text === "string" ? text.length : 0);
}

function estimateTokensFromChars(chars) {
  return chars > 0 ? Math.max(1, Math.ceil(chars / 4)) : 0;
}

function collectContentText(content) {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((part) => {
      if (typeof part === "string") {
        return part;
      }
      if (part && typeof part === "object" && typeof part.text === "string") {
        return part.text;
      }
      return "";
    })
    .join("");
}

export function estimateInputTokens(body) {
  let text = "";
  if (Array.isArray(body?.messages)) {
    for (const message of body.messages) {
      text += collectContentText(message?.content);
      if (typeof message?.name === "string") {
        text += message.name;
      }
    }
  }
  if (typeof body?.input === "string") {
    text += body.input;
  } else if (Array.isArray(body?.input)) {
    for (const item of body.input) {
      if (typeof item === "string") {
        text += item;
      } else if (item && typeof item === "object") {
        text += collectContentText(item.content ?? item.text);
      }
    }
  }
  if (typeof body?.instructions === "string") {
    text += body.instructions;
  }
  return estimateTokensFromText(text);
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * 从上游 usage 中读取缓存命中的输入 token。
 * 兼容 OpenAI `prompt_tokens_details.cached_tokens` / Responses
 * `input_tokens_details.cached_tokens`、DeepSeek `prompt_cache_hit_tokens`
 * 与 Anthropic `cache_read_input_tokens`。
 */
function readCachedInputTokens(usage) {
  const details = usage?.prompt_tokens_details ?? usage?.input_tokens_details;
  const value =
    details?.cached_tokens ??
    usage?.prompt_cache_hit_tokens ??
    usage?.cached_input_tokens ??
    usage?.cache_read_input_tokens;
  const number = numberOrNull(value);
  return number != null && number > 0 ? number : null;
}

function withCachedInputTokens(usage, cachedInputTokens) {
  return cachedInputTokens == null ? usage : { ...usage, cachedInputTokens };
}

/**
 * 解析 SSE data JSON 中的 usage/输出文本/tool call；kind 为 chat 或 responses。
 * 返回 null 表示该 chunk 没有可提取的信息。
 */
export function parseSsePayload(kind, payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  if (kind === "responses") {
    if (payload.type === "response.output_text.delta" && typeof payload.delta === "string") {
      return { outputText: payload.delta };
    }
    if (payload.type === "response.output_item.added" && payload.item?.type === "function_call") {
      return { toolCalls: 1 };
    }
    if (payload.type === "response.completed" && payload.response?.usage) {
      const usage = payload.response.usage;
      return withCachedInputTokens(
        {
          inputTokens: numberOrNull(usage.input_tokens),
          outputTokens: numberOrNull(usage.output_tokens),
          totalTokens: numberOrNull(usage.total_tokens),
        },
        readCachedInputTokens(usage),
      );
    }
    return null;
  }
  let result = null;
  if (payload.usage && typeof payload.usage === "object") {
    result = withCachedInputTokens(
      {
        inputTokens: numberOrNull(payload.usage.prompt_tokens),
        outputTokens: numberOrNull(payload.usage.completion_tokens),
        totalTokens: numberOrNull(payload.usage.total_tokens),
      },
      readCachedInputTokens(payload.usage),
    );
  }
  if (Array.isArray(payload.choices)) {
    const delta = payload.choices[0]?.delta;
    const outputText = typeof delta?.content === "string" ? delta.content : "";
    const toolCalls = Array.isArray(delta?.tool_calls) ? delta.tool_calls.length : 0;
    if (outputText || toolCalls > 0) {
      result = { ...result, outputText, toolCalls };
    }
  }
  return result;
}

export function extractUsageFromJson(kind, body) {
  if (!body || typeof body !== "object") {
    return null;
  }
  if (kind === "responses") {
    const usage = body.usage ?? body.response?.usage;
    if (!usage) {
      return null;
    }
    return withCachedInputTokens(
      {
        inputTokens: numberOrNull(usage.input_tokens),
        outputTokens: numberOrNull(usage.output_tokens),
        totalTokens: numberOrNull(usage.total_tokens),
      },
      readCachedInputTokens(usage),
    );
  }
  if (!body.usage) {
    return null;
  }
  return withCachedInputTokens(
    {
      inputTokens: numberOrNull(body.usage.prompt_tokens),
      outputTokens: numberOrNull(body.usage.completion_tokens),
      totalTokens: numberOrNull(body.usage.total_tokens),
    },
    readCachedInputTokens(body.usage),
  );
}

export function normalizeUsage({ observed, estimatedInput, collectedChars }) {
  const inputTokens = observed.inputTokens ?? estimatedInput;
  const outputTokens = observed.outputTokens ?? estimateTokensFromChars(collectedChars);
  // 缓存命中数是输入 token 的子集，逐级请求可能重复上报，计数时按输入上限裁剪。
  const cachedInputTokens = Math.min(
    Math.max(Number(observed.cachedInputTokens ?? 0) || 0, 0),
    Math.max(Number(inputTokens) || 0, 0),
  );
  return {
    inputTokens,
    outputTokens,
    totalTokens: observed.totalTokens ?? inputTokens + outputTokens,
    cachedInputTokens,
    estimated: observed.inputTokens == null || observed.outputTokens == null,
  };
}
