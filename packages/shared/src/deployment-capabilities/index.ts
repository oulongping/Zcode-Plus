import { IS_PRIVATE_DEPLOYMENT, isPrivateDeploymentEnv } from "../env.js";

/**
 * 部署能力表：UI 用它决定入口是否渲染，Host / CLI 用它决定能力是否可调用。
 *
 * 只表达「当前部署是否提供这项能力」，不承载任何业务状态；官方构建保持现有行为，
 * 私有化构建默认关闭所有依赖官方云端的入口，自建实现后再按项打开。
 */
export interface DeploymentCapabilities {
  readonly conversationShare: boolean;
  readonly voiceInput: boolean;
  readonly feedback: boolean;
  readonly webRemoteControl: boolean;
  readonly pluginMarketplace: boolean;
  readonly sites: boolean;
  readonly imageSearch: boolean;
  readonly codingPlan: boolean;
  readonly rewards: boolean;
  readonly marketing: boolean;
  readonly productDocs: boolean;
  readonly community: boolean;
  readonly loginLegalLinks: boolean;
}

export type DeploymentMode = "official" | "private";

export const OFFICIAL_DEPLOYMENT_CAPABILITIES: DeploymentCapabilities = Object.freeze({
  conversationShare: true,
  voiceInput: true,
  feedback: true,
  webRemoteControl: true,
  pluginMarketplace: true,
  sites: true,
  imageSearch: true,
  codingPlan: true,
  rewards: true,
  marketing: true,
  productDocs: true,
  community: true,
  loginLegalLinks: true,
});

export const PRIVATE_DEPLOYMENT_CAPABILITIES: DeploymentCapabilities = Object.freeze({
  conversationShare: false,
  voiceInput: false,
  feedback: false,
  webRemoteControl: false,
  pluginMarketplace: false,
  sites: false,
  imageSearch: false,
  codingPlan: false,
  rewards: false,
  marketing: false,
  productDocs: false,
  community: false,
  loginLegalLinks: false,
});

export function resolveDeploymentCapabilities(mode: DeploymentMode): DeploymentCapabilities {
  return mode === "private" ? PRIVATE_DEPLOYMENT_CAPABILITIES : OFFICIAL_DEPLOYMENT_CAPABILITIES;
}

/** Renderer / Web 使用编译期部署形态；未注入 define 的构建按官方构建处理。 */
export const DEPLOYMENT_CAPABILITIES: DeploymentCapabilities = resolveDeploymentCapabilities(
  IS_PRIVATE_DEPLOYMENT ? "private" : "official",
);

/** Host / CLI 使用运行时 env 判断部署形态，避免依赖 renderer define。 */
export function resolveRuntimeDeploymentCapabilities(
  env: Record<string, string | undefined>,
): DeploymentCapabilities {
  return resolveDeploymentCapabilities(isPrivateDeploymentEnv(env) ? "private" : "official");
}
