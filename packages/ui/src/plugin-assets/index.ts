import { DEFAULT_PLUGIN_ASSETS_BASE_URL, IS_PRIVATE_DEPLOYMENT } from "@zcode/shared";
import type { DraftSuggestedPromptItem } from "@/v4/draftSuggestedPromptItems.js";

const OFFICIAL_ASSETS_PREFIX = `${DEFAULT_PLUGIN_ASSETS_BASE_URL}/`;

/** 推荐卡等静态资源只在这里拼官方地址；私有化构建由 resolveDeploymentPluginAssetUrl 统一移除。 */
export function buildOfficialPluginAssetUrl(relativePath?: string): string {
  const suffix = relativePath?.replace(/^\/+/u, "").trim();
  return suffix ? `${OFFICIAL_ASSETS_PREFIX}${suffix}` : DEFAULT_PLUGIN_ASSETS_BASE_URL;
}

interface PluginAssetEnv {
  readonly VITE_ZCODE_PLUGIN_ASSETS_BASE_URL?: string;
}

function resolveConfiguredBaseUrl(): string | undefined {
  const env = (import.meta as ImportMeta & { env?: PluginAssetEnv }).env;
  const value = env?.VITE_ZCODE_PLUGIN_ASSETS_BASE_URL?.trim();
  return value ? value.replace(/\/+$/u, "") : undefined;
}

/**
 * 推荐卡图标收口：官方 CDN 图标在私有化构建里不能继续请求。
 * 配了内部镜像就把官方前缀替换成镜像地址，没有配置则去掉图标，由 UI 走默认样式。
 */
export function resolveDeploymentPluginAssetUrl(iconUrl: string | undefined): string | undefined {
  if (!iconUrl || !iconUrl.startsWith(OFFICIAL_ASSETS_PREFIX)) return iconUrl;
  const configuredBaseUrl = resolveConfiguredBaseUrl();
  if (configuredBaseUrl) {
    return `${configuredBaseUrl}/${iconUrl.slice(OFFICIAL_ASSETS_PREFIX.length)}`;
  }
  return IS_PRIVATE_DEPLOYMENT ? undefined : iconUrl;
}

export function withDeploymentPluginIcon<T extends DraftSuggestedPromptItem>(item: T): T {
  const iconUrl = resolveDeploymentPluginAssetUrl(item.iconUrl);
  return iconUrl === item.iconUrl ? item : { ...item, iconUrl };
}

export function resolveDeploymentListingIcon<T extends { icon?: string }>(
  listing: T | undefined,
): T | undefined {
  if (!listing?.icon) return listing;
  const icon = resolveDeploymentPluginAssetUrl(listing.icon);
  return icon === listing.icon ? listing : { ...listing, icon };
}
