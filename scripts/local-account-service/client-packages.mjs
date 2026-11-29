/**
 * 客户端安装包下载：账号服务从 MinIO 流式代理，客户端不直接访问 MinIO。
 * 与插件包下载保持同一套边界：只允许白名单扩展名、拒绝路径穿越、统一走对象存储。
 */
import { Readable } from "node:stream";
import { sendJson } from "./http-utils.mjs";

const PACKAGE_PREFIX = "/client-packages/";
const KEY_PREFIX = "client-packages/";
const SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const PACKAGE_EXTENSION_PATTERN = /\.(?:dmg|exe|msi|pkg|appimage|deb|rpm|zip|tar\.gz|tgz)$/iu;

export function normalizeClientPackageObjectKey(input) {
  let text = String(input ?? "")
    .trim()
    .replace(/^\/+/u, "");
  if (!text) {
    return null;
  }
  if (!text.startsWith(KEY_PREFIX)) {
    text = `${KEY_PREFIX}${text}`;
  }
  const relative = text.slice(KEY_PREFIX.length);
  if (!relative) {
    return null;
  }
  const segments = relative.split("/");
  if (segments.some((segment) => !SEGMENT_PATTERN.test(segment))) {
    return null;
  }
  if (!PACKAGE_EXTENSION_PATTERN.test(relative)) {
    return null;
  }
  return `${KEY_PREFIX}${segments.join("/")}`;
}

export function buildClientPackageUrl(origin, objectKey) {
  const relative = String(objectKey ?? "").replace(/^client-packages\//u, "");
  return `${origin}${PACKAGE_PREFIX}${relative.split("/").map(encodeURIComponent).join("/")}`;
}

function readObjectKey(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname.slice(PACKAGE_PREFIX.length));
  } catch {
    return null;
  }
  return normalizeClientPackageObjectKey(decoded);
}

export async function handleClientPackageRequest({ request, response, url, context }) {
  if (!url.pathname.startsWith(PACKAGE_PREFIX)) {
    return false;
  }
  const method = request.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    sendJson(response, 405, { code: 405, msg: "method not allowed" });
    return true;
  }
  if (!context.objectStorage) {
    sendJson(response, 503, { code: 503, msg: "对象存储未配置" });
    return true;
  }
  const key = readObjectKey(url.pathname);
  if (!key) {
    sendJson(response, 404, { code: 404, msg: "not found" });
    return true;
  }
  let head;
  try {
    head = await context.objectStorage.headObject(key);
  } catch {
    sendJson(response, 502, { code: 502, msg: "安装包读取失败" });
    return true;
  }
  if (!head) {
    sendJson(response, 404, { code: 404, msg: "not found" });
    return true;
  }
  const headers = {
    "content-type": head.contentType || "application/octet-stream",
    "content-length": head.size,
    "content-disposition": `attachment; filename="${key.split("/").at(-1)}"`,
    "cache-control": "public, max-age=3600",
    "x-content-type-options": "nosniff",
  };
  if (method === "HEAD") {
    response.writeHead(200, headers);
    response.end();
    return true;
  }
  let upstream;
  try {
    upstream = await context.objectStorage.getObject(key);
  } catch {
    sendJson(response, 502, { code: 502, msg: "安装包读取失败" });
    return true;
  }
  if (!upstream?.body) {
    sendJson(response, 404, { code: 404, msg: "not found" });
    return true;
  }
  response.writeHead(200, headers);
  const stream = Readable.fromWeb(upstream.body);
  stream.on("error", () => response.destroy());
  stream.pipe(response);
  return true;
}
