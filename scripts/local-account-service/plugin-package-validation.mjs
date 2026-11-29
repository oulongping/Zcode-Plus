/**
 * 内部插件包校验：在写入对象存储前读取真实 zip，校验清单、路径与大小限制。
 * 上传成功后的目录冲突、版本递增与对象键检查由 admin-plugin-marketplace-service 负责。
 */
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { fromBuffer } from "yauzl";
import {
  COMPONENT_FILE_MAX_BYTES,
  COMPONENT_MAX_FILES,
  COMPONENT_TOTAL_MAX_BYTES,
  buildComponentPlan,
  checkComponentContent,
  validateManifestMetaFields,
} from "./plugin-package-component-checks.mjs";

const MANIFEST_PATHS = [
  ".zcode-plugin/plugin.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
];
const MANIFEST_HINT = MANIFEST_PATHS.join("、");
const MANIFEST_MAX_BYTES = 1024 * 1024;
const MAX_FILE_COUNT = 2000;
const MAX_UNCOMPRESSED_BYTES = 250 * 1024 * 1024;
const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

export class PluginPackageValidationError extends Error {
  constructor(result) {
    super(result?.errors?.[0]?.message || "插件包校验失败");
    this.name = "PluginPackageValidationError";
    this.code = "PLUGIN_PACKAGE_INVALID";
    this.details = result;
  }
}

function createResult() {
  return {
    ok: false,
    checks: [],
    errors: [],
    warnings: [],
    manifest: null,
    manifestPath: "",
    manifestText: "",
    entries: [],
    fileCount: 0,
    sha256: "",
    size: 0,
  };
}

function addCheck(result, id, label, status, detail) {
  result.checks.push({ id, label, status, detail });
}

function addError(result, code, message, fix) {
  result.errors.push({ code, message, fix });
}

function addWarning(result, code, message, fix) {
  result.warnings.push({ code, message, fix });
}

function jsonErrorDetail(error, text) {
  const message = String(error?.message || error);
  const lineColumn = message.match(/line (\d+) column (\d+)/iu);
  if (lineColumn) {
    return `第 ${lineColumn[1]} 行第 ${lineColumn[2]} 列附近语法错误`;
  }
  const position = message.match(/position (\d+)/iu);
  if (position) {
    const offset = Math.min(Number(position[1]), text.length);
    const before = text.slice(0, offset);
    const line = before.split("\n").length;
    const column = offset - before.lastIndexOf("\n");
    return `第 ${line} 行第 ${column} 列附近语法错误`;
  }
  return message;
}

function countManifestItems(value, entries, kind) {
  if (Array.isArray(value)) {
    return value.length;
  }
  if (value && typeof value === "object") {
    return Object.keys(value).length;
  }
  if (typeof value !== "string") {
    return 0;
  }
  const base = value.replace(/^\.\/+/u, "").replace(/\/+$/u, "");
  if (!base) {
    return 0;
  }
  if (kind === "skills") {
    const directories = new Set();
    for (const entry of entries) {
      const match = entry.name.match(
        new RegExp(`^${escapeRegExp(base)}/([^/]+)/SKILL\\.md$`, "iu"),
      );
      if (match) {
        directories.add(match[1]);
      }
    }
    if (directories.size > 0) {
      return directories.size;
    }
  }
  return entries.filter(
    (entry) => entry.name.startsWith(`${base}/`) && /\.(md|mjs|js|ts)$/iu.test(entry.name),
  ).length;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** 组件内容检查是 best-effort：复用已校验过的 zip，只读有限数量的文本文件。 */
async function readComponentTexts(content, specs) {
  const texts = new Map();
  if (specs.length === 0) return { texts, truncated: false };
  let zip;
  let truncated = false;
  try {
    zip = await openZip(content);
    const entries = await readEntries(zip);
    const byName = new Map(entries.map((entry) => [entry.fileName, entry]));
    let total = 0;
    for (const spec of specs) {
      if (texts.size >= COMPONENT_MAX_FILES || total >= COMPONENT_TOTAL_MAX_BYTES) {
        truncated = true;
        break;
      }
      const entry = byName.get(spec.path);
      if (!entry) continue;
      const size = Number(entry.uncompressedSize || 0);
      if (size > COMPONENT_FILE_MAX_BYTES) {
        texts.set(spec.path, { tooLarge: true, size });
        continue;
      }
      const buffer = await readEntryBuffer(zip, entry, COMPONENT_FILE_MAX_BYTES);
      total += buffer.length;
      texts.set(spec.path, { text: buffer.toString("utf8") });
    }
  } catch {
    // zip 主体已通过校验；组件读取失败不改变结论，由调用方按“未能检查”处理。
    truncated = true;
  } finally {
    zip?.close();
  }
  return { texts, truncated };
}

export function countManifestComponents(manifest, entries) {
  const mcpServers = manifest?.mcpServers;
  const ui = manifest?.ui;
  return {
    skills: countManifestItems(manifest?.skills, entries, "skills"),
    commands: countManifestItems(manifest?.commands, entries, "commands"),
    agents: countManifestItems(manifest?.agents, entries, "agents"),
    mcp: mcpServers && typeof mcpServers === "object" ? Object.keys(mcpServers).length : 0,
    ui: ui && typeof ui === "object" ? (Array.isArray(ui.surfaces) ? ui.surfaces.length : 1) : 0,
    extension: manifest?.extension ? 1 : 0,
  };
}

function openZip(buffer) {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(zip);
    });
  });
}

