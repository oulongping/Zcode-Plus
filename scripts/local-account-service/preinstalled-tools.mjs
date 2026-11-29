/**
 * 预装工具内部镜像：把 tar.gz / zip / 校验文件按 catalog 的相对路径直接提供给客户端。
 *
 * 桌面端把 ZCODE_PREINSTALLED_TOOLS_CDN_BASE_URL 指向 <origin>/preinstalled-tools 即可离线安装。
 */
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { sendJson } from "./http-utils.mjs";

const PREFIX = "/preinstalled-tools/";
const MIME_TYPES = {
  ".gz": "application/gzip",
  ".json": "application/json; charset=utf-8",
  ".sha256": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".tgz": "application/gzip",
  ".zip": "application/zip",
};

export function resolvePreinstalledToolsDirectory({ env = process.env } = {}) {
  const raw =
    typeof env.LOCAL_ACCOUNT_PREINSTALLED_TOOLS_DIR === "string"
      ? env.LOCAL_ACCOUNT_PREINSTALLED_TOOLS_DIR.trim()
      : "";
  return raw ? resolve(raw) : null;
}

function readRelativePath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname.slice(PREFIX.length));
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

async function resolveFile(directory, relativePath) {
  if (!directory) return null;
  const realRoot = await realpath(directory).catch(() => null);
  if (!realRoot) return null;
  const candidate = resolve(realRoot, relativePath);
  if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${sep}`)) return null;
  const realCandidate = await realpath(candidate).catch(() => null);
  if (!realCandidate || !realCandidate.startsWith(`${realRoot}${sep}`)) return null;
  const info = await stat(realCandidate);
  return info.isFile() ? { path: realCandidate, size: info.size } : null;
}

/** 返回 true 表示已处理；目录未配置时按 404 处理，不继续落到其他路由。 */
export async function handlePreinstalledToolsRequest({
  request,
  response,
  url,
  directory,
  method,
}) {
  if (!url.pathname.startsWith(PREFIX)) return false;
  const relativePath = readRelativePath(url.pathname);
  const file = relativePath ? await resolveFile(directory, relativePath) : null;
  if (!file) {
    sendJson(response, 404, { code: 404, msg: "not found" });
    return true;
  }
  const mimeType = MIME_TYPES[extname(file.path).toLowerCase()] ?? "application/octet-stream";
  response.writeHead(200, {
    "content-type": mimeType,
    "content-length": file.size,
    "cache-control": "public, max-age=3600",
    "x-content-type-options": "nosniff",
  });
  if (method === "HEAD") {
    response.end();
    return true;
  }
  const stream = createReadStream(file.path);
  stream.on("error", () => {
    response.destroy();
  });
  stream.pipe(response);
  return true;
}
