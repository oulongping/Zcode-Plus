/**
 * 插件包组件级校验：清单字段、组件路径与 frontmatter 检查。
 * 与 zip 二进制校验分离，避免单个文件超过仓库行数限制。
 */

export const COMPONENT_FILE_MAX_BYTES = 512 * 1024;
export const COMPONENT_TOTAL_MAX_BYTES = 8 * 1024 * 1024;
export const COMPONENT_MAX_FILES = 400;

const COMMAND_NAME_PATTERN = /^[a-z0-9][a-z0-9_:-]{0,63}$/u;
const DEPENDENCY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}(?:@[a-z0-9][a-z0-9._-]{0,127})?$/u;
const USER_CONFIG_KEYS = new Set([
  "default",
  "description",
  "required",
  "sensitive",
  "title",
  "type",
]);
const USER_CONFIG_TYPES = new Set(["string", "number", "boolean", "directory", "file"]);
const COMMAND_FRONTMATTER_KEYS = new Set([
  "description",
  "argument-hint",
  "allowed-tools",
  "model",
  "skills",
  "disable-noninteractive",
]);
const UNSUPPORTED_MANIFEST_FIELDS = ["channels", "lspServers", "outputStyles", "settings"];
const SKILL_DESCRIPTION_MAX_CHARS = 1024;
const SKILL_FILE_MAX_BYTES = COMPONENT_FILE_MAX_BYTES;

function addError(result, code, message, fix) {
  result.errors.push({ code, message, fix });
}

