/**
 * 内部插件市场的静态资源路由。
 * 只提供 marketplace.json 和小体积图标；插件包与预装工具仍由独立静态服务承载。
 */
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { sendJson } from "./http-utils.mjs";

const MARKETPLACE_PATHS = new Set(["/plugin-marketplace/marketplace.json"]);
const ASSETS_PREFIX = "/plugin-marketplace/assets/";
const MARKETPLACE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/u;

const MIME_TYPES = {
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

export function resolvePluginMarketplaceSettings({ env = process.env } = {}) {
  const rawId =
    typeof env.LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_ID === "string"
      ? env.LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_ID.trim()
      : "";
  const id = MARKETPLACE_ID_PATTERN.test(rawId) ? rawId : "zcode-plus";
  const name =
    (typeof env.LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_NAME === "string"
      ? env.LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_NAME.trim()
      : "") || "内部插件市场";
  const rawDirectory =
    typeof env.LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR === "string"
      ? env.LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR.trim()
      : "";
  return {
    id,
    name,
    directory: rawDirectory ? resolve(rawDirectory) : null,
  };
}

function buildFallbackManifest(settings) {
  return {
    name: settings.id,
    description: `${settings.name}（由自建账号服务提供）`,
    plugins: [],
  };
}

async function readMarketplaceManifest(settings) {
  if (!settings.directory) {
    return buildFallbackManifest(settings);
  }
  let content;
  try {
    content = await readFile(join(settings.directory, "marketplace.json"), "utf8");
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return buildFallbackManifest(settings);
    }
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error("marketplace.json 不是合法 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("marketplace.json 必须是 JSON 对象");
  }
  // 市场 id 由服务端配置固定，避免目录文件误写成官方保留 id。
  return {
    ...parsed,
    name: settings.id,
    description:
      typeof parsed.description === "string" && parsed.description.trim()
        ? parsed.description.trim()
        : `${settings.name}（由自建账号服务提供）`,
    plugins: Array.isArray(parsed.plugins) ? parsed.plugins : [],
  };
}

function readAssetRelativePath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname.slice(ASSETS_PREFIX.length));
  } catch {
    return null;
  }
  if (!decoded || decoded.includes("\0") || decoded.includes("\\")) {
    return null;
  }
  const segments = decoded.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return null;
  }
  return decoded;
}

async function resolveAssetFile(settings, relativePath) {
  if (!settings.directory) {
    return null;
  }
  const assetsRoot = resolve(settings.directory, "assets");
  const candidate = resolve(assetsRoot, relativePath);
  if (candidate !== assetsRoot && !candidate.startsWith(`${assetsRoot}${sep}`)) {
    return null;
  }
  let realRoot;
  let realCandidate;
  try {
    realRoot = await realpath(assetsRoot);
    realCandidate = await realpath(candidate);
  } catch {
    return null;
  }
  // realpath 之后再校验一次，防止 assets 目录内的 symlink 指向目录外文件。
  if (realCandidate !== realRoot && !realCandidate.startsWith(`${realRoot}${sep}`)) {
    return null;
  }
  const info = await stat(realCandidate);
  return info.isFile() ? { path: realCandidate, size: info.size } : null;
}

function sendAssetFile({ request, response, file }) {
  const method = request.method ?? "GET";
  const mimeType = MIME_TYPES[extname(file.path).toLowerCase()] ?? "application/octet-stream";
  response.writeHead(200, {
    "content-type": mimeType,
    "content-length": file.size,
    "cache-control": "public, max-age=3600",
    "x-content-type-options": "nosniff",
    // SVG 由管理员上传但仍按不可信内容处理，禁止脚本与外链。
    ...(mimeType === "image/svg+xml"
      ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }
      : {}),
  });
  if (method === "HEAD") {
    response.end();
    return;
  }
  const stream = createReadStream(file.path);
  stream.on("error", () => {
    response.destroy();
  });
  stream.pipe(response);
}

/** 返回 true 表示已处理；其他 /plugin-marketplace/* 路径继续交给 404。 */
export async function handlePluginMarketplaceRequest({ request, response, url, settings, method }) {
  if (MARKETPLACE_PATHS.has(url.pathname) && method === "GET") {
    try {
      const manifest = await readMarketplaceManifest(settings);
      sendJson(response, 200, manifest, { "cache-control": "no-cache" });
    } catch (error) {
      sendJson(response, 500, {
        code: 500,
        msg: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  if (!url.pathname.startsWith(ASSETS_PREFIX)) {
    return false;
  }
  if (method !== "GET" && method !== "HEAD") {
    sendJson(response, 405, { code: 405, msg: "method not allowed" });
    return true;
  }
  const relativePath = readAssetRelativePath(url.pathname);
  const file = relativePath ? await resolveAssetFile(settings, relativePath) : null;
  if (!file) {
    sendJson(response, 404, { code: 404, msg: "not found" });
    return true;
  }
  sendAssetFile({ request, response, file });
  return true;
}
