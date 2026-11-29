/** 内部插件市场目录：manifest 解析、条目校验、草稿差异与发布校验。 */

const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const ASSET_PATH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/u;
const ASSET_EXTENSIONS = new Set([".gif", ".ico", ".jpeg", ".jpg", ".png", ".svg", ".webp"]);

export function createDefaultManifest(settings) {
  return {
    name: settings.id,
    description: `${settings.name}（由自建账号服务提供）`,
    plugins: [],
  };
}

export function normalizeManifest(value, settings) {
  const plugins = Array.isArray(value?.plugins) ? value.plugins : [];
  return {
    ...value,
    name: settings.id,
    description:
      typeof value?.description === "string" && value.description.trim()
        ? value.description.trim()
        : `${settings.name}（由自建账号服务提供）`,
    plugins,
    ...(Array.isArray(value?.featured)
      ? { featured: value.featured.filter((item) => typeof item === "string") }
      : {}),
  };
}

export function parseManifestText(text, settings) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("marketplace.json 不是合法 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("marketplace.json 必须是 JSON 对象");
  }
  if (parsed.plugins !== undefined && !Array.isArray(parsed.plugins)) {
    throw new Error("marketplace.json 的 plugins 必须是数组");
  }
  return normalizeManifest(parsed, settings);
}

export function formatManifest(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function isPluginName(value) {
  return PLUGIN_NAME_PATTERN.test(String(value ?? ""));
}

export function isSemver(value) {
  return SEMVER_PATTERN.test(String(value ?? ""));
}

export function compareSemver(left, right) {
  const parse = (value) => {
    const match = String(value).match(/^(\d+)\.(\d+)\.(\d+)/u);
    return match ? match.slice(1).map(Number) : null;
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) {
    return 0;
  }
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) {
      return a[index] - b[index];
    }
  }
  return 0;
}

function normalizeText(value, maxLength) {
  if (value === undefined || value === null) {
    return "";
  }
  return String(value).trim().slice(0, maxLength);
}

function normalizeAssetPath(value) {
  const text = normalizeText(value, 240).replace(/^\/+/u, "");
  if (!text) {
    return "";
  }
  if (!ASSET_PATH_PATTERN.test(text)) {
    throw new Error("图标路径只能包含字母、数字、点、下划线和短横线");
  }
  const extension = `.${text.split(".").at(-1)?.toLowerCase() ?? ""}`;
  if (!ASSET_EXTENSIONS.has(extension)) {
    throw new Error("图标必须是 PNG / JPEG / WebP / GIF / SVG / ICO");
  }
  return text;
}

function normalizeHttpUrl(value, label) {
  const text = normalizeText(value, 800);
  if (!text) {
    return "";
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${label}必须是 HTTP(S) 绝对地址`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${label}必须是 HTTP(S) 绝对地址`);
  }
  return url.toString();
}

function normalizeExamplePrompts(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeText(item, 200))
      .filter(Boolean)
      .slice(0, 8);
  }
  const text = normalizeText(value, 2000);
  if (!text) {
    return [];
  }
  return text
    .split("\n")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8);
}

/**
 * 结构化编辑入口只接受内部市场可离线安装的 zip URL 源。
 * 读取已有目录时不做强校验，避免旧目录中的其它 source 类型导致整页不可用。
 */