function addWarning(result, code, message, fix) {
  result.warnings.push({ code, message, fix });
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 组件声明既支持单个路径，也支持路径数组；非字符串项交给调用方告警。 */
function toSpecList(value) {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** 把清单里的相对路径映射到 zip 内路径；拒绝绝对路径与 `..`，避免校验越出插件根。 */
function normalizeRelativePath(value) {
  const text = String(value)
    .trim()
    .replace(/\\/gu, "/")
    .replace(/^\.\/+/u, "")
    .replace(/\/+$/u, "");
  if (!text || text.startsWith("/") || /^[A-Za-z]:\//u.test(text)) return null;
  if (text.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return text;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function stripScalar(value) {
  const text = String(value ?? "").trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    return text.slice(1, -1);
  }
  return text;
}

/** 只解析 frontmatter 的顶层标量键，足够校验 name/description；块标量按空格拼接。 */
function parseFrontmatter(text) {
  const source = String(text ?? "").replace(/^\uFEFF/u, "");
  if (!source.startsWith("---")) return { present: false, values: {}, body: source };
  const end = source.indexOf("\n---", 3);
  if (end < 0) return { present: false, values: {}, body: source };
  const lines = source.slice(3, end).split(/\r?\n/u);
  const values = {};
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/u);
    if (!match) continue;
    const [, key, raw] = match;
    let value = raw.trim();
    if (/^(?:[|>][+-]?)?$/u.test(value)) {
      const collected = [];
      while (
        index + 1 < lines.length &&
        (/^\s+/u.test(lines[index + 1]) || !lines[index + 1].trim())
      ) {
        index += 1;
        collected.push(lines[index].trim());
      }
      value = collected.join(" ").trim();
    }
    values[key] = stripScalar(value);
  }
  return { present: true, values, body: source.slice(end + 4) };
}

function listSkillEntries(fileNames, root) {
  const pattern = new RegExp(`^${escapeRegExp(root)}/([^/]+)/SKILL\\.md$`, "u");
  return [...fileNames].filter((name) => pattern.test(name)).sort();
}

function listMarkdownEntries(fileNames, root) {
  const pattern = new RegExp(`^${escapeRegExp(root)}/([^/]+)\\.md$`, "u");
  return [...fileNames].filter((name) => pattern.test(name)).sort();
}

/** 清单字段按运行时 strict schema 校验，避免上传通过后 manifest 在客户端解析失败。 */
export function validateManifestMetaFields(result, manifest) {
  if (manifest.userConfig !== undefined) {
    if (!isRecord(manifest.userConfig)) {
      addError(
        result,
        "user_config_invalid",
        "userConfig 必须是对象。",
        "按文档使用 { 键: { type, title, ... } } 结构。",
      );
    } else {
      for (const [key, option] of Object.entries(manifest.userConfig)) {
        const label = `userConfig.${key}`;
        if (!isRecord(option)) {
          addError(result, "user_config_invalid", `${label} 必须是对象。`, "按文档修正该配置项。");
          continue;
        }
        const unknownKeys = Object.keys(option).filter(
          (optionKey) => !USER_CONFIG_KEYS.has(optionKey),
        );
        if (unknownKeys.length > 0) {
          addError(
            result,
            "user_config_invalid",
            `${label} 包含运行时不认识的字段：${unknownKeys.join("、")}。`,
            `只保留 ${[...USER_CONFIG_KEYS].join(" / ")}。`,
          );
        }
        if (option.type !== undefined && !USER_CONFIG_TYPES.has(option.type)) {
          addError(
            result,
            "user_config_invalid",
            `${label}.type 不支持：${String(option.type)}。`,
            "使用 string / number / boolean / directory / file。",
          );
        }
        for (const booleanKey of ["required", "sensitive"]) {
          if (option[booleanKey] !== undefined && typeof option[booleanKey] !== "boolean") {
            addError(
              result,
              "user_config_invalid",
              `${label}.${booleanKey} 必须是布尔值。`,
              "修正后重新打包。",
            );
          }
        }
        for (const stringKey of ["title", "description"]) {
          if (option[stringKey] !== undefined && typeof option[stringKey] !== "string") {
            addError(
              result,
              "user_config_invalid",
              `${label}.${stringKey} 必须是字符串。`,
              "修正后重新打包。",
            );
          }
        }
        if (
          option.default !== undefined &&
          !["string", "number", "boolean"].includes(typeof option.default)
        ) {
          addError(
            result,
            "user_config_invalid",
            `${label}.default 只能是字符串、数字或布尔值。`,
            "修正默认值类型后重新打包。",
          );
        }
        if (option.required === true && option.default === undefined) {
          addWarning(
            result,
            "user_config_required_without_default",
            `${label} 必填但没有默认值，用户未配置时插件会提示缺少配置。`,
            "补充 default，或在插件说明中要求先完成配置。",
          );
        }
      }
    }
  }

  if (manifest.dependencies !== undefined) {
    const dependencies = manifest.dependencies;
    const valid =
      Array.isArray(dependencies) &&
      dependencies.every(
        (item) => typeof item === "string" && DEPENDENCY_PATTERN.test(item.trim()),
      );
    if (!valid) {
      addWarning(
        result,
        "dependencies_invalid",
        "dependencies 需要是 name 或 name@market 形式的字符串数组。",
        "按文档修正 dependencies 后重新打包。",
      );
    }
  }

  const unsupportedFields = UNSUPPORTED_MANIFEST_FIELDS.filter(
    (key) => manifest[key] !== undefined,
  );
  if (unsupportedFields.length > 0) {
    addWarning(
      result,
      "manifest_field_unsupported",
      `清单包含当前运行时仅登记、不执行的字段：${unsupportedFields.join("、")}。`,
      "确认这些字段不会影响插件的预期行为。",
    );
  }
}

/** 根据清单与标准目录收集需要检查的组件文件；路径问题在这里一次性告警。 */
export function buildComponentPlan(result, manifest, rootPrefix, entryNames, fileNames) {
  const plan = {
    specs: [],
    skillRoots: [],
    commandRoots: [],
    agentRoots: [],
    inlineHooks: [],
    inlineMcp: [],
  };
  const full = (relative) => `${rootPrefix}${relative}`;
  const hasDirectory = (path) => entryNames.some((name) => name.startsWith(`${path}/`));
  const addSpec = (path, kind) => {
    if (!plan.specs.some((item) => item.path === path)) plan.specs.push({ path, kind });
  };
  const resolvePath = (value, kind) => {
    if (isRecord(value)) return null;
    if (typeof value !== "string") {
      addWarning(
        result,
        "component_path_invalid",
        `清单声明的 ${kind} 路径不是字符串。`,
        "改为路径字符串后重新打包。",
      );
      return null;
    }
    const relative = normalizeRelativePath(value);
    if (!relative) {
      addWarning(
        result,
        "component_path_invalid",
        `清单声明的 ${kind} 路径越出插件根目录：${value}。`,
        "改用插件目录内的相对路径。",
      );
      return null;
    }
    return full(relative);
  };
  const addDirectory = (value, kind, roots) => {
    for (const item of toSpecList(value)) {
      const path = resolvePath(item, kind);
      if (!path) continue;
      if (!hasDirectory(path)) {
        addWarning(
          result,
          "component_path_missing",
          `清单声明的 ${kind} 目录不存在：${item}。`,
          "补充目录或移除声明后重新打包。",
        );
        continue;
      }
      if (!roots.includes(path)) roots.push(path);
    }
  };
  const addFile = (value, kind) => {
    for (const item of toSpecList(value)) {
      const path = resolvePath(item, kind);
      if (!path) continue;
      if (!fileNames.has(path)) {
        addError(
          result,
          kind === "hooks" ? "hook_file_missing" : "mcp_file_missing",
          `清单声明的 ${kind} 文件不存在：${item}。`,
          "补充文件或移除声明后重新打包。",
        );
        continue;
      }
      addSpec(path, kind);
    }
  };

  const standardSkillRoot = full("skills");
  if (hasDirectory(standardSkillRoot)) plan.skillRoots.push(standardSkillRoot);
  addDirectory(manifest.skills, "skills", plan.skillRoots);

  const standardCommandRoot = full("commands");
  if (hasDirectory(standardCommandRoot)) plan.commandRoots.push(standardCommandRoot);
  addDirectory(manifest.commands, "commands", plan.commandRoots);

  const standardAgentRoot = full("agents");
  if (hasDirectory(standardAgentRoot)) plan.agentRoots.push(standardAgentRoot);
  addDirectory(manifest.agents, "agents", plan.agentRoots);

  const standardHooksFile = full("hooks/hooks.json");
  if (fileNames.has(standardHooksFile)) addSpec(standardHooksFile, "hooks");
  for (const item of toSpecList(manifest.hooks)) {
    if (typeof item === "string") addFile(item, "hooks");
    else if (isRecord(item)) plan.inlineHooks.push(item);
    else {
      addWarning(
        result,
        "hook_invalid",
        "manifest 的 hooks 需为文件路径或对象。",
        "按 Hooks 文档修正后重新打包。",
      );
    }
  }

  const standardMcpFile = full(".mcp.json");
  if (fileNames.has(standardMcpFile)) addSpec(standardMcpFile, "mcp");
  for (const item of toSpecList(manifest.mcpServers)) {
    if (typeof item === "string") addFile(item, "mcp");
    else if (isRecord(item)) plan.inlineMcp.push(item);
    else {
      addWarning(
        result,
        "mcp_invalid",
        "manifest 的 mcpServers 需为文件路径或对象。",
        "按 MCP 文档修正后重新打包。",
      );
    }
  }

  for (const root of plan.skillRoots) {
    const files = listSkillEntries(fileNames, root);
    if (files.length === 0) {
      addWarning(
        result,
        "skill_entry_missing",
        `${root}/ 下没有 <名>/SKILL.md。`,
        "补充 SKILL.md 或移除该技能目录。",
      );
    }
    for (const path of files) addSpec(path, "skill");
  }
  for (const root of plan.commandRoots) {
    for (const path of listMarkdownEntries(fileNames, root)) addSpec(path, "command");
  }
  for (const root of plan.agentRoots) {
    for (const path of listMarkdownEntries(fileNames, root)) addSpec(path, "agent");
  }
  return plan;
}

function checkSkillFile(result, path, text) {
  const frontmatter = parseFrontmatter(text);
  if (!frontmatter.present) {
    addWarning(
      result,
      "skill_frontmatter_missing",
      `${path} 缺少 YAML frontmatter（name/description）。`,
      "在 SKILL.md 顶部补充 frontmatter。",
    );
    return;
  }
  if (!frontmatter.values.name) {
    addWarning(
      result,
      "skill_name_missing",
      `${path} 的 frontmatter 缺少 name。`,
      "补充 name 后重新打包。",
    );
  }
  const description = frontmatter.values.description ?? "";
  if (!description) {
    addWarning(
      result,
      "skill_description_missing",
      `${path} 的 frontmatter 缺少 description。`,
      "补充触发说明后重新打包。",
    );
  } else if (description.length > SKILL_DESCRIPTION_MAX_CHARS) {
    addWarning(
      result,
      "skill_description_too_long",
      `${path} 的 description 超过 ${SKILL_DESCRIPTION_MAX_CHARS} 字符。`,
      "精简 description 后重新打包。",
    );
  }
}

function checkCommandFile(result, path, text) {
  const fileName = path.split("/").pop() ?? "";
  const baseName = fileName.replace(/\.md$/u, "");
  if (!COMMAND_NAME_PATTERN.test(baseName)) {
    addWarning(
      result,
      "command_name_invalid",
      `${path} 的命令名不匹配 ${COMMAND_NAME_PATTERN}。`,
      "重命名命令文件后重新打包。",
    );
  }
  const frontmatter = parseFrontmatter(text);
  const unknownKeys = Object.keys(frontmatter.values).filter(
    (key) => !COMMAND_FRONTMATTER_KEYS.has(key),
  );
  if (unknownKeys.length > 0) {
    addWarning(
      result,
      "command_frontmatter_unknown",
      `${path} 的 frontmatter 包含运行时不认识的字段：${unknownKeys.join("、")}。`,
      "移除这些字段或确认运行时行为。",
    );
  }
  if (!frontmatter.values.description && !frontmatter.body.trim()) {
    addWarning(
      result,
      "command_description_missing",
      `${path} 既没有 description，正文也为空。`,
      "补充命令说明或正文。",
    );
  }
}

function checkAgentFile(result, path, text) {
  const frontmatter = parseFrontmatter(text);
  if (!frontmatter.present) {
    addWarning(
      result,
      "agent_frontmatter_missing",
      `${path} 缺少 YAML frontmatter（name/description）。`,
      "在文件顶部补充 frontmatter。",
    );
    return;
  }
  if (!frontmatter.values.name) {
    addWarning(
      result,
      "agent_name_missing",
      `${path} 的 frontmatter 缺少 name。`,
      "补充 name 后重新打包。",
    );
  }
  if (!frontmatter.values.description) {
    addWarning(
      result,
      "agent_description_missing",
      `${path} 的 frontmatter 缺少 description。`,
      "补充 description 后重新打包。",
    );
  }
}

function checkHooksObject(result, label, hooks) {
  if (!isRecord(hooks)) {
    addError(result, "hook_invalid", `${label} 必须是对象。`, "按 Hooks 文档修正 hooks 结构。");
    return;
  }
  for (const [event, configs] of Object.entries(hooks)) {
    if (!Array.isArray(configs)) {
      addError(
        result,
        "hook_invalid",
        `${label} 的事件 ${event} 必须是数组。`,
        "按 Hooks 文档修正事件配置。",
      );
    }
  }
}

function checkHooksFile(result, path, text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    addError(
      result,
      "hook_invalid",
      `${path} 不是合法 JSON：${error.message}。`,
      "修正 hooks JSON 后重新打包。",
    );
    return;
  }
  if (!isRecord(parsed)) {
    addError(result, "hook_invalid", `${path} 顶层必须是对象。`, "按 Hooks 文档修正 hooks 文件。");
    return;
  }
  checkHooksObject(result, `${path} 的 hooks`, parsed.hooks);
}

function checkMcpObject(result, label, value) {
  if (!isRecord(value)) {
    addError(result, "mcp_invalid", `${label} 必须是对象。`, "按 MCP 配置格式修正。");
    return;
  }
  const servers = isRecord(value.mcpServers) ? value.mcpServers : value;
  if (!isRecord(servers)) {
    addError(result, "mcp_invalid", `${label} 的 mcpServers 必须是对象。`, "按 MCP 配置格式修正。");
    return;
  }
  for (const [name, config] of Object.entries(servers)) {
    if (!isRecord(config)) {
      addWarning(
        result,
        "mcp_server_invalid",
        `${label} 的服务器 ${name} 不是对象。`,
        "按 MCP 配置格式修正。",
      );
    }
  }
}

function checkMcpFile(result, path, text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    addError(
      result,
      "mcp_invalid",
      `${path} 不是合法 JSON：${error.message}。`,
      "修正 MCP JSON 后重新打包。",
    );
    return;
  }
  checkMcpObject(result, path, parsed);
}

