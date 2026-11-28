import { ZAI_CN_PROVIDER_ID, isPrivateDeploymentEnv, type OAuthProviderId } from "@zcode/shared";
import { createBigModelProviderRuntimeConfig } from "./providers/bigmodelProviderConfig.js";
import {
  createZaiProviderRuntimeConfig,
  createZaiCnProviderRuntimeConfig,
} from "./providers/zaiProviderConfig.js";

/** Provider 运行时配置（仅 host process 可见） */
export interface OAuthProviderRuntimeConfig {
  id: OAuthProviderId;
  displayName: string;
  enabled: boolean;
  order: number;
  authorizeUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  appId: string;
  redirectUri: string;
  businessLoginUrl?: string;
  appSecret?: string;
}

/** OAuth 全局运行时配置 */
export interface OAuthRuntimeConfig {
  providers: OAuthProviderRuntimeConfig[];
}

/**
 * 从运行时环境变量生成 OAuth 配置。
 *
 * 注意：这里只能在 host process 使用，避免把敏感配置暴露给 renderer。
 */
export function createOAuthRuntimeConfig(env: NodeJS.ProcessEnv = process.env): OAuthRuntimeConfig {
  const providers = [
    createBigModelProviderRuntimeConfig(env),
    createZaiProviderRuntimeConfig(env),
    createZaiCnProviderRuntimeConfig(env),
  ];
  // 私有化部署只保留自建账号入口：Z.ai / BigModel 官方登录仍会请求官方控制面，
  // 在安装包内置私有地址的构建里必须从 provider 列表和登录页一起消失。
  // zai-cn 复用服务端 init/poll 契约，地址已由构建期 ZCODE_BASE_URL 指向自建服务。
  return {
    providers: isPrivateDeploymentEnv(env)
      ? providers.filter((provider) => provider.id === ZAI_CN_PROVIDER_ID)
      : providers,
  };
}
