/**
 * electron-updater 自建 generic feed：
 * /client-updates/<platform>-<arch>/latest-*.yml → 账号服务从 MinIO 代理安装包。
 */
import YAML from "yaml";
import { getOrComputeClientPackageMetadata } from "./client-package-metadata.mjs";
import { buildClientPackageUrl } from "./client-packages.mjs";
import { sendJson } from "./http-utils.mjs";

const FEED_PLATFORMS = {
  "darwin-arm64": { suffix: "DARWIN_ARM64", channelFile: "latest-mac.yml" },
  "darwin-x64": { suffix: "DARWIN_X64", channelFile: "latest-mac.yml" },
  "win32-x64": { suffix: "WIN32_X64", channelFile: "latest.yml" },
  "win32-arm64": { suffix: "WIN32_ARM64", channelFile: "latest.yml" },
  "linux-x64": { suffix: "LINUX_X64", channelFile: "latest-linux.yml" },
  "linux-arm64": { suffix: "LINUX_ARM64", channelFile: "latest-linux-arm64.yml" },
  "linux-ia32": { suffix: "LINUX_IA32", channelFile: "latest-linux-ia32.yml" },
};

const FEED_PATH_PATTERN =
  /^\/client-updates\/([a-z0-9]+-(?:arm64|x64|ia32))\/(latest(?:-mac|-linux(?:-arm64|-ia32)?)?\.yml)$/u;

export function parseClientUpdateFeedPath(pathname) {
  const match = FEED_PATH_PATTERN.exec(String(pathname ?? ""));
  if (!match) {
    return null;
  }
  const platformKey = match[1];
  const platform = FEED_PLATFORMS[platformKey];
  if (!platform || platform.channelFile !== match[2]) {
    return null;
  }
  return { platformKey, suffix: platform.suffix, channelFile: match[2] };
}

export function buildClientUpdateFeedYaml({ config, objectKey, metadata, origin }) {
  const downloadUrl = buildClientPackageUrl(origin, objectKey);
  const releaseName = typeof config.releaseName === "string" ? config.releaseName.trim() : "";
  const releaseNotes = typeof config.releaseNotes === "string" ? config.releaseNotes.trim() : "";
  const releaseDate = typeof config.releaseDate === "string" ? config.releaseDate.trim() : "";
  return YAML.stringify({
    version: config.latestVersion,
    files: [
      {
        url: downloadUrl,
        sha512: metadata.sha512Base64,
        size: metadata.size,
      },
    ],
    path: downloadUrl,
    sha512: metadata.sha512Base64,
    size: metadata.size,
    ...(releaseDate ? { releaseDate } : {}),
    ...(releaseName ? { releaseName } : {}),
    ...(releaseNotes ? { releaseNotes } : {}),
  });
}

export async function handleClientUpdateFeedRequest({
  request,
  response,
  url,
  context,
  method = request.method ?? "GET",
}) {
  if (!url.pathname.startsWith("/client-updates/")) {
    return false;
  }
  if (method !== "GET" && method !== "HEAD") {
    sendJson(response, 405, { code: 405, msg: "method not allowed" });
    return true;
  }

  const parsed = parseClientUpdateFeedPath(url.pathname);
  if (!parsed) {
    sendJson(response, 404, { code: 404, msg: "not found" });
    return true;
  }
  if (!context.objectStorage) {
    sendJson(response, 503, { code: 503, msg: "对象存储未配置" });
    return true;
  }

  let config;
  try {
    config = await context.adminService?.getClientUpdateConfig?.();
  } catch {
    config = null;
  }
  const objectKey = config?.autoUpdatePackageKeys?.[parsed.suffix] ?? "";
  if (!config?.latestVersion || !objectKey) {
    sendJson(response, 404, { code: 404, msg: "更新 feed 未配置" });
    return true;
  }

  let metadata;
  try {
    metadata = await getOrComputeClientPackageMetadata({
      objectKey,
      objectStorage: context.objectStorage,
      adminStore: context.adminStore,
    });
  } catch {
    metadata = null;
  }
  if (!metadata) {
    sendJson(response, 503, { code: 503, msg: "安装包校验值不可用" });
    return true;
  }

  const origin =
    typeof context.publicOrigin === "function" ? context.publicOrigin() : context.publicOrigin;
  const body = Buffer.from(
    buildClientUpdateFeedYaml({ config, objectKey, metadata, origin }),
    "utf8",
  );
  const headers = {
    "content-type": "text/yaml; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  response.writeHead(200, headers);
  response.end(method === "HEAD" ? undefined : body);
  return true;
}