export function checkComponentContent(result, plan, { texts, truncated }) {
  if (truncated) {
    addWarning(
      result,
      "component_scan_truncated",
      "组件文件较多，只检查了部分文件。",
      "精简组件文件后重新打包。",
    );
  }
  for (const spec of plan.specs) {
    const value = texts.get(spec.path);
    if (!value) continue;
    if (value.tooLarge) {
      addWarning(
        result,
        "component_file_too_large",
        `${spec.path} 超过 ${Math.round(SKILL_FILE_MAX_BYTES / 1024)} KB，未做内容检查。`,
        "拆分或移除大文件后重新打包。",
      );
      continue;
    }
    if (spec.kind === "skill") checkSkillFile(result, spec.path, value.text);
    else if (spec.kind === "command") checkCommandFile(result, spec.path, value.text);
    else if (spec.kind === "agent") checkAgentFile(result, spec.path, value.text);
    else if (spec.kind === "hooks") checkHooksFile(result, spec.path, value.text);
    else if (spec.kind === "mcp") checkMcpFile(result, spec.path, value.text);
  }
  for (const [index, hooks] of plan.inlineHooks.entries()) {
    checkHooksObject(result, `plugin.json 的 hooks[${index}]`, hooks);
  }
  for (const [index, mcp] of plan.inlineMcp.entries()) {
    checkMcpObject(result, `plugin.json 的 mcpServers[${index}]`, mcp);
  }
}