function readEntries(zip) {
  return new Promise((resolve, reject) => {
    const entries = [];
    zip.on("entry", (entry) => {
      entries.push(entry);
      if (entries.length > MAX_FILE_COUNT + 500) {
        zip.close();
        reject(new Error(`插件包文件数量超过 ${MAX_FILE_COUNT} 个上限`));
        return;
      }
      zip.readEntry();
    });
    zip.on("end", () => resolve(entries));
    zip.on("error", reject);
    zip.readEntry();
  });
}

function readEntryBuffer(zip, entry, maxBytes) {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error) {
        reject(error);
        return;
      }
      const chunks = [];
      let total = 0;
      let settled = false;
      const fail = (reason) => {
        if (settled) return;
        settled = true;
        stream.destroy();
        reject(reason);
      };
      stream.on("data", (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          fail(new Error(`清单文件超过 ${Math.round(maxBytes / 1024)} KB`));
          return;
        }
        chunks.push(chunk);
      });
      stream.on("end", () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks));
      });
      stream.on("error", (streamError) => fail(streamError));
    });
  });
}

/**
 * 校验 zip 的二进制内容。返回值会直接进入管理端响应，供前端展示检查项与修复建议。
 */
export async function validatePluginPackageBuffer(content, { fileName = "plugin.zip" } = {}) {
  const result = createResult();
  if (!Buffer.isBuffer(content) || content.length === 0) {
    addCheck(result, "zip", "ZIP 完整性", "fail", "内容为空");
    addError(result, "zip_empty", "插件包内容为空。", "重新选择 zip 文件后上传。");
    return result;
  }
  result.size = content.length;
  result.sha256 = createHash("sha256").update(content).digest("hex");

  let zip;
  try {
    zip = await openZip(content);
  } catch (error) {
    addCheck(result, "zip", "ZIP 完整性", "fail", error?.message || "无法读取");
    addError(
      result,
      "zip_invalid",
      `插件包不是有效的 zip：${error?.message || error}。`,
      "重新打包后上传，确认文件没有损坏。",
    );
    return result;
  }

  let rawEntries;
  try {
    rawEntries = await readEntries(zip);
  } catch (error) {
    addCheck(result, "zip", "ZIP 完整性", "fail", error?.message || "无法读取中央目录");
    addError(
      result,
      "zip_invalid",
      `无法读取 zip 目录：${error?.message || error}。`,
      "重新打包后上传。",
    );
    return result;
  } finally {
    zip.close();
  }

  const files = rawEntries.filter((entry) => !entry.fileName.endsWith("/"));
  result.fileCount = files.length;
  addCheck(
    result,
    "zip",
    "ZIP 完整性",
    "pass",
    `${fileName} · ${files.length} 个文件 · ${formatBytes(content.length)}`,
  );

  if (files.length > MAX_FILE_COUNT) {
    addCheck(result, "file_count", "文件数量", "fail", `${files.length} 个文件`);
    addError(
      result,
      "zip_too_many_files",
      `插件包包含 ${files.length} 个文件，超过 ${MAX_FILE_COUNT} 个上限。`,
      "清理构建产物后重新打包。",
    );
  }
  if (files.some((entry) => (entry.generalPurposeBitFlag & 0x1) !== 0)) {
    addCheck(result, "encryption", "加密状态", "fail", "包含加密文件");
    addError(
      result,
      "zip_encrypted",
      "插件包包含加密文件，客户端无法解压。",
      "去掉 zip 密码后重新打包。",
    );
  } else {
    addCheck(result, "encryption", "加密状态", "pass", "未加密");
  }
  const unsupported = files.find(
    (entry) => entry.compressionMethod !== 0 && entry.compressionMethod !== 8,
  );
  if (unsupported) {
    addCheck(result, "compression", "压缩方式", "fail", `方式 ${unsupported.compressionMethod}`);
    addError(
      result,
      "zip_compression_unsupported",
      `插件包使用了不支持的压缩方式 ${unsupported.compressionMethod}。`,
      "使用标准 deflate 或 store 方式重新打包。",
    );
  } else {
    addCheck(result, "compression", "压缩方式", "pass", "store / deflate");
  }
  const totalUncompressed = files.reduce(
    (sum, entry) => sum + Number(entry.uncompressedSize || 0),
    0,
  );
  if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
    addCheck(result, "uncompressed_size", "解压体积", "fail", formatBytes(totalUncompressed));
    addError(
      result,
      "zip_too_large",
      `解压后体积 ${formatBytes(totalUncompressed)}，超过 250 MB 上限。`,
      "移除构建产物、依赖或大文件后重新打包。",
    );
  } else {
    addCheck(result, "uncompressed_size", "解压体积", "pass", formatBytes(totalUncompressed));
  }
  addCheck(result, "sha256", "SHA256", "pass", `${result.sha256.slice(0, 16)}…`);

  // 按文档优先级找根清单，而不是按 zip 中央目录顺序。
  const rootManifests = [];
  for (const candidate of MANIFEST_PATHS) {
    const entry = files.find((item) => item.fileName === candidate);
    if (entry) rootManifests.push({ entry, candidate });
  }
  const nestedManifests = [];
  for (const candidate of MANIFEST_PATHS) {
    for (const entry of files) {
      if (entry.fileName.endsWith(`/${candidate}`)) {
        nestedManifests.push({
          entry,
          candidate,
          root: entry.fileName.slice(0, -`/${candidate}`.length),
        });
      }
    }
  }
  let manifestEntry = rootManifests[0]?.entry ?? null;
  let nestedRoot = "";
  if (!manifestEntry && nestedManifests.length > 0) {
    const roots = [...new Set(nestedManifests.map((item) => item.root))];
    if (roots.length > 1) {
      addCheck(result, "manifest", "插件清单", "fail", `${nestedManifests.length} 个清单文件`);
      addError(
        result,
        "manifest_ambiguous",
        "zip 中包含多个插件目录的清单。",
        "只保留一个插件目录后重新打包。",
      );
      return result;
    }
    manifestEntry = nestedManifests[0].entry;
    nestedRoot = nestedManifests[0].root;
  }
  if (!manifestEntry) {
    addCheck(result, "manifest", "插件清单", "fail", `未找到 · ${files.length} 个文件`);
    addError(
      result,
      "manifest_missing",
      `zip 根目录缺少插件清单（支持 ${MANIFEST_HINT}）。`,
      "插件包必须包含 ZCode / Claude / Codex 插件清单。如果只有标准 SKILL.md，请先封装为插件：把技能放到 skills/<name>/SKILL.md，并添加 plugin.json。",
    );
    return result;
  }
  if (nestedRoot) {
    // 与客户端 zip 安装一致：只有一层顶层目录时才自动去根。
    const segments = nestedRoot.split("/").filter(Boolean);
    const topLevelSegments = new Set(
      rawEntries.map((entry) => entry.fileName.split("/")[0]).filter(Boolean),
    );
    if (segments.length !== 1 || topLevelSegments.size !== 1) {
      addCheck(
        result,
        "manifest",
        "插件清单",
        "fail",
        `${nestedRoot}/${manifestEntry.fileName.slice(nestedRoot.length + 1)}`,
      );
      addError(
        result,
        "manifest_nested",
        `插件包无法自动定位插件根目录（顶层目录：${[...topLevelSegments].join("、")}）。`,
        "压缩包只能包含一个插件目录，或让 plugin.json 直接位于 zip 根目录。",
      );
      return result;
    }
  }
  const rootPrefix = nestedRoot ? `${nestedRoot}/` : "";
  const selectedRootCount =
    rootManifests.length > 0
      ? rootManifests.length
      : nestedManifests.filter((item) => item.root === nestedRoot).length;
  if (selectedRootCount > 1) {
    addWarning(
      result,
      "manifest_multiple",
      `插件根目录包含 ${selectedRootCount} 份清单，已按优先级使用 ${manifestEntry.fileName}。`,
      "只保留一份插件清单。",
    );
  }
  if (rootManifests.length > 0 && nestedManifests.length > 0) {
    addWarning(
      result,
      "manifest_nested_ignored",
      "插件根目录与子目录同时存在清单，已使用根目录清单。",
      "删除子目录中的多余清单。",
    );
  }
  if (Number(manifestEntry.uncompressedSize || 0) > MANIFEST_MAX_BYTES) {
    addCheck(result, "manifest", "插件清单", "fail", "超过 1 MB");
    addError(
      result,
      "manifest_too_large",
      "plugin.json 超过 1 MB，无法解析。",
      "检查是否误打包了构建产物。",
    );
    return result;
  }

  let manifestBuffer;
  try {
    zip = await openZip(content);
    const entries = await readEntries(zip);
    const freshEntry = entries.find((entry) => entry.fileName === manifestEntry.fileName);
    if (!freshEntry) {
      throw new Error("清单文件在读取过程中消失");
    }
    manifestBuffer = await readEntryBuffer(zip, freshEntry, MANIFEST_MAX_BYTES);
    if (Number(freshEntry.crc32) !== crc32(manifestBuffer)) {
      throw new Error("CRC 校验失败，文件可能已损坏");
    }
  } catch (error) {
    addCheck(result, "manifest", "插件清单", "fail", error?.message || "无法读取清单");
    addError(
      result,
      "manifest_unreadable",
      `无法读取 plugin.json：${error?.message || error}。`,
      "重新打包后上传。",
    );
    return result;
  } finally {
    zip?.close();
  }
  addCheck(result, "manifest", "插件清单", "pass", `${manifestEntry.fileName} · CRC 通过`);
  result.manifestPath = manifestEntry.fileName;
  result.manifestText = manifestBuffer.toString("utf8");
  // 组件计数使用相对插件根的路径；允许去根时保持与根目录包一致。
  result.entries = files.map((entry) => ({
    name:
      rootPrefix && entry.fileName.startsWith(rootPrefix)
        ? entry.fileName.slice(rootPrefix.length)
        : entry.fileName,
    compressedSize: Number(entry.compressedSize || 0),
    uncompressedSize: Number(entry.uncompressedSize || 0),
    method: entry.compressionMethod,
  }));

  let manifest;
  try {
    manifest = JSON.parse(result.manifestText);
  } catch (error) {
    const detail = jsonErrorDetail(error, result.manifestText);
    addCheck(result, "json", "清单 JSON", "fail", detail);
    addError(
      result,
      "manifest_json_invalid",
      `plugin.json 不是合法 JSON：${detail}。`,
      "修正 JSON 语法后重新上传。",
    );
    return result;
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    addCheck(result, "json", "清单 JSON", "fail", "顶层不是对象");
    addError(
      result,
      "manifest_json_shape",
      "plugin.json 顶层必须是 JSON 对象。",
      '使用 { "name": "...", "version": "..." } 结构。',
    );
    return result;
  }
  addCheck(result, "json", "清单 JSON", "pass", "字段结构可解析");
  result.manifest = manifest;

  const name = typeof manifest.name === "string" ? manifest.name.trim() : "";
  if (!PLUGIN_NAME_PATTERN.test(name)) {
    addCheck(result, "name", "插件 ID", "fail", name || "缺失");
    addError(
      result,
      "name_invalid",
      "插件名只允许小写字母、数字、点、下划线和连字符，且必须以字母或数字开头。",
      "修改 plugin.json 的 name 后重新打包。",
    );
  } else {
    addCheck(result, "name", "插件 ID", "pass", name);
  }

  const rawVersion = manifest.version;
  const declaredVersion = typeof rawVersion === "string" ? rawVersion.trim() : "";
  const version = declaredVersion || "0.0.0";
  // 与运行时 parsePluginManifest 一致：缺失或非字符串按 0.0.0，导入时也使用该默认值。
  manifest.version = version;
  if (!declaredVersion) {
    addCheck(result, "version", "版本号", "pass", "0.0.0（缺省）");
    if (rawVersion !== undefined && typeof rawVersion !== "string") {
      addWarning(
        result,
        "version_default_applied",
        "version 不是字符串，已按运行时默认 0.0.0 处理。",
        "如需展示版本信息，改用字符串形式的 semver。",
      );
    }
  } else if (!SEMVER_PATTERN.test(declaredVersion)) {
    addCheck(result, "version", "版本号", "warn", declaredVersion);
    addWarning(
      result,
      "version_not_semver",
      `版本号 ${declaredVersion} 不是标准 semver。`,
      "建议使用 x.y.z 格式，例如 1.0.0。",
    );
  } else {
    addCheck(result, "version", "版本号", "pass", version);
  }

  validateManifestMetaFields(result, manifest);

  if (!result.manifest?.description) {
    addWarning(
      result,
      "description_missing",
      "清单没有 description，客户端会显示默认描述。",
      "在 plugin.json 中补充 description。",
    );
  }
  if (!result.manifest?.author) {
    addWarning(
      result,
      "author_missing",
      "清单没有 author，商店会显示为未填写作者。",
      "在 plugin.json 中补充 author。",
    );
  }

  const componentErrorsBefore = result.errors.length;
  const componentWarningsBefore = result.warnings.length;
  const entryNames = rawEntries.map((entry) => entry.fileName);
  const fileNames = new Set(files.map((entry) => entry.fileName));
  const plan = buildComponentPlan(result, manifest, rootPrefix, entryNames, fileNames);
  const readResult = await readComponentTexts(content, plan.specs);
  checkComponentContent(result, plan, readResult);
  const componentErrors = result.errors.length - componentErrorsBefore;
  const componentWarnings = result.warnings.length - componentWarningsBefore;
  const components = countManifestComponents(manifest, result.entries);
  addCheck(
    result,
    "components",
    "组件结构",
    componentErrors > 0 ? "fail" : componentWarnings > 0 ? "warn" : "pass",
    `技能 ${components.skills} · 命令 ${components.commands} · 子智能体 ${components.agents} · MCP ${components.mcp}`,
  );

  result.ok = result.errors.length === 0;
  return result;
}

function formatBytes(value) {
  const size = Number(value) || 0;
  if (size >= 1024 ** 3) return `${(size / 1024 ** 3).toFixed(2)} GB`;
  if (size >= 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

export function assertValidPluginPackage(result, fileName) {
  if (!result?.ok) {
    throw new PluginPackageValidationError(
      result ?? {
        ok: false,
        checks: [],
        errors: [{ code: "zip_invalid", message: "插件包校验失败", fix: "重新选择文件后上传。" }],
        warnings: [],
        fileName,
      },
    );
  }
  return result;
}
