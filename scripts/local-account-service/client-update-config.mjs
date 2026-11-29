/**
 * 私有化客户端手动更新配置：管理端数据库覆盖环境变量。
 * 数据库只存覆盖值，空字段回退环境变量；客户端接口与安装包下载地址都由这里统一解析。
 */
import { buildClientPackageUrl, normalizeClientPackageObjectKey } from "./client-packages.mjs";

export const CLIENT_UPDATE_VERSION_PATTERN =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const CLIENT_UPDATE_PLATFORM_PATTERN = /^[a-z0-9]+-(?:arm64|x64|ia32)$/u;
const PLATFORM_SUFFIX_PATTERN = /^[A-Z0-9]+_(?:ARM64|X64|IA32)$/u;

/** 管理端表单展示的平台后缀；其他平台仍可通过通用配置或环境变量覆盖。 */
export const CLIENT_UPDATE_PLATFORM_SUFFIXES = [
  "DARWIN_ARM64",
  "DARWIN_X64",
  "WIN32_X64",
  "WIN32_ARM64",
  "LINUX_X64",
  "LINUX_ARM64",
];

const AUTO_UPDATE_EXTENSION_BY_PREFIX = {
  DARWIN: /\.zip$/iu,
  WIN32: /\.exe$/iu,
  LINUX: /\.appimage$/iu,
};
const CLIENT_UPDATE_RELEASE_NOTES_MAX_BYTES = 64 * 1024;
const CLIENT_UPDATE_RELEASE_NAME_MAX_LENGTH = 200;

/** 自动更新产物扩展名：mac zip、Windows exe、Linux AppImage（Squirrel/NSIS/AppImage 的要求）。 */
export function isAutoUpdatePackageKeyValid(suffix, value) {
  const key = normalizeClientPackageObjectKey(value);
  if (!key) {
    return false;
  }
  const prefix = String(suffix ?? "").split("_")[0];
  const pattern = AUTO_UPDATE_EXTENSION_BY_PREFIX[prefix];
  return Boolean(pattern?.test(key));
}

function normalizeAutoUpdatePackageKeys(value) {
  const result = {};
  for (const [rawSuffix, rawKey] of Object.entries(readRecord(value))) {
    const suffix = rawSuffix.trim().toUpperCase();
    if (!PLATFORM_SUFFIX_PATTERN.test(suffix)) {
      continue;
    }
    const key = normalizePackageKey(rawKey, `${suffix} 的自动更新安装包对象键`);
    if (!key) {
      continue;
    }
    if (!isAutoUpdatePackageKeyValid(suffix, key)) {
      throw new Error(
        `${suffix} 的自动更新安装包必须是 ${
          suffix.startsWith("DARWIN") ? ".zip" : suffix.startsWith("WIN32") ? ".exe" : ".AppImage"
        } 文件`,
      );
    }
    result[suffix] = key;
  }
  return result;
}

function normalizeReleaseDate(value) {
  const text = readText(value);
  if (!text) {
    return "";
  }
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) {
    throw new Error("更新日志日期必须是合法的 ISO 时间或留空");
  }
  return new Date(parsed).toISOString();
}

function readText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function readRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function readHttpUrl(value) {
  const text = readText(value);
  if (!text) {
    return "";
  }
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? text : "";
  } catch {
    return "";
  }
}

function normalizePackageKey(value, label) {
  const text = readText(value);
  if (!text) {
    return "";
  }
  const key = normalizeClientPackageObjectKey(text);
  if (!key) {
    throw new Error(
      `${label}无效：只支持 client-packages/ 下的 dmg、exe、msi、pkg、AppImage、deb、rpm、zip、tar.gz、tgz 文件`,
    );
  }
  return key;
}

function normalizePlatformPackageKeys(value) {
  const result = {};
  for (const [rawSuffix, rawKey] of Object.entries(readRecord(value))) {
    const suffix = rawSuffix.trim().toUpperCase();
    if (!PLATFORM_SUFFIX_PATTERN.test(suffix)) {
      continue;
    }
    const key = normalizePackageKey(rawKey, `${suffix} 的安装包对象键`);
    if (key) {
      result[suffix] = key;
    }
  }
  return result;
}