export function normalizeCatalogEntryInput(input) {
  const name = normalizeText(input?.name, 128);
  if (!PLUGIN_NAME_PATTERN.test(name)) {
    throw new Error("插件 ID 只允许小写字母、数字、点、下划线和连字符，且必须以字母或数字开头");
  }
  const version = normalizeText(input?.version, 64);
  if (!SEMVER_PATTERN.test(version)) {
    throw new Error("版本号必须使用 x.y.z 格式");
  }
  const sourceUrl = normalizeHttpUrl(input?.sourceUrl ?? input?.source?.url, "安装源 URL");
  if (!sourceUrl || !/\.zip(?:[?#].*)?$/iu.test(sourceUrl)) {
    throw new Error("安装源 URL 必须指向 zip 文件");
  }
  const sha256 = normalizeText(input?.sha256 ?? input?.source?.sha256, 64).toLowerCase();
  if (!SHA256_PATTERN.test(sha256)) {
    throw new Error("sha256 必须是 64 位十六进制字符串");
  }
  const homepage = normalizeHttpUrl(input?.homepage, "官网地址");
  return {
    name,
    version,
    description: normalizeText(input?.description, 500),
    category: normalizeText(input?.category, 32),
    displayName: normalizeText(input?.displayName, 80),
    author: normalizeText(input?.author, 80),
    homepage,
    icon: normalizeAssetPath(input?.icon),
    examplePrompts: normalizeExamplePrompts(input?.examplePrompts),
    source: {
      source: "url",
      type: "zip",
      url: sourceUrl,
      sha256,
    },
  };
}

export function readEntryTitle(entry) {
  return String(entry?.displayName || entry?.name || "");
}

export function readSourceHost(entry) {
  const url = entry?.source?.url;
  if (typeof url !== "string" || !url) {
    return "";
  }
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function canonicalEntry(entry) {
  return {
    name: entry?.name ?? "",
    version: entry?.version ?? "",
    description: entry?.description ?? "",
    category: entry?.category ?? "",
    displayName: entry?.displayName ?? "",
    author: entry?.author ?? "",
    homepage: entry?.homepage ?? "",
    icon: entry?.icon ?? "",
    examplePrompts: Array.isArray(entry?.examplePrompts) ? entry.examplePrompts : [],
    source: entry?.source ?? null,
  };
}

function sameEntry(left, right) {
  return JSON.stringify(canonicalEntry(left)) === JSON.stringify(canonicalEntry(right));
}

export function diffManifests(liveManifest, draftManifest) {
  const livePlugins = Array.isArray(liveManifest?.plugins) ? liveManifest.plugins : [];
  const draftPlugins = Array.isArray(draftManifest?.plugins) ? draftManifest.plugins : [];
  const liveMap = new Map(livePlugins.map((entry) => [entry?.name, entry]));
  const draftMap = new Map(draftPlugins.map((entry) => [entry?.name, entry]));
  const changes = [];
  for (const [name, entry] of draftMap) {
    if (!liveMap.has(name)) {
      changes.push({
        type: "add",
        name,
        title: readEntryTitle(entry),
        version: entry?.version ?? "",
      });
    } else if (!sameEntry(liveMap.get(name), entry)) {
      const previous = liveMap.get(name);
      changes.push({
        type: "update",
        name,
        title: readEntryTitle(entry),
        from: previous?.version ?? "",
        to: entry?.version ?? "",
        listingChanged:
          JSON.stringify(canonicalEntry(previous).description) !==
          JSON.stringify(canonicalEntry(entry).description),
      });
    }
  }
  for (const [name, entry] of liveMap) {
    if (!draftMap.has(name)) {
      changes.push({
        type: "remove",
        name,
        title: readEntryTitle(entry),
        version: entry?.version ?? "",
      });
    }
  }
  if (String(liveManifest?.description ?? "") !== String(draftManifest?.description ?? "")) {
    changes.push({ type: "meta", name: "description", title: "市场描述" });
  }
  const liveFeatured = JSON.stringify(liveManifest?.featured ?? []);
  const draftFeatured = JSON.stringify(draftManifest?.featured ?? []);
  if (liveFeatured !== draftFeatured) {
    changes.push({ type: "featured", name: "featured", title: "精选插件" });
  }
  return changes;
}

export function summarizeChanges(changes) {
  const counts = { add: 0, update: 0, remove: 0, listing: 0 };
  for (const change of changes) {
    if (change.type === "add") counts.add += 1;
    else if (change.type === "remove") counts.remove += 1;
    else if (change.type === "update") {
      if (change.from === change.to) counts.listing += 1;
      else counts.update += 1;
    }
  }
  const parts = [];
  if (counts.add) parts.push(`新增 ${counts.add} 个插件`);
  if (counts.update) parts.push(`更新 ${counts.update} 个插件`);
  if (counts.listing) parts.push(`更新 ${counts.listing} 个商店信息`);
  if (counts.remove) parts.push(`下架 ${counts.remove} 个插件`);
  if (!parts.length && changes.length) parts.push("更新市场目录");
  return parts.join("，") || "更新市场目录";
}

export function validateManifestForPublish(manifest, { assets = [] } = {}) {
  const errors = [];
  const warnings = [];
  const plugins = Array.isArray(manifest?.plugins) ? manifest.plugins : [];
  const names = new Set();
  const assetPaths = new Set(assets.map((asset) => asset.path));
  for (const entry of plugins) {
    const name = String(entry?.name ?? "");
    if (!PLUGIN_NAME_PATTERN.test(name)) {
      errors.push({
        name: name || "(未命名)",
        message: "插件 ID 不符合规范",
        fix: "只使用小写字母、数字、点、下划线和连字符，并以字母或数字开头。",
      });
      continue;
    }
    if (names.has(name)) {
      errors.push({
        name,
        message: "插件 ID 重复",
        fix: "合并重复条目后重新发布。",
      });
      continue;
    }
    names.add(name);
    if (!SEMVER_PATTERN.test(String(entry?.version ?? ""))) {
      errors.push({
        name,
        message: "版本号不是合法 semver",
        fix: "使用 x.y.z 格式。",
      });
    }
    const source = entry?.source;
    if (!source || typeof source !== "object" || source.source !== "url" || source.type !== "zip") {
      errors.push({
        name,
        message: "安装源必须是 zip URL",
        fix: "在插件编辑中填写 zip 地址与 sha256。",
      });
    } else {
      if (!normalizeHttpUrlSafe(source.url)) {
        errors.push({
          name,
          message: "安装源 URL 不是合法 HTTP(S) 地址",
          fix: "填写客户端可访问的 zip 地址。",
        });
      }
      if (!SHA256_PATTERN.test(String(source.sha256 ?? "").toLowerCase())) {
        errors.push({
          name,
          message: "安装源缺少合法的 sha256",
          fix: "从插件包列表复制 sha256 后重新保存。",
        });
      }
    }
    if (entry?.icon && !assetPaths.has(entry.icon)) {
      warnings.push({
        name,
        message: `图标 ${entry.icon} 不存在`,
        fix: "在市场资源中上传图标，或移除图标路径。",
      });
    }
  }
  const featured = Array.isArray(manifest?.featured) ? manifest.featured : [];
  for (const name of featured) {
    if (!names.has(name)) {
      errors.push({
        name,
        message: "精选插件不在目录中",
        fix: "从 featured 中移除该名称，或先添加插件条目。",
      });
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

function normalizeHttpUrlSafe(value) {
  try {
    const url = new URL(String(value ?? ""));
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}
