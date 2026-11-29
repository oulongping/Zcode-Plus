/**
 * 私有化部署的公开链接解析。
 * 链接优先生成自自建账号服务；显式环境变量可覆盖为内部文档站或外部反馈系统。
 */

function readHttpUrl(value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    return "";
  }
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:" ? trimmed : "";
  } catch {
    return "";
  }
}

function trimTrailingSlash(value) {
  return value.replace(/\/+$/u, "");
}

export function resolvePublicOrigin({ apiOrigin, env = process.env }) {
  return trimTrailingSlash(readHttpUrl(env.LOCAL_ACCOUNT_PUBLIC_ORIGIN) || apiOrigin);
}

/** 返回客户端 /api/v1/client/configs 下发的 deploymentLinks。管理端配置优先于环境变量。 */
export function resolveDeploymentLinks({ origin = "", env = process.env, overrides } = {}) {
  const base = trimTrailingSlash(origin);
  return {
    docsUrl:
      readHttpUrl(overrides?.docsUrl) ||
      readHttpUrl(env.LOCAL_ACCOUNT_HELP_DOCS_URL) ||
      `${base}/help/docs`,
    communityUrl:
      readHttpUrl(overrides?.communityUrl) ||
      readHttpUrl(env.LOCAL_ACCOUNT_HELP_COMMUNITY_URL) ||
      `${base}/help/community`,
    feedbackUrl:
      readHttpUrl(overrides?.feedbackUrl) ||
      readHttpUrl(env.LOCAL_ACCOUNT_FEEDBACK_URL) ||
      `${base}/feedback`,
    termsUrl:
      readHttpUrl(overrides?.termsUrl) ||
      readHttpUrl(env.LOCAL_ACCOUNT_HELP_TERMS_URL) ||
      `${base}/help/terms`,
    privacyUrl:
      readHttpUrl(overrides?.privacyUrl) ||
      readHttpUrl(env.LOCAL_ACCOUNT_HELP_PRIVACY_URL) ||
      `${base}/help/privacy`,
  };
}
