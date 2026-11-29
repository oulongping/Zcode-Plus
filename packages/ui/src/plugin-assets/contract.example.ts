/**
 * ui-plugin-assets 标准调用示例。
 */
import {
  resolveDeploymentListingIcon,
  resolveDeploymentPluginAssetUrl,
  withDeploymentPluginIcon,
} from "./index.js";
import type { DraftSuggestedPromptItem } from "@/v4/draftSuggestedPromptItems.js";

export function exampleUiPluginAssets(item: DraftSuggestedPromptItem): void {
  const icon = resolveDeploymentPluginAssetUrl(item.iconUrl);
  const projected = withDeploymentPluginIcon(item);
  const listing = resolveDeploymentListingIcon({ icon });
  void projected;
  void listing;
}
