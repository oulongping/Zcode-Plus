/** 本地账号服务的 HTTP 小工具。 */

export const MAX_BODY_BYTES = 64 * 1024;

export function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

export function sendHtml(response, status, html) {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(html),
  });
  response.end(html);
}

export function sendRedirect(response, location) {
  response.writeHead(302, { location, "cache-control": "no-store" });
  response.end();
}

export function readClientIp(request) {
  return request.socket.remoteAddress ?? "local";
}

export function readBearer(request) {
  const raw = request.headers.authorization;
  if (typeof raw !== "string") {
    return "";
  }
  const match = /^Bearer\s+(.+)$/iu.exec(raw.trim());
  return match ? match[1].trim() : "";
}

export function readRawAuthorization(request) {
  const raw = request.headers.authorization;
  if (typeof raw !== "string") {
    return "";
  }
  return raw.trim().replace(/^Bearer\s+/iu, "");
}

export async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new Error("request body too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readJsonBody(request) {
  const body = await readBody(request);
  if (!body.trim()) {
    return {};
  }
  const parsed = JSON.parse(body);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

export async function readFormBody(request) {
  return new URLSearchParams(await readBody(request));
}

export function buildCallbackUrl(redirectUri, flow) {
  if (!redirectUri) {
    return null;
  }
  let target;
  try {
    target = new URL(redirectUri);
  } catch {
    return null;
  }
  target.searchParams.set("code", flow.code);
  target.searchParams.set("state", flow.state);
  if (flow.provider === "bigmodel") {
    target.searchParams.set("authCode", flow.code);
  }
  return target.toString();
}
