import { describe, expect, it } from "vitest";
import {
  DEPLOYMENT_CAPABILITIES,
  PRIVATE_DEPLOYMENT_CAPABILITIES,
  resolveDeploymentCapabilities,
} from "../src/deployment-capabilities/index.js";
import {
  buildPluginAssetUrl,
  DEFAULT_PLUGIN_MARKETPLACE_URL,
  resolveDefaultEnabledOfficialPluginIds,
  resolveDefaultPluginMarketplaces,
  resolvePluginAssetsBaseUrl,
} from "../src/plugin-marketplaces.js";

describe("部署能力默认值", () => {
  it("官方构建保留官方能力", () => {
    const capabilities = resolveDeploymentCapabilities("official");
    expect(capabilities.conversationShare).toBe(true);
    expect(capabilities.pluginMarketplace).toBe(true);
    expect(capabilities.rewards).toBe(true);
  });

  it("私有化默认关闭依赖官方云端的入口", () => {
    expect(PRIVATE_DEPLOYMENT_CAPABILITIES.conversationShare).toBe(false);
    expect(PRIVATE_DEPLOYMENT_CAPABILITIES.voiceInput).toBe(false);
    expect(PRIVATE_DEPLOYMENT_CAPABILITIES.feedback).toBe(false);
    expect(PRIVATE_DEPLOYMENT_CAPABILITIES.webRemoteControl).toBe(false);
    expect(PRIVATE_DEPLOYMENT_CAPABILITIES.pluginMarketplace).toBe(false);
    expect(PRIVATE_DEPLOYMENT_CAPABILITIES.sites).toBe(false);
    expect(PRIVATE_DEPLOYMENT_CAPABILITIES.imageSearch).toBe(false);
    expect(PRIVATE_DEPLOYMENT_CAPABILITIES.codingPlan).toBe(false);
  });

  it("未注入部署形态的 renderer 按官方构建处理", () => {
    expect(DEPLOYMENT_CAPABILITIES.pluginMarketplace).toBe(true);
  });
});

describe("插件市场与图标解析", () => {
  it("官方构建使用官方市场与图标地址", () => {
    const marketplaces = resolveDefaultPluginMarketplaces({});
    expect(marketplaces.map((item) => item.id)).toContain("zcode-plugins-official");
    expect(resolvePluginAssetsBaseUrl({})).toBe(
      "https://cdn-zcode.z.ai/zcode/official-plugin/assets",
    );
  });

  it("私有化未配置内部市场时不登记官方市场", () => {
    expect(resolveDefaultPluginMarketplaces({ ZCODE_DEPLOYMENT_MODE: "private" })).toEqual([]);
    expect(resolvePluginAssetsBaseUrl({ ZCODE_DEPLOYMENT_MODE: "private" })).toBeUndefined();
    expect(
      buildPluginAssetUrl({ ZCODE_DEPLOYMENT_MODE: "private" }, "browser-use/icon.png"),
    ).toBeUndefined();
  });

  it("私有化可指向内部市场与图标镜像", () => {
    const env = {
      ZCODE_DEPLOYMENT_MODE: "private",
      ZCODE_PLUGIN_MARKETPLACE_URL: "https://plugins.internal/marketplace.json",
      ZCODE_PLUGIN_MARKETPLACE_ID: "zcode-plus",
      ZCODE_PLUGIN_ASSETS_BASE_URL: "https://plugins.internal/assets/",
    };
    expect(resolveDefaultPluginMarketplaces(env)).toEqual([
      expect.objectContaining({
        id: "zcode-plus",
        source: "https://plugins.internal/marketplace.json",
      }),
    ]);
    expect(resolvePluginAssetsBaseUrl(env)).toBe("https://plugins.internal/assets");
    expect(buildPluginAssetUrl(env, "browser-use/icon.png")).toBe(
      "https://plugins.internal/assets/browser-use/icon.png",
    );
  });

  it("私有化不默认启用依赖官方托管的插件", () => {
    const enabled = resolveDefaultEnabledOfficialPluginIds({
      ZCODE_DEPLOYMENT_MODE: "private",
    });
    expect(enabled.has("zcode-site@zcode-plugins-official")).toBe(false);
    expect(enabled.has("image-search@zcode-plugins-official")).toBe(false);
    expect(enabled.has("browser-use@zcode-plugins-official")).toBe(true);
    expect(DEFAULT_PLUGIN_MARKETPLACE_URL).toContain("cdn-zcode.z.ai");
  });
});