function normalizePlatformDownloadUrls(value) {
  const result = {};
  for (const [rawSuffix, rawUrl] of Object.entries(readRecord(value))) {
    const suffix = rawSuffix.trim().toUpperCase();
    if (!PLATFORM_SUFFIX_PATTERN.test(suffix)) {
      continue;
    }
    const text = readText(rawUrl);
    if (!text) {
      continue;
    }
    const url = readHttpUrl(text);
    if (!url) {
      throw new Error(`${suffix} 的下载地址必须是 HTTP(S) 绝对地址或留空`);
    }
    result[suffix] = url;
  }
  return result;
}

/** 管理端写入前校验；空字符串表示删除该字段的覆盖，回退环境变量。 */
export function normalizeClientUpdateConfig(input = {}) {
  const latestVersion = readText(input.latestVersion);
  if (latestVersion && !CLIENT_UPDATE_VERSION_PATTERN.test(latestVersion)) {
    throw new Error("最新版本必须是合法的 semver，例如 4.0.1");
  }
  const downloadUrlInput = readText(input.downloadUrl);
  const downloadUrl = downloadUrlInput ? readHttpUrl(downloadUrlInput) : "";
  if (downloadUrlInput && !downloadUrl) {
    throw new Error("下载地址必须是 HTTP(S) 绝对地址或留空");
  }
  const releaseName = readText(input.releaseName);
  if (releaseName.length > CLIENT_UPDATE_RELEASE_NAME_MAX_LENGTH) {
    throw new Error(`更新日志标题不能超过 ${CLIENT_UPDATE_RELEASE_NAME_MAX_LENGTH} 个字符`);
  }
  const releaseNotes = readText(input.releaseNotes);
  if (releaseNotes.includes("\0")) {
    throw new Error("更新日志不能包含 NUL 字符");
  }
  if (Buffer.byteLength(releaseNotes, "utf8") > CLIENT_UPDATE_RELEASE_NOTES_MAX_BYTES) {
    throw new Error("更新日志不能超过 64 KiB");
  }
  const releaseDate = normalizeReleaseDate(input.releaseDate);
  const autoUpdatePackageKeys = normalizeAutoUpdatePackageKeys(input.autoUpdatePackageKeys);
  if (Object.keys(autoUpdatePackageKeys).length > 0 && !latestVersion) {
    throw new Error("配置自动更新安装包时必须填写最新版本");
  }
  return {
    latestVersion,
    packageKey: normalizePackageKey(input.packageKey, "通用安装包对象键"),
    downloadUrl,
    platformPackageKeys: normalizePlatformPackageKeys(input.platformPackageKeys),
    platformDownloadUrls: normalizePlatformDownloadUrls(input.platformDownloadUrls),
    releaseName,
    releaseNotes,
    releaseDate,
    autoUpdatePackageKeys,
  };
}

/** 读取数据库中的配置；历史或手工写入的非法值按未配置处理，不阻断页面。 */
export function readStoredClientUpdateConfig(value) {
  const record = readRecord(value);
  const latestVersion = readText(record.latestVersion);
  let packageKey = "";
  try {
    packageKey = normalizePackageKey(record.packageKey, "通用安装包对象键");
  } catch {
    packageKey = "";
  }
  let platformPackageKeys = {};
  try {
    platformPackageKeys = normalizePlatformPackageKeys(record.platformPackageKeys);
  } catch {
    platformPackageKeys = {};
  }
  let platformDownloadUrls = {};
  try {
    platformDownloadUrls = normalizePlatformDownloadUrls(record.platformDownloadUrls);
  } catch {
    platformDownloadUrls = {};
  }
  let autoUpdatePackageKeys = {};
  try {
    autoUpdatePackageKeys = normalizeAutoUpdatePackageKeys(record.autoUpdatePackageKeys);
  } catch {
    autoUpdatePackageKeys = {};
  }
  const releaseName = readText(record.releaseName).slice(0, CLIENT_UPDATE_RELEASE_NAME_MAX_LENGTH);
  const releaseNotes = readText(record.releaseNotes);
  let releaseDate = "";
  try {
    releaseDate = normalizeReleaseDate(record.releaseDate);
  } catch {
    releaseDate = "";
  }
  return {
    latestVersion: CLIENT_UPDATE_VERSION_PATTERN.test(latestVersion) ? latestVersion : "",
    packageKey,
    downloadUrl: readHttpUrl(record.downloadUrl),
    platformPackageKeys,
    platformDownloadUrls,
    releaseName,
    releaseNotes:
      Buffer.byteLength(releaseNotes, "utf8") <= CLIENT_UPDATE_RELEASE_NOTES_MAX_BYTES
        ? releaseNotes
        : "",
    releaseDate,
    autoUpdatePackageKeys,
  };
}

