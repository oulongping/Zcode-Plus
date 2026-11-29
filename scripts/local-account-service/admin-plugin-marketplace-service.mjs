/** 管理端内部插件市场：目录草稿/发布、插件条目、资源与插件包维护。 */
import { randomBytes } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import {
  compareSemver,
  createDefaultManifest,
  diffManifests,
  formatManifest,
  normalizeCatalogEntryInput,
  normalizeManifest,
  parseManifestText,
  readEntryTitle,
  readSourceHost,
  summarizeChanges,
  validateManifestForPublish,
} from "./plugin-marketplace-catalog.mjs";
import {
  PluginPackageValidationError,
  countManifestComponents,
  validatePluginPackageBuffer,
} from "./plugin-package-validation.mjs";
import { buildPluginPackageUrl } from "./plugin-packages.mjs";

const ASSET_MAX_BYTES = 2 * 1024 * 1024;
const PACKAGE_MAX_BYTES = 50 * 1024 * 1024;
const ASSET_MAX_FILES = 500;
const ASSET_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const ASSET_EXTENSIONS = new Set([
  ".gif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".json",
  ".png",
  ".svg",
  ".webp",
]);
const PACKAGE_PREFIX = "plugin-packages/";
const LIVE_MANIFEST_FILE = "marketplace.json";
const DRAFT_MANIFEST_FILE = "marketplace.draft.json";
const HISTORY_FILE = "marketplace.history.json";
const PACKAGE_CHECKS_FILE = "plugin-package-checks.json";
const HISTORY_LIMIT = 50;
const PACKAGE_CHECK_LIMIT = 500;

export class PluginMarketplacePublishError extends Error {
  constructor(details) {
    super(details?.errors?.[0]?.message || "插件市场目录校验失败");
    this.name = "PluginMarketplacePublishError";
    this.code = "PLUGIN_MARKETPLACE_PUBLISH_INVALID";
    this.details = details;
  }
}

export class PluginMarketplaceConflictError extends Error {
  constructor(details) {
    super(details?.errors?.at(-1)?.message || "插件市场目录冲突");
    this.name = "PluginMarketplaceConflictError";
    this.code = "PLUGIN_MARKETPLACE_CONFLICT";
    this.details = details;
  }
}

function normalizeAssetPath(input) {
  const text = String(input ?? "")
    .trim()
    .replace(/^\/+/u, "");
  if (!text || text.length > 240) {
    throw new Error("资源路径不能为空且不能超过 240 个字符");
  }
  const segments = text.split("/");
  if (segments.some((segment) => !ASSET_SEGMENT_PATTERN.test(segment))) {
    throw new Error("资源路径只能包含字母、数字、点、下划线和短横线");
  }
  if (!ASSET_EXTENSIONS.has(extname(text).toLowerCase())) {
    throw new Error(`不支持的文件类型：${extname(text) || "无扩展名"}`);
  }
  return segments.join("/");
}

function normalizePackageKey(input) {
  let text = String(input ?? "")
    .trim()
    .replace(/^\/+/u, "");
  if (!text) {
    throw new Error("插件包路径不能为空");
  }
  if (!text.startsWith(PACKAGE_PREFIX)) {
    text = `${PACKAGE_PREFIX}${text}`;
  }
  const relative = text.slice(PACKAGE_PREFIX.length);
  if (!relative) {
    throw new Error("插件包路径不能为空");
  }
  const segments = relative.split("/");
  if (segments.some((segment) => !ASSET_SEGMENT_PATTERN.test(segment))) {
    throw new Error("插件包路径只能包含字母、数字、点、下划线和短横线");
  }
  if (extname(relative).toLowerCase() !== ".zip") {
    throw new Error("插件包必须是 .zip 文件");
  }
  return text;
}

async function writeAtomic(target, data) {
  const temporary = `${target}.tmp-${randomBytes(6).toString("hex")}`;
  await writeFile(temporary, data);
  await rename(temporary, target);
}

async function readJsonFile(path, fallback) {
  try {
    const text = await readFile(path, "utf8");
    return JSON.parse(text);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return fallback;
    }
    return fallback;
  }
}

