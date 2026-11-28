import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * 桌面构建期可选能力的唯一解析入口：ARMS RUM 上报、事件上报、自动更新、私有化部署。
 * 优先级：构建进程环境变量 > config/private/build-defaults.json（仅内部仓库存在）> 默认值。
 * 规则见 docs/desktop/build-time-optional-capabilities.md 与 docs/private-deployment.md。
 */
export const PRIVATE_BUILD_DEFAULTS_PATH = resolve(
  import.meta.dirname,
  "../config/private/build-defaults.json",
);

const ENABLED_VALUES = new Set(["1", "true", "yes"]);

/** 私有化模式允许注入 Host 的部署环境白名单。新增键必须同步 docs/private-deployment.md。 */
const DEPLOYMENT_ENV_KEYS = [
  "ZCODE_BASE_URL",
  "ZAI_OAUTH_AUTHORIZE_URL",
  "ZAI_OAUTH_USERINFO_URL",
  "ZAI_BUSINESS_LOGIN_URL",
  "ZAI_OAUTH_CLIENT_ID",
  "BIGMODEL_OAUTH_AUTHORIZE_URL",
  "BIGMODEL_OAUTH_USERINFO_URL",
  "BIGMODEL_API_BASE_URL",
];

const DEPLOYMENT_URL_KEYS = new Set([
  "ZCODE_BASE_URL",
  "ZAI_OAUTH_AUTHORIZE_URL",
  "ZAI_OAUTH_USERINFO_URL",
  "ZAI_BUSINESS_LOGIN_URL",
  "BIGMODEL_OAUTH_AUTHORIZE_URL",
  "BIGMODEL_OAUTH_USERINFO_URL",
  "BIGMODEL_API_BASE_URL",
]);

async function readPrivateDefaults(path) {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`构建期私有默认配置必须是 JSON 对象：${path}`);
    }
    return parsed;
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw error;
  }
}

function pickValue(env, defaults, key) {
  // 环境变量显式设置（包括空字符串）时优先，空字符串表示关闭该项能力
  if (typeof env[key] === "string") return env[key].trim();
  const value = defaults[key];
  return typeof value === "string" ? value.trim() : "";
}

function normalizeDeploymentMode(value) {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return "official";
  if (normalized !== "official" && normalized !== "private") {
    throw new Error(`ZCODE_DEPLOYMENT_MODE 只支持 official 或 private，收到：${value}`);
  }
  return normalized;
}

function assertHttpUrl(key, value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${key} 必须是合法的 http(s) URL：${value}`);
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error(`${key} 必须是不含凭据的 http(s) URL：${value}`);
  }
}

function resolveDeploymentEnv(env, defaults, deploymentMode) {
  if (deploymentMode !== "private") {
    return {};
  }

  const deploymentEnv = { ZCODE_DEPLOYMENT_MODE: "private" };
  for (const key of DEPLOYMENT_ENV_KEYS) {
    const value = pickValue(env, defaults, key);
    if (!value) continue;
    if (DEPLOYMENT_URL_KEYS.has(key)) assertHttpUrl(key, value);
    deploymentEnv[key] = value;
  }

  // 允许 HTTP 授权页只在私有化模式生效，官方构建仍强制 HTTPS。
  if (
    ENABLED_VALUES.has(pickValue(env, defaults, "ZCODE_ALLOW_INSECURE_AUTHORIZE").toLowerCase())
  ) {
    deploymentEnv.ZCODE_ALLOW_INSECURE_AUTHORIZE = "1";
  }

  if (!deploymentEnv.ZCODE_BASE_URL) {
    throw new Error("私有化构建必须通过 ZCODE_BASE_URL 指定自建控制面地址");
  }

  return deploymentEnv;
}

export async function resolveBuildTimeConfig(
  env = process.env,
  { defaultsPath = PRIVATE_BUILD_DEFAULTS_PATH } = {},
) {
  const defaults = await readPrivateDefaults(defaultsPath);
  const deploymentMode = normalizeDeploymentMode(pickValue(env, defaults, "ZCODE_DEPLOYMENT_MODE"));
  const deploymentEnv = resolveDeploymentEnv(env, defaults, deploymentMode);
  return {
    armsRumEndpoint: pickValue(env, defaults, "ZCODE_ARMS_RUM_ENDPOINT"),
    telemetryReportEndpoint: pickValue(env, defaults, "ZCODE_TELEMETRY_REPORT_ENDPOINT"),
    // 私有化安装包没有官方更新源；即使私有默认配置打开了自动更新也必须关闭，
    // 否则安装包会检查官方更新并下载官方构建，脱离私有化控制面。
    autoUpdateEnabled:
      deploymentMode !== "private" &&
      ENABLED_VALUES.has(pickValue(env, defaults, "ZCODE_AUTO_UPDATE").toLowerCase()),
    deploymentMode,
    deploymentEnv,
  };
}

export function createBuildTimeConfigDefines(config) {
  return {
    __ZCODE_ARMS_RUM_ENDPOINT__: JSON.stringify(config.armsRumEndpoint),
    __ZCODE_TELEMETRY_REPORT_ENDPOINT__: JSON.stringify(config.telemetryReportEndpoint),
    __ZCODE_AUTO_UPDATE_ENABLED__: JSON.stringify(config.autoUpdateEnabled),
    __ZCODE_DEPLOYMENT_MODE__: JSON.stringify(config.deploymentMode),
    // 浏览器端没有 Host 进程环境，授权页协议开关必须在构建期折叠成常量；
    // 官方构建始终为 false。
    __ZCODE_ALLOW_INSECURE_AUTHORIZE__: JSON.stringify(
      config.deploymentEnv?.ZCODE_ALLOW_INSECURE_AUTHORIZE === "1",
    ),
  };
}

/**
 * 私有化部署环境只编译进 Desktop Main：Main 是 Host 进程环境的唯一构造者，
 * 不能把地址与协议开关散落到 host / preload / renderer 产物里形成第二套事实源。
 */
export function createPackagedDeploymentEnvDefine(config) {
  return {
    __ZCODE_PACKAGED_DEPLOYMENT_ENV__: JSON.stringify(config.deploymentEnv),
  };
}
