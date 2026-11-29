export interface DefaultPluginMarketplace {
  id: string;
  source: string;
  name: string;
  description: string;
  pluginCount: number;
  lastUpdated?: string;
}

export const ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "zcode-plugins-official";

/**
 * Claude Code 官方市场（GitHub git 源）。它不是 ZCode 的强依赖：GitHub 不可达时刷新必然失败，
 * 该失败不应作为错误提示打扰用户，UI 侧按此 id 静默处理其刷新失败（任何原因）。
 */
export const CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "claude-plugins-official";

/** Settings 三类资源发现共用；Bootstrap 单测与官方 definition 的 defaultEnabled 机械对照。 */
export const DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  "browser-use@zcode-plugins-official",
  "image-search@zcode-plugins-official",
  "documents@zcode-plugins-official",
  "pdf@zcode-plugins-official",
  "presentations@zcode-plugins-official",
  "spreadsheets@zcode-plugins-official",
  // node_repl 宿主：不进市场、不对用户露出，也不贡献任何 skill/command/subagent，但必须
  // 始终可用 —— node_repl 的注册门禁是「Browser Use 或 Computer Use 任一启用」，宿主自己
  // 不参与那个判断。Browser Use 默认开着，宿主若默认关就等于它上来就没有宿主。
  "node-repl-host@zcode-plugins-official",
  "skill-creator@zcode-plugins-official",
  "plugin-creator@zcode-plugins-official",
  "zcode-guide@zcode-plugins-official",
  "zcode-site@zcode-plugins-official",
  // 电脑控制和交互视图默认关闭，故 computer-use、visualize 不在此名单内。
  // 该集合必须与 official-plugin-definitions.ts 里标了 defaultEnabled 的插件逐一对应，
  // bootstrap 的「Settings 默认启用集合与 CLI 的官方插件声明一致」单测机械对照两者。
]);

export const DEFAULT_PLUGIN_MARKETPLACE_URL =
  "https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json";

export const DEFAULT_PLUGIN_MARKETPLACES: DefaultPluginMarketplace[] = [
  {
    // ZCode 官方唯一市场：本地 seed 分片与 CDN 分片在 Agent storage 内合并。
    // CDN manifest 的 name 必须与该 canonical id 一致。
    id: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    source: DEFAULT_PLUGIN_MARKETPLACE_URL,
    name: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    description:
      "Official Zcode-Plus plugins marketplace: built-in and community plugins for Zcode-Plus.",
    pluginCount: 0,
  },
  {
    id: CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    source: "anthropics/claude-plugins-official",
    name: CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    description:
      "Directory of popular Claude Code extensions including development tools, productivity plugins, and MCP integrations",
    // 只内置官方 catalog 来源，不把远端 manifest 快照打包进仓库；首次刷新前数量未知。
    pluginCount: 0,
  },
];

export const DEFAULT_PLUGIN_ASSETS_BASE_URL = "https://cdn-zcode.z.ai/zcode/official-plugin/assets";

/** 私有化默认不启用的官方插件：依赖官方托管服务，自建实现前不进入默认启用集合。 */
const PRIVATE_DISABLED_OFFICIAL_PLUGIN_NAMES = new Set(["zcode-site", "image-search"]);

function resolveProcessEnv(): Record<string, string | undefined> {
  return typeof process === "undefined" ? {} : process.env;
}

/**
 * 默认市场来源。私有化未配置内部市场时返回空数组，避免继续登记官方 CDN。
 * 内部市场必须使用独立 id，不复用 `zcode-plugins-official` 的官方信任语义。
 */
export function resolveDefaultPluginMarketplaces(
  env: Record<string, string | undefined> = resolveProcessEnv(),
  options: { privateDeployment?: boolean } = {},
): DefaultPluginMarketplace[] {
  const marketplaceUrl = env.ZCODE_PLUGIN_MARKETPLACE_URL?.trim();
  if (marketplaceUrl) {
    const id = env.ZCODE_PLUGIN_MARKETPLACE_ID?.trim() || "zcode-plus";
    return [
      {
        id,
        source: marketplaceUrl,
        name: env.ZCODE_PLUGIN_MARKETPLACE_NAME?.trim() || id,
        description: "Internal plugin marketplace",
        pluginCount: 0,
      },
    ];
  }
  const privateDeployment =
    options.privateDeployment ?? env.ZCODE_DEPLOYMENT_MODE?.trim().toLowerCase() === "private";
  return privateDeployment ? [] : DEFAULT_PLUGIN_MARKETPLACES;
}

/** 官方插件图标根地址；私有化未配置内部镜像时返回 undefined，调用方应省略图标字段。 */
export function resolvePluginAssetsBaseUrl(
  env: Record<string, string | undefined> = resolveProcessEnv(),
  options: { privateDeployment?: boolean } = {},
): string | undefined {
  const override = env.ZCODE_PLUGIN_ASSETS_BASE_URL?.trim();
  if (override) return override.replace(/\/+$/u, "");
  const privateDeployment =
    options.privateDeployment ?? env.ZCODE_DEPLOYMENT_MODE?.trim().toLowerCase() === "private";
  return privateDeployment ? undefined : DEFAULT_PLUGIN_ASSETS_BASE_URL;
}

export function buildPluginAssetUrl(
  env: Record<string, string | undefined>,
  path: string,
  options: { privateDeployment?: boolean } = {},
): string | undefined {
  const base = resolvePluginAssetsBaseUrl(env, options);
  return base ? `${base}/${path.replace(/^\/+/u, "")}` : undefined;
}

/**
 * 按部署形态过滤一组官方插件 id；官方构建原样返回，私有化去掉依赖官方托管的插件。
 * 供 bootstrap 用自身插件定义集合调用，避免用共享默认集合覆盖既有默认启用语义。
 */
export function filterOfficialPluginIdsForDeployment(
  ids: Iterable<string>,
  env: Record<string, string | undefined> = resolveProcessEnv(),
  options: { privateDeployment?: boolean } = {},
): ReadonlySet<string> {
  const privateDeployment =
    options.privateDeployment ?? env.ZCODE_DEPLOYMENT_MODE?.trim().toLowerCase() === "private";
  if (!privateDeployment) return new Set(ids);
  return new Set(
    [...ids].filter((id) => {
      const name = id.slice(0, id.indexOf("@"));
      return !PRIVATE_DISABLED_OFFICIAL_PLUGIN_NAMES.has(name);
    }),
  );
}

/**
 * 私有化下过滤依赖官方托管的插件；官方构建保持原有默认启用集合。
 * 调用方必须把返回值传给插件发现，不能只依赖 UI 隐藏。
 */
export function resolveDefaultEnabledOfficialPluginIds(
  env: Record<string, string | undefined> = resolveProcessEnv(),
  options: { privateDeployment?: boolean } = {},
): ReadonlySet<string> {
  return filterOfficialPluginIdsForDeployment(DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS, env, options);
}

// 商店「公开」分段只有一个 ZCode 官方市场 id，内置与 CDN 不再拆分身份。
export const PUBLIC_STORE_MARKETPLACE_IDS = [ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID] as const;

export function isPublicStoreMarketplaceId(id: string): boolean {
  return (PUBLIC_STORE_MARKETPLACE_IDS as readonly string[]).includes(id);
}