async function readTextFile(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function removeFileIfExists(path) {
  try {
    await unlink(path);
  } catch (error) {
    if (!error || typeof error !== "object" || error.code !== "ENOENT") {
      throw error;
    }
  }
}

async function listAssets(assetsRoot) {
  const assets = [];
  const walk = async (directory, prefix = "") => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (assets.length >= ASSET_MAX_FILES) return;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(resolve(directory, entry.name), relative);
      } else if (entry.isFile()) {
        const info = await stat(resolve(directory, entry.name));
        assets.push({
          path: relative,
          size: info.size,
          updatedAt: info.mtime.toISOString(),
        });
      }
    }
  };
  await walk(assetsRoot);
  return assets;
}

async function resolveAssetTarget(settings, relativePath, { createDirectories = false } = {}) {
  const assetsRoot = resolve(settings.directory, "assets");
  if (createDirectories) {
    await mkdir(assetsRoot, { recursive: true });
  }
  let realRoot;
  try {
    realRoot = await realpath(assetsRoot);
  } catch {
    throw new Error("插件市场 assets 目录不存在");
  }
  const parent = dirname(resolve(realRoot, relativePath));
  if (createDirectories) {
    await mkdir(parent, { recursive: true });
  }
  let realParent;
  try {
    realParent = await realpath(parent);
  } catch {
    throw new Error("资源目录不存在");
  }
  if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${sep}`)) {
    throw new Error("资源路径越界");
  }
  return resolve(realParent, relativePath.split("/").at(-1) ?? "");
}

function packageCheckSummary(validation) {
  return {
    ok: validation.ok,
    checks: validation.checks,
    errors: validation.errors,
    warnings: validation.warnings,
    fileCount: validation.fileCount,
    sha256: validation.sha256,
    checkedAt: new Date().toISOString(),
    manifest: validation.manifest
      ? {
          name: validation.manifest.name ?? "",
          version: validation.manifest.version ?? "",
          description:
            typeof validation.manifest.description === "string"
              ? validation.manifest.description
              : "",
          author: validation.manifest.author ?? "",
          components: countManifestComponents(validation.manifest, validation.entries ?? []),
        }
      : null,
  };
}

function createPublishError(validation) {
  return new PluginMarketplacePublishError({
    ok: false,
    checks: [],
    errors: validation.errors.map((item) => ({
      code: "publish_invalid",
      message: `${item.name}：${item.message}`,
      fix: item.fix,
    })),
    warnings: validation.warnings,
  });
}

function createConflictDetails(validation, name, version, currentVersion) {
  return {
    ...validation,
    ok: false,
    checks: [
      ...(validation.checks ?? []),
      {
        id: "version",
        label: "版本冲突",
        status: "fail",
        detail: `当前目录 ${currentVersion}`,
      },
    ],
    errors: [
      ...(validation.errors ?? []),
      {
        code: "version_conflict",
        message: `插件 ${name} 的 ${version} 必须严格高于当前目录版本 ${currentVersion}。`,
        fix: "提升 plugin.json 中的版本号后重新打包。",
      },
    ],
  };
}

export function createAdminPluginMarketplaceOperations({
  settings,
  objectStorage,
  pluginPackageStore,
  audit,
}) {
  const resolvedSettings = {
    id: settings?.id ?? "zcode-plus",
    name: settings?.name ?? "内部插件市场",
    directory: settings?.directory ?? null,
  };
  const directory = () =>
    resolvedSettings.directory
      ? resolvedSettings.directory
      : (() => {
          throw new Error("未配置 LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR，无法维护内部插件市场");
        })();
  const livePath = () => resolve(directory(), LIVE_MANIFEST_FILE);
  const draftPath = () => resolve(directory(), DRAFT_MANIFEST_FILE);
  const historyPath = () => resolve(directory(), HISTORY_FILE);
  const checksPath = () => resolve(directory(), PACKAGE_CHECKS_FILE);

  async function readManifestFile(path) {
    const text = await readTextFile(path);
    if (text === null) {
      return {
        exists: false,
        text: formatManifest(createDefaultManifest(resolvedSettings)),
        manifest: createDefaultManifest(resolvedSettings),
        error: null,
      };
    }
    try {
      return {
        exists: true,
        text,
        manifest: parseManifestText(text, resolvedSettings),
        error: null,
      };
    } catch (error) {
      return {
        exists: true,
        text,
        manifest: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async function readHistory() {
    const history = await readJsonFile(historyPath(), []);
    return Array.isArray(history) ? history : [];
  }

  async function writeHistory(history) {
    await writeAtomic(historyPath(), formatManifest(history.slice(0, HISTORY_LIMIT)));
  }

  async function readChecks() {
    const checks = await readJsonFile(checksPath(), {});
    return checks && typeof checks === "object" && !Array.isArray(checks) ? checks : {};
  }

  async function writeChecks(checks) {
    const entries = Object.entries(checks)
      .sort((left, right) => {
        const leftTime = Date.parse(left[1]?.checkedAt ?? "") || 0;
        const rightTime = Date.parse(right[1]?.checkedAt ?? "") || 0;
        return rightTime - leftTime;
      })
      .slice(0, PACKAGE_CHECK_LIMIT);
    await writeAtomic(checksPath(), formatManifest(Object.fromEntries(entries)));
  }

  async function getOverview() {
    const base = {
      configured: Boolean(resolvedSettings.directory),
      id: resolvedSettings.id,
      name: resolvedSettings.name,
      directory: resolvedSettings.directory,
      assetMaxBytes: ASSET_MAX_BYTES,
      packageMaxBytes: PACKAGE_MAX_BYTES,
    };
    if (!resolvedSettings.directory) {
      const manifest = createDefaultManifest(resolvedSettings);
      return {
        ...base,
        manifestText: formatManifest(manifest),
        manifestError: null,
        draftError: null,
        draftExists: false,
        pluginCount: 0,
        publishedCount: 0,
        draftCount: 0,
        plugins: [],
        pendingChanges: [],
        pendingSummary: "",
        revision: 0,
        lastPublishedAt: "",
        lastPublishedBy: "",
        history: [],
        assets: [],
      };
    }
    const live = await readManifestFile(livePath());
    const draft = await readManifestFile(draftPath());
    const liveManifest = live.manifest ?? createDefaultManifest(resolvedSettings);
    const draftManifest = draft.exists && draft.manifest ? draft.manifest : null;
    const workingManifest = draftManifest ?? liveManifest;
    const pendingChanges = draftManifest ? diffManifests(liveManifest, draftManifest) : [];
    const changeTypes = new Map(pendingChanges.map((change) => [change.name, change.type]));
    const assets = await listAssets(resolve(resolvedSettings.directory, "assets"));
    const history = await readHistory();
    const latest = history[0] ?? null;
    const plugins = workingManifest.plugins.map((entry) => {
      const draftState =
        changeTypes.get(entry?.name) === "add"
          ? "added"
          : changeTypes.get(entry?.name) === "update"
            ? "updated"
            : "published";
      return {
        ...entry,
        title: readEntryTitle(entry),
        sourceHost: readSourceHost(entry),
        draftState,
        iconAvailable: !entry?.icon || assets.some((asset) => asset.path === entry.icon),
      };
    });
    return {
      ...base,
      manifestText: draftManifest ? draft.text : live.text,
      liveManifestText: live.text,
      manifestError: live.error ?? null,
      draftError: draft.exists ? draft.error : null,
      draftExists: draft.exists,
      pluginCount: plugins.length,
      publishedCount: liveManifest.plugins.length,
      draftCount: pendingChanges.filter(
        (change) => change.type === "add" || change.type === "update",
      ).length,
      plugins,
      pendingChanges,
      pendingSummary: summarizeChanges(pendingChanges),
      revision: Number(latest?.revision ?? 0),
      lastPublishedAt: latest?.at ?? "",
      lastPublishedBy: latest?.by ?? "",
      history,
      assets,
    };
  }

  async function saveLiveManifest(text) {
    const normalized = parseManifestText(String(text ?? ""), resolvedSettings);
    await mkdir(directory(), { recursive: true });
    await writeAtomic(livePath(), formatManifest(normalized));
    return normalized;
  }

  async function saveDraftManifestText(text) {
    const normalized = parseManifestText(String(text ?? ""), resolvedSettings);
    await mkdir(directory(), { recursive: true });
    await writeAtomic(draftPath(), formatManifest(normalized));
    return normalized;
  }

  async function workingManifest() {
    const live = await readManifestFile(livePath());
    const draft = await readManifestFile(draftPath());
    if (draft.exists) {
      if (draft.error) {
        throw new Error(`草稿目录无效：${draft.error}`);
      }
      return draft.manifest;
    }
    return live.manifest ?? createDefaultManifest(resolvedSettings);
  }

  async function writeDraftManifest(manifest) {
    await mkdir(directory(), { recursive: true });
    await writeAtomic(draftPath(), formatManifest(normalizeManifest(manifest, resolvedSettings)));
  }

  async function listPackagesWithChecks() {
    if (!pluginPackageStore) return [];
    const [records, checks] = await Promise.all([
      pluginPackageStore.list({ limit: 200 }),
      readChecks(),
    ]);
    return records.map((record) => ({
      ...record,
      validation: checks[record.objectKey] ?? null,
    }));
  }

  return {
    getPluginMarketplaceOverview: getOverview,

    async savePluginMarketplaceManifest(text, actor, ip) {
      const normalized = await saveLiveManifest(text);
      await removeFileIfExists(draftPath());
      await audit(actor?.id ?? null, "plugin_marketplace.manifest.update", {
        targetType: "plugin_marketplace",
        targetId: resolvedSettings.id,
        detail: { pluginCount: normalized.plugins.length },
        ip,
      });
      return getOverview();
    },

    async savePluginMarketplaceDraftManifest(text, actor, ip) {
      const normalized = await saveDraftManifestText(text);
      await audit(actor?.id ?? null, "plugin_marketplace.draft.update", {
        targetType: "plugin_marketplace",
        targetId: resolvedSettings.id,
        detail: { pluginCount: normalized.plugins.length },
        ip,
      });
      return getOverview();
    },

    async upsertPluginMarketplaceEntry(input, actor, ip) {
      const entry = normalizeCatalogEntryInput(input);
      const manifest = await workingManifest();
      const plugins = [...manifest.plugins];
      const index = plugins.findIndex((item) => item?.name === entry.name);
      if (index >= 0) {
        plugins[index] = { ...plugins[index], ...entry };
      } else {
        plugins.push(entry);
      }
      await writeDraftManifest({ ...manifest, plugins });
      await audit(actor?.id ?? null, "plugin_marketplace.plugin.save", {
        targetType: "plugin_marketplace_plugin",
        targetId: entry.name,
        detail: { version: entry.version, source: entry.source.url },
        ip,
      });
      return getOverview();
    },

    async deletePluginMarketplaceEntry(name, actor, ip) {
      const target = String(name ?? "").trim();
      if (!target) {
        throw new Error("插件 ID 不能为空");
      }
      const manifest = await workingManifest();
      const plugins = manifest.plugins.filter((entry) => entry?.name !== target);
      if (plugins.length === manifest.plugins.length) {
        throw new Error("插件不存在");
      }
      await writeDraftManifest({ ...manifest, plugins });
      const live = await readManifestFile(livePath());
      const liveManifest = live.manifest ?? createDefaultManifest(resolvedSettings);
      if (
        diffManifests(liveManifest, (await readManifestFile(draftPath())).manifest).length === 0
      ) {
        await removeFileIfExists(draftPath());
      }
      await audit(actor?.id ?? null, "plugin_marketplace.plugin.delete", {
        targetType: "plugin_marketplace_plugin",
        targetId: target,
        ip,
      });
      return getOverview();
    },

    async publishPluginMarketplaceDraft(actor, ip) {
      const draft = await readManifestFile(draftPath());
      if (!draft.exists) {
        throw new Error("没有待发布变更");
      }
      if (draft.error || !draft.manifest) {
        throw new Error(`草稿目录无效：${draft.error ?? "无法解析"}`);
      }
      const assets = await listAssets(resolve(directory(), "assets"));
      const validation = validateManifestForPublish(draft.manifest, { assets });
      if (!validation.ok) {
        throw createPublishError(validation);
      }
      const live = await readManifestFile(livePath());
      const liveManifest = live.manifest ?? createDefaultManifest(resolvedSettings);
      const changes = diffManifests(liveManifest, draft.manifest);
      await saveLiveManifest(formatManifest(draft.manifest));
      const history = await readHistory();
      const revision = Number(history[0]?.revision ?? 0) + 1;
      const actorName = actor?.displayName || actor?.username || "管理员";
      const record = {
        revision,
        at: new Date().toISOString(),
        by: actorName,
        summary: summarizeChanges(changes),
        changes,
        snapshot: {
          description: draft.manifest.description ?? "",
          featured: draft.manifest.featured ?? [],
          plugins: draft.manifest.plugins.map((entry) => ({
            name: entry?.name ?? "",
            version: entry?.version ?? "",
            displayName: entry?.displayName ?? "",
            category: entry?.category ?? "",
            source: entry?.source ?? null,
          })),
        },
      };
      await writeHistory([record, ...history]);
      await removeFileIfExists(draftPath());
      await audit(actor?.id ?? null, "plugin_marketplace.publish", {
        targetType: "plugin_marketplace",
        targetId: resolvedSettings.id,
        detail: { revision, changes: changes.length },
        ip,
      });
      return getOverview();
    },

    async discardPluginMarketplaceDraft(actor, ip) {
      await removeFileIfExists(draftPath());
      await audit(actor?.id ?? null, "plugin_marketplace.draft.discard", {
        targetType: "plugin_marketplace",
        targetId: resolvedSettings.id,
        ip,
      });
      return getOverview();
    },

    async savePluginMarketplaceAsset({ path: assetPath, content }, actor, ip) {
      directory();
      if (!Buffer.isBuffer(content) || content.length === 0) {
        throw new Error("上传内容为空");
      }
      if (content.length > ASSET_MAX_BYTES) {
        throw new Error(`单个资源不能超过 ${Math.floor(ASSET_MAX_BYTES / 1024 / 1024)}MB`);
      }
      const relativePath = normalizeAssetPath(assetPath);
      const target = await resolveAssetTarget(resolvedSettings, relativePath, {
        createDirectories: true,
      });
      await writeAtomic(target, content);
      await audit(actor?.id ?? null, "plugin_marketplace.asset.upload", {
        targetType: "plugin_marketplace_asset",
        targetId: relativePath,
        detail: { size: content.length },
        ip,
      });
      return { path: relativePath, size: content.length };
    },

    async deletePluginMarketplaceAsset(assetPath, actor, ip) {
      directory();
      const relativePath = normalizeAssetPath(assetPath);
      const target = await resolveAssetTarget(resolvedSettings, relativePath);
      try {
        await unlink(target);
      } catch (error) {
        if (error && typeof error === "object" && error.code === "ENOENT") {
          throw new Error("资源不存在");
        }
        throw error;
      }
      await audit(actor?.id ?? null, "plugin_marketplace.asset.delete", {
        targetType: "plugin_marketplace_asset",
        targetId: relativePath,
        ip,
      });
      return { path: relativePath, deleted: true };
    },

    async listPluginPackages() {
      return listPackagesWithChecks();
    },

    async savePluginPackage({ objectKey, fileName, contentType, content }, actor, ip) {
      if (!objectStorage) {
        throw new Error("对象存储未配置，无法上传插件包");
      }
      if (!pluginPackageStore) {
        throw new Error("插件包元数据存储不可用");
      }
      if (!Buffer.isBuffer(content) || content.length === 0) {
        throw new Error("插件包内容为空");
      }
      if (content.length > PACKAGE_MAX_BYTES) {
        throw new Error(`单个插件包不能超过 ${Math.floor(PACKAGE_MAX_BYTES / 1024 / 1024)}MB`);
      }
      const normalizedKey = normalizePackageKey(objectKey);
      if (await pluginPackageStore.getByObjectKey(normalizedKey)) {
        throw new Error("对象键已存在，请使用新的版本路径");
      }
      const validation = await validatePluginPackageBuffer(content, {
        fileName: fileName || normalizedKey.split("/").at(-1),
      });
      if (!validation.ok) {
        throw new PluginPackageValidationError(validation);
      }
      const normalizedFileName =
        typeof fileName === "string" && fileName.trim()
          ? fileName.trim()
          : normalizedKey.split("/").at(-1);
      await objectStorage.putObject(normalizedKey, content, contentType || "application/zip");
      let record;
      try {
        record = await pluginPackageStore.create({
          objectKey: normalizedKey,
          fileName: normalizedFileName,
          contentType: contentType || "application/zip",
          size: content.length,
          sha256: validation.sha256,
          createdBy: actor?.id ?? null,
        });
      } catch (error) {
        await objectStorage.deleteObject(normalizedKey).catch(() => {});
        throw error;
      }
      const checks = await readChecks();
      checks[normalizedKey] = packageCheckSummary(validation);
      await writeChecks(checks);
      await audit(actor?.id ?? null, "plugin_marketplace.package.upload", {
        targetType: "plugin_package",
        targetId: record.id,
        detail: { objectKey: normalizedKey, size: content.length, sha256: validation.sha256 },
        ip,
      });
      return { ...record, validation: checks[normalizedKey] };
    },

    async importPluginPackage(
      { objectKey, fileName, contentType, content, origin, category },
      actor,
      ip,
    ) {
      if (!origin) {
        throw new Error("未配置公开访问地址，无法生成插件包下载 URL");
      }
      const saved = await this.savePluginPackage(
        { objectKey, fileName, contentType, content },
        actor,
        ip,
      );
      try {
        const manifest = saved.validation?.manifest;
        if (!manifest?.name || !manifest?.version) {
          throw new Error("插件清单缺少 name 或 version");
        }
        const current = await workingManifest();
        const existing = current.plugins.find((entry) => entry?.name === manifest.name);
        const currentVersion = String(existing?.version ?? "0.0.0");
        // 首次导入允许 0.0.0（文档中 version 可选）；已有条目仍要求严格升版本。
        if (existing && compareSemver(manifest.version, currentVersion) <= 0) {
          const details = createConflictDetails(
            saved.validation,
            manifest.name,
            manifest.version,
            currentVersion,
          );
          throw new PluginMarketplaceConflictError(details);
        }
        const sourceUrl = buildPluginPackageUrl(
          String(origin).replace(/\/+$/u, ""),
          saved.objectKey,
        );
        const entry = {
          name: manifest.name,
          version: manifest.version,
          description: manifest.description || existing?.description || "",
          displayName: existing?.displayName || manifest.name,
          category:
            String(category ?? "")
              .trim()
              .slice(0, 32) ||
            existing?.category ||
            "",
          author:
            typeof manifest.author === "string"
              ? manifest.author
              : manifest.author?.name || existing?.author || "",
          icon: existing?.icon || "",
          homepage: existing?.homepage || "",
          examplePrompts: existing?.examplePrompts || [],
          source: {
            source: "url",
            type: "zip",
            url: sourceUrl,
            sha256: saved.sha256,
          },
        };
        const plugins = [...current.plugins];
        const index = plugins.findIndex((item) => item?.name === entry.name);
        if (index >= 0) {
          plugins[index] = { ...plugins[index], ...entry };
        } else {
          plugins.push(entry);
        }
        await writeDraftManifest({ ...current, plugins });
        await audit(actor?.id ?? null, "plugin_marketplace.package.import", {
          targetType: "plugin_marketplace_plugin",
          targetId: entry.name,
          detail: { version: entry.version, objectKey: saved.objectKey },
          ip,
        });
        return {
          package: saved,
          entry,
          overview: await getOverview(),
        };
      } catch (error) {
        await pluginPackageStore.remove(saved.id).catch(() => {});
        await objectStorage.deleteObject(saved.objectKey).catch(() => {});
        const checks = await readChecks();
        if (checks[saved.objectKey]) {
          delete checks[saved.objectKey];
          await writeChecks(checks).catch(() => {});
        }
        throw error;
      }
    },

    async validatePluginPackageById(id, actor, ip) {
      if (!objectStorage) {
        throw new Error("对象存储未配置，无法校验插件包");
      }
      if (!pluginPackageStore) {
        throw new Error("插件包元数据存储不可用");
      }
      const record = await pluginPackageStore.get(String(id));
      if (!record) {
        throw new Error("插件包不存在");
      }
      const object = await objectStorage.getObject(record.objectKey);
      if (!object) {
        throw new Error("插件包对象不存在");
      }
      const content = Buffer.from(await object.arrayBuffer());
      const validation = await validatePluginPackageBuffer(content, {
        fileName: record.fileName,
      });
      const checks = await readChecks();
      checks[record.objectKey] = packageCheckSummary(validation);
      await writeChecks(checks);
      await audit(actor?.id ?? null, "plugin_marketplace.package.validate", {
        targetType: "plugin_package",
        targetId: record.id,
        detail: { objectKey: record.objectKey, ok: validation.ok },
        ip,
      });
      return { ...record, validation: checks[record.objectKey] };
    },

    async deletePluginPackage(id, actor, ip) {
      if (!pluginPackageStore) {
        throw new Error("插件包元数据存储不可用");
      }
      const record = await pluginPackageStore.get(String(id));
      if (!record) {
        throw new Error("插件包不存在");
      }
      if (objectStorage) {
        await objectStorage.deleteObject(record.objectKey);
      }
      await pluginPackageStore.remove(record.id);
      const checks = await readChecks();
      delete checks[record.objectKey];
      await writeChecks(checks);
      await audit(actor?.id ?? null, "plugin_marketplace.package.delete", {
        targetType: "plugin_package",
        targetId: record.id,
        detail: { objectKey: record.objectKey },
        ip,
      });
      return { deleted: true };
    },
  };
}
