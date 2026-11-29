/** 管理端 HTTP 小工具：JSON 错误、表单、跳转与 CSV。 */
import { readFormBody, readJsonBody, readRawBody, sendJson, sendRedirect } from "./http-utils.mjs";

const ADMIN_BODY_LIMIT = 1024 * 1024;
const ADMIN_ASSET_LIMIT = 2 * 1024 * 1024;

export function sendAdminJson(response, status, payload, headers = {}) {
  sendJson(response, status, payload, headers);
}

export function sendAdminError(response, status, message, code = "admin_error", details = null) {
  sendAdminJson(response, status, {
    ok: false,
    error: {
      message,
      code,
      ...(details ? { details } : {}),
    },
  });
}

export async function readAdminJson(request) {
  return readJsonBody(request, { maxBytes: ADMIN_BODY_LIMIT });
}

export async function readAdminForm(request) {
  return readFormBody(request, { maxBytes: ADMIN_BODY_LIMIT });
}

export async function readAdminRaw(request, options = {}) {
  return readRawBody(request, { maxBytes: options.maxBytes ?? ADMIN_ASSET_LIMIT });
}

export function redirectWith(response, path, { ok, error } = {}) {
  const query = new URLSearchParams();
  if (ok) {
    query.set("ok", ok);
  }
  if (error) {
    query.set("error", error);
  }
  sendRedirect(
    response,
    `${path}${query.size > 0 ? `${path.includes("?") ? "&" : "?"}${query.toString()}` : ""}`,
    303,
  );
}

export function parseAssignmentTarget(value) {
  const text = String(value ?? "").trim();
  if (!text || text === "global") {
    return { targetType: "global", targetId: null };
  }
  const index = text.indexOf(":");
  if (index <= 0) {
    throw new Error("推送目标格式无效");
  }
  const targetType = text.slice(0, index);
  const targetId = text.slice(index + 1);
  if (!["user", "role", "organization"].includes(targetType) || !targetId) {
    throw new Error("推送目标格式无效");
  }
  return { targetType, targetId };
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function usageToCsv(rows) {
  const header = [
    "reported_at",
    "username",
    "source",
    "provider_id",
    "model_id",
    "input_tokens",
    "output_tokens",
    "total_tokens",
    "tool_calls",
    "estimated",
    "status_code",
    "latency_ms",
  ];
  const lines = [header.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.reportedAt,
        row.username,
        row.source,
        row.providerId,
        row.modelId,
        row.inputTokens,
        row.outputTokens,
        row.totalTokens,
        row.toolCalls,
        row.estimated,
        row.statusCode,
        row.latencyMs,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}
