/**
 * ui-plugin-assets 对外契约。
 *
 * 只负责把插件/推荐卡的官方资源 URL 按部署形态收口为内部镜像、原地址或空值；
 * 不发起请求、不缓存图片，也不改变条目的其它字段。
 */
import type { DraftSuggestedPromptItem } from "@/v4/draftSuggestedPromptItems.js";

export interface UiPluginAssetsContract {
  /** 官方资源在私有化且未配置镜像时返回 undefined；非官方 URL 原样返回。 */
  resolveIcon(iconUrl: string | undefined): string | undefined;
  /** 推荐卡投影：保留条目身份，只替换/移除官方图标。 */
  withPromptIcon<T extends DraftSuggestedPromptItem>(item: T): T;
  /** 插件商店 listing 投影：只处理 icon，缺失时原样返回。 */
  resolveListingIcon<T extends { icon?: string }>(listing: T | undefined): T | undefined;
}
