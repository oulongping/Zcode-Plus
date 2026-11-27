/** 本地账号服务对外暴露的地址与环境变量（仅开发）。 */
export const LOCAL_ACCOUNT_API_ORIGIN = "http://127.0.0.1:4780";
export const LOCAL_ACCOUNT_AUTHORIZE_ORIGIN = "https://127.0.0.1:4743";

export function buildLocalAccountProcessEnv(service) {
  const apiOrigin = service.apiOrigin ?? LOCAL_ACCOUNT_API_ORIGIN;
  const authorizeOrigin = service.authorizeOrigin ?? LOCAL_ACCOUNT_AUTHORIZE_ORIGIN;
  return {
    // ZCODE_BASE_URL 优先级最高，避免 shell 或 .env 里残留的官方地址覆盖测试环境。
    ZCODE_BASE_URL: apiOrigin,
    ZCODE_TEST_BASE_URL: apiOrigin,
    ZAI_OAUTH_CLIENT_ID: "local-account",
    ZAI_OAUTH_AUTHORIZE_URL: `${authorizeOrigin}/authorize`,
    ZAI_OAUTH_USERINFO_URL: `${apiOrigin}/api/oauth/userinfo`,
    ZAI_BUSINESS_BASE_URL: apiOrigin,
    ZAI_BUSINESS_LOGIN_URL: `${apiOrigin}/api/auth/z/login`,
    BIGMODEL_OAUTH_AUTHORIZE_URL: `${authorizeOrigin}/login`,
    BIGMODEL_OAUTH_USERINFO_URL: `${apiOrigin}/api/biz/customer/getCustomerInfo`,
    BIGMODEL_API_BASE_URL: apiOrigin,
  };
}

export function formatLocalAccountEnv(env) {
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export function buildLocalAccountEnv(service) {
  return formatLocalAccountEnv(buildLocalAccountProcessEnv(service));
}
