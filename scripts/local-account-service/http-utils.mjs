/** 本地账号服务的 HTTP 小工具。 */

export const MAX_BODY_BYTES = 64 * 1024;

export function sendJson(response, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
    ...headers,
  });
  response.end(body);
}

export function sendHtml(response, status, html, headers = {}) {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(html),
    ...headers,
  });
  response.end(html);
}

export function sendRedirect(response, location, status = 302) {
  response.writeHead(status, { location, "cache-control": "no-store" });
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

export async function readRawBody(request, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new Error("request body too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readBody(request, options = {}) {
  return (await readRawBody(request, options)).toString("utf8");
}

export async function readJsonBody(request, options = {}) {
  const body = await readBody(request, options);
  if (!body.trim()) {
    return {};
  }
  const parsed = JSON.parse(body);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

export async function readFormBody(request, options = {}) {
  return new URLSearchParams(await readBody(request, options));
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