/** 页面展示用：数据库版本优先，非法值回退环境变量。 */
export function resolveClientUpdateLatestVersion({ env = {}, overrides } = {}) {
  const overrideVersion = readText(overrides?.latestVersion);
  if (CLIENT_UPDATE_VERSION_PATTERN.test(overrideVersion)) {
    return overrideVersion;
  }
  const envVersion = readText(env.LOCAL_ACCOUNT_CLIENT_LATEST_VERSION);
  return CLIENT_UPDATE_VERSION_PATTERN.test(envVersion) ? envVersion : "";
}

function resolvePackageDownloadUrl(overrideKey, envKey, origin) {
  if (!origin) {
    return "";
  }
  const key =
    normalizeClientPackageObjectKey(overrideKey) ?? normalizeClientPackageObjectKey(envKey);
  return key ? buildClientPackageUrl(origin, key) : "";
}

/**
 * 解析单个平台实际生效的下载来源，供客户端接口与管理端发布概览共用。
 * 优先级：平台 URL > 通用 URL > 平台对象键 > 通用对象键。
 * source 用于页面展示：platform-url / generic-url / platform-package / generic-package / none。
 */
export function resolveClientUpdateDownload({
  env = {},
  overrides,
  platform = "",
  origin = "",
} = {}) {
  const normalizedPlatform = readText(platform).toLowerCase();
  const suffix = CLIENT_UPDATE_PLATFORM_PATTERN.test(normalizedPlatform)
    ? normalizedPlatform.replaceAll("-", "_").toUpperCase()
    : "";

  const platformDownloadUrl = suffix
    ? readHttpUrl(overrides?.platformDownloadUrls?.[suffix]) ||
      readHttpUrl(env[`LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_${suffix}`])
    : "";
  const genericDownloadUrl =
    readHttpUrl(overrides?.downloadUrl) || readHttpUrl(env.LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL);
  const platformPackageKey = suffix
    ? (normalizeClientPackageObjectKey(overrides?.platformPackageKeys?.[suffix]) ??
      normalizeClientPackageObjectKey(env[`LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_${suffix}`]))
    : "";
  const genericPackageKey =
    normalizeClientPackageObjectKey(overrides?.packageKey) ??
    normalizeClientPackageObjectKey(env.LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY);

  if (platformDownloadUrl) {
    return { suffix, source: "platform-url", downloadUrl: platformDownloadUrl, packageKey: "" };
  }
  if (genericDownloadUrl) {
    return { suffix, source: "generic-url", downloadUrl: genericDownloadUrl, packageKey: "" };
  }
  if (platformPackageKey) {
    return {
      suffix,
      source: "platform-package",
      downloadUrl: resolvePackageDownloadUrl(platformPackageKey, "", origin),
      packageKey: platformPackageKey,
    };
  }
  if (genericPackageKey) {
    return {
      suffix,
      source: "generic-package",
      downloadUrl: resolvePackageDownloadUrl(genericPackageKey, "", origin),
      packageKey: genericPackageKey,
    };
  }
  return { suffix, source: "none", downloadUrl: "", packageKey: "" };
}

/**
 * 生成 /api/v1/client/configs 的 clientUpdate：
 * 版本与每个下载来源都按「数据库覆盖值 > 环境变量」逐字段合并；
 * 下载来源内部仍保持「平台 URL > 通用 URL > 平台对象键 > 通用对象键」。
 */
export function resolveClientUpdateConfig({
  env = {},
  overrides,
  platform = "",
  origin = "",
} = {}) {
  const latestVersion = resolveClientUpdateLatestVersion({ env, overrides });
  if (!latestVersion) {
    return null;
  }

  const { downloadUrl } = resolveClientUpdateDownload({ env, overrides, platform, origin });
  return downloadUrl ? { latestVersion, downloadUrl } : null;
}
