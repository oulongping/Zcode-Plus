/* eslint-disable max-lines -- 页面渲染、平台推断与表单结构集中在一个无构建页面模块，便于对照维护。 */
/** 管理端客户端安装包页面：发布概览、平台覆盖、安装包库与配置抽屉。 */
import {
  badge,
  escapeAttr,
  escapeHtml,
  formatDateTime,
  formatNumber,
  icon,
  pageHead,
  renderCsrfField,
} from "./admin-ui/components.mjs";
import { renderAdminLayout } from "./admin-layout.mjs";
import {
  isAutoUpdatePackageKeyValid,
  resolveClientUpdateDownload,
} from "./client-update-config.mjs";
import { normalizeClientPackageObjectKey } from "./client-packages.mjs";

const PLATFORM_META = [
  {
    suffix: "DARWIN_ARM64",
    platform: "darwin-arm64",
    os: "macos",
    name: "macOS",
    arch: "Apple 芯片",
    short: "macOS arm64",
    icon: "apple",
  },
  {
    suffix: "DARWIN_X64",
    platform: "darwin-x64",
    os: "macos",
    name: "macOS",
    arch: "Intel",
    short: "macOS x64",
    icon: "apple",
  },
  {
    suffix: "WIN32_X64",
    platform: "win32-x64",
    os: "windows",
    name: "Windows",
    arch: "x64",
    short: "Windows x64",
    icon: "windows",
  },
  {
    suffix: "WIN32_ARM64",
    platform: "win32-arm64",
    os: "windows",
    name: "Windows",
    arch: "ARM64",
    short: "Windows ARM64",
    icon: "windows",
  },
  {
    suffix: "LINUX_X64",
    platform: "linux-x64",
    os: "linux",
    name: "Linux",
    arch: "x64",
    short: "Linux x64",
    icon: "linux",
  },
  {
    suffix: "LINUX_ARM64",
    platform: "linux-arm64",
    os: "linux",
    name: "Linux",
    arch: "ARM64",
    short: "Linux ARM64",
    icon: "linux",
  },
];

const PACKAGE_ACCEPT = ".dmg,.exe,.msi,.pkg,.appimage,.AppImage,.deb,.rpm,.zip,.tgz,.tar.gz";

function layout(options, content) {
  return renderAdminLayout({ ...options, content });
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function formatShortDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatBytes(value) {
  const size = Number(value ?? 0);
  if (size >= 1024 * 1024 * 1024) {
    const gb = size / 1024 / 1024 / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(2)} GB`;
  }
  if (size >= 1024 * 1024) {
    const mb = size / 1024 / 1024;
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${size} B`;
}

function httpUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? text : "";
  } catch {
    return "";
  }
}

function shortUrl(value) {
  const text = String(value ?? "");
  try {
    const url = new URL(text);
    return `${url.host}${url.pathname}`;
  } catch {
    return text;
  }
}

/** 仅用于展示、筛选与回退提示；不写回配置，也不影响客户端解析。 */
function inferPackagePlatform(fileName) {
  const name = String(fileName ?? "").toLowerCase();
  const arch = /arm64|aarch64/u.test(name)
    ? "arm64"
    : /x86_64|x86-64|amd64|x64|intel|ia32/u.test(name)
      ? "x64"
      : "";
  if (/\.(dmg|pkg)$/u.test(name)) {
    return {
      os: "macos",
      arch,
      label: arch === "arm64" ? "macOS · Apple 芯片" : arch === "x64" ? "macOS · Intel" : "macOS",
    };
  }
  if (/\.(exe|msi)$/u.test(name)) {
    return {
      os: "windows",
      arch,
      label: arch === "arm64" ? "Windows · ARM64" : arch === "x64" ? "Windows · x64" : "Windows",
    };
  }
  if (/\.(appimage|deb|rpm)$/u.test(name)) {
    return {
      os: "linux",
      arch,
      label: arch === "arm64" ? "Linux · ARM64" : arch === "x64" ? "Linux · x64" : "Linux",
    };
  }
  if (/\.(zip|tgz|tar\.gz)$/u.test(name)) {
    return { os: "other", arch, label: "通用 / 其他" };
  }
  return { os: "other", arch: "", label: "其他" };
}

function packageExtension(fileName) {
  const name = String(fileName ?? "").toLowerCase();
  if (name.endsWith(".tar.gz")) return "TGZ";
  const match = name.match(/\.([a-z0-9]+)$/u);
  const ext = match ? match[1].toUpperCase() : "FILE";
  return ext === "APPIMAGE" ? "APP" : ext;
}

function packageExtensionClass(fileName) {
  const name = String(fileName ?? "").toLowerCase();
  if (/\.(dmg|pkg)$/u.test(name)) return "ext-mac";
  if (/\.(exe|msi)$/u.test(name)) return "ext-win";
  if (name.endsWith(".appimage")) return "ext-app";
  if (/\.(deb|rpm)$/u.test(name)) return "ext-deb";
  return "ext-other";
}

function optionSelect({ name, id, selected, emptyLabel, packages, label, filter }) {
  const candidates = filter ? packages.filter(filter) : packages;
  const missing =
    selected && !candidates.some((item) => item.objectKey === selected)
      ? `<option value="${escapeAttr(selected)}" selected>${escapeHtml(selected.split("/").pop())}（列表中不存在）</option>`
      : "";
  const options = candidates
    .map(
      (item) =>
        `<option value="${escapeAttr(item.objectKey)}"${item.objectKey === selected ? " selected" : ""}>${escapeHtml(item.fileName)} · ${escapeHtml(formatBytes(item.size))}</option>`,
    )
    .join("");
  return `<div class="select-wrap"><select class="select" id="${escapeAttr(id)}" name="${escapeAttr(name)}" aria-label="${escapeAttr(label)}"><option value="">${escapeHtml(emptyLabel)}</option>${missing}${options}</select>${icon("chevronDown", 13)}</div>`;
}

function renderPlatformCell(state, canManage) {
  const source = platformSource(state);
  const warn = state.issue;
  const fileLabel = state.missing
    ? "引用已失效"
    : state.source === "none"
      ? "未配置下载地址"
      : state.file
        ? state.file.fileName
        : shortUrl(state.downloadUrl);
  const attrs = warn
    ? canManage
      ? `data-client-config-fix="${escapeAttr(state.suffix)}"`
      : ""
    : `data-copy="${escapeAttr(state.downloadUrl || state.file?.url || "")}" data-client-platform-url="${escapeAttr(state.downloadUrl || state.file?.url || "")}"`;
  const tag = warn && !canManage ? "div" : "button";
  const typeAttr = tag === "button" ? ' type="button"' : "";
  const title = warn
    ? canManage
      ? "点击定位到该平台的发布配置"
      : "该平台下载配置需要修复"
    : "复制下载链接";
  return `<${tag} class="client-platform${warn ? " warn" : ""}"${typeAttr} ${attrs} title="${escapeAttr(title)}">
    <span class="client-platform-ico">${icon(state.icon, 14)}</span>
    <span class="client-platform-main">
      <span class="client-platform-name">${escapeHtml(state.name)}<span class="client-platform-arch">${escapeHtml(state.arch)}</span><span class="client-src ${source.tone}">${escapeHtml(source.text)}</span></span>
      <span class="client-platform-file">${escapeHtml(fileLabel)}</span>
    </span>
    <span class="client-platform-action">${icon(warn ? "alert" : "copy", 13)}</span>
  </${tag}>`;
}

function platformSource(state) {
  if (state.missing) return { text: "失效", tone: "danger" };
  if (state.source === "none") return { text: "未配置", tone: "danger" };
  if (state.mismatch) return { text: "回退", tone: "warning" };
  if (state.source === "platform-url") return { text: "平台 URL", tone: "info" };
  if (state.source === "generic-url") return { text: "通用 URL", tone: "generic" };
  if (state.source === "platform-package") return { text: "专属", tone: "info" };
  return { text: "回退", tone: "generic" };
}

function renderRowUsage(usages) {
  if (!usages.length) return '<span class="client-unused">未使用</span>';
  return usages
    .map(
      (usage) =>
        `<span class="client-use${usage.tone ? ` ${usage.tone}` : ""}">${escapeHtml(usage.label)}</span>`,
    )
    .join("");
}

export function renderClientPackagesPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  packages = [],
  packageError = "",
  canManage,
  storageConfigured,
  latestVersion,
  envEntries = [],
  clientUpdate = {},
  packageMaxBytes,
  origin = "",
}) {
  const envValues = new Map(envEntries.map((entry) => [entry.name, entry.value || ""]));
  const envVersion = envValues.get("LOCAL_ACCOUNT_CLIENT_LATEST_VERSION") || "";
  const envGenericKey =
    normalizeClientPackageObjectKey(envValues.get("LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY")) ?? "";
  const envDownloadUrl = httpUrl(envValues.get("LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL"));
  const env = Object.fromEntries(envEntries.map((entry) => [entry.name, entry.value || ""]));
  const packageByKey = new Map(packages.map((item) => [item.objectKey, item]));
  const uploadedKeys = new Set(packages.map((item) => item.objectKey));
  const storageReadable = Boolean(storageConfigured) && !packageError;
  const totalSize = packages.reduce((sum, item) => sum + Number(item.size ?? 0), 0);

  const overrideGenericKey = normalizeClientPackageObjectKey(clientUpdate.packageKey) ?? "";
  const effectiveGenericKey = overrideGenericKey || envGenericKey;
  const genericFile = effectiveGenericKey ? packageByKey.get(effectiveGenericKey) : null;
  const genericPlatform = genericFile ? inferPackagePlatform(genericFile.fileName) : null;
  const genericUrl = httpUrl(clientUpdate.downloadUrl) || envDownloadUrl;

  const platformStates = PLATFORM_META.map((meta) => {
    const download = resolveClientUpdateDownload({
      env,
      overrides: clientUpdate,
      platform: meta.platform,
      origin,
    });
    const file = download.packageKey ? (packageByKey.get(download.packageKey) ?? null) : null;
    const inferred = file ? inferPackagePlatform(file.fileName) : null;
    const missing = Boolean(download.packageKey) && storageReadable && !file;
    const mismatch =
      download.source === "generic-package" && Boolean(inferred?.os) && inferred.os !== meta.os;
    const downloadUrl = missing ? "" : download.downloadUrl || file?.url || "";
    return {
      ...meta,
      ...download,
      file,
      inferred,
      missing,
      mismatch,
      downloadUrl,
      issue: missing || mismatch || download.source === "none" || !downloadUrl,
    };
  });

  const referencedOverrideKeys = [
    overrideGenericKey,
    ...Object.values(clientUpdate.platformPackageKeys ?? {}).filter(Boolean),
    ...Object.values(clientUpdate.autoUpdatePackageKeys ?? {}).filter(Boolean),
  ].filter(Boolean);
  const missingOverrideKeys = storageReadable
    ? [...new Set(referencedOverrideKeys)].filter((key) => !uploadedKeys.has(key))
    : [];

  const hasUpdateOverrides = Boolean(
    String(clientUpdate.latestVersion ?? "").trim() ||
    String(clientUpdate.packageKey ?? "").trim() ||
    String(clientUpdate.downloadUrl ?? "").trim() ||
    Object.keys(clientUpdate.platformPackageKeys ?? {}).length > 0 ||
    Object.keys(clientUpdate.platformDownloadUrls ?? {}).length > 0 ||
    Object.keys(clientUpdate.autoUpdatePackageKeys ?? {}).length > 0 ||
    String(clientUpdate.releaseNotes ?? "").trim(),
  );
  const hasEnvConfig = envEntries.some((entry) => String(entry.value ?? "").trim());
  const configSource = hasUpdateOverrides
    ? { text: "管理端覆盖", tone: "info" }
    : hasEnvConfig
      ? { text: "环境变量", tone: "outline" }
      : { text: "未配置", tone: "danger" };

  const hasAnyDownload = platformStates.some((state) => Boolean(state.downloadUrl) && !state.issue);
  const liveState = packageError
    ? { text: "列表异常", tone: "danger" }
    : !storageConfigured
      ? { text: "存储未配置", tone: "danger" }
      : !latestVersion
        ? { text: "未配置版本", tone: "danger" }
        : hasAnyDownload
          ? { text: "已生效", tone: "success" }
          : { text: "待配置下载", tone: "warning" };

  const platformCounts = {
    all: packages.length,
    macos: packages.filter((item) => inferPackagePlatform(item.fileName).os === "macos").length,
    windows: packages.filter((item) => inferPackagePlatform(item.fileName).os === "windows").length,
    linux: packages.filter((item) => inferPackagePlatform(item.fileName).os === "linux").length,
  };
  const dedicatedCount = platformStates.filter(
    (state) => state.source === "platform-package" && !state.issue,
  ).length;
  const fallbackCount = platformStates.filter((state) => state.source === "generic-package").length;
  const summary = genericUrl
    ? "使用通用 URL"
    : fallbackCount
      ? `${dedicatedCount} 个专属 · ${fallbackCount} 个回退`
      : "全部平台专属";

  const genericText = !effectiveGenericKey
    ? "未配置"
    : genericFile
      ? `${genericFile.fileName} · ${formatBytes(genericFile.size)}`
      : storageReadable
        ? `引用已失效：${effectiveGenericKey.split("/").pop()}`
        : `${effectiveGenericKey.split("/").pop()}（无法校验）`;
  const genericDanger = Boolean(effectiveGenericKey && !genericFile && storageReadable);
  const storageText = packageError
    ? "读取失败"
    : !storageConfigured
      ? "未配置"
      : `已连接 · ${formatNumber(packages.length)} 个包 / ${formatBytes(totalSize)}`;

  const issues = [];
  if (packageError) {
    issues.push({
      tone: "danger",
      title: "安装包列表读取失败",
      desc: packageError,
      action: { kind: "refresh", label: "重试" },
    });
  } else if (!storageConfigured) {
    issues.push({
      tone: "danger",
      title: "对象存储未配置",
      desc: "无法上传或校验安装包；如已配置外部下载 URL，客户端仍可更新。",
    });
  }
  if (!latestVersion) {
    issues.push({
      tone: "danger",
      title: "未配置最新版本",
      desc: "客户端不会收到更新配置，请填写 semver 版本后保存。",
      action: { kind: "config", label: "去配置" },
    });
  }
  if (missingOverrideKeys.length) {
    issues.push({
      tone: "danger",
      title: "配置引用的安装包已不存在",
      desc: `${missingOverrideKeys.join("、")} 不在安装包列表中，请重新选择或先上传。`,
      action: { kind: "missing", label: "去修复", suffix: firstMissingSuffix(platformStates) },
    });
  }
  const mismatchedStates = platformStates.filter((state) => state.mismatch);
  if (mismatchedStates.length) {
    const fallbackLabel = genericFile
      ? `${genericFile.fileName}（${genericPlatform?.label ?? "通用"}）`
      : "通用安装包";
    issues.push({
      tone: "warning",
      title: `${mismatchedStates.length} 个平台回退到不匹配的安装包`,
      desc: `${mismatchedStates.map((state) => state.short).join("、")} 尚未配置专属包，将下载 ${fallbackLabel}，客户端可能无法安装。`,
      action: {
        kind: "fix",
        label: "补全配置",
        suffix: mismatchedStates[0].suffix,
      },
    });
  }
  const unavailable = platformStates.filter(
    (state) => !state.missing && !state.mismatch && state.source === "none",
  );
  if (unavailable.length) {
    issues.push({
      tone: "danger",
      title: `${unavailable.length} 个平台没有可用下载地址`,
      desc: `${unavailable.map((state) => state.short).join("、")} 未配置安装包或下载 URL。`,
      action: { kind: "fix", label: "去配置", suffix: unavailable[0].suffix },
    });
  }

  const issueHtml = issues.length
    ? issues
        .map(
          (issue) => `<div class="client-issue ${issue.tone}">
            ${icon("alert", 13)}
            <span class="client-issue-text"><strong>${escapeHtml(issue.title)}</strong><span>${escapeHtml(issue.desc)}</span></span>
            ${renderIssueAction(issue.action, canManage)}
          </div>`,
        )
        .join("")
    : `<div class="client-issue ok">${icon("checkCircle", 13)}<span class="client-issue-text"><strong>所有平台均已配置可用的下载地址</strong><span>当前发布可以直接投入使用。</span></span></div>`;

  const platformCells = platformStates
    .map((state) => renderPlatformCell(state, canManage))
    .join("");

  const releaseCard = `<section class="card client-release" aria-label="当前发布">
    <div class="client-release-main">
      <div class="client-release-head">
        <div>
          <div class="client-kicker">当前发布版本</div>
          <div class="client-version${latestVersion ? "" : " empty"}">${escapeHtml(latestVersion || "未配置")}</div>
        </div>
        <div class="client-release-badges">
          <span class="client-live ${liveState.tone}"><i></i>${escapeHtml(liveState.text)}</span>
          ${badge(configSource.text, configSource.tone)}
        </div>
      </div>
      <p class="client-release-desc">客户端启动 5 秒后读取 <code>/api/v1/client/configs</code>，此后每 4 小时检查一次。</p>
      <dl class="client-release-facts">
        <div><dt>通用安装包</dt><dd class="mono${genericDanger ? " text-danger" : ""}" title="${escapeAttr(genericText)}">${escapeHtml(genericText)}</dd></div>
        <div><dt>通用下载地址</dt><dd>${genericUrl ? escapeHtml(shortUrl(genericUrl)) : '未配置<span class="subtle"> · 使用安装包代理地址</span>'}</dd></div>
        <div><dt>对象存储</dt><dd><span class="client-dot ${packageError || !storageConfigured ? "bad" : "ok"}"></span>${escapeHtml(storageText)}</dd></div>
        <div><dt>单包上限</dt><dd>${escapeHtml(formatBytes(packageMaxBytes))}</dd></div>
      </dl>
      <div class="client-release-actions">
        ${
          canManage
            ? `<a class="btn primary" href="#client-config-source" data-client-config-open>${icon("sliders", 14)}编辑发布配置</a>`
            : ""
        }
        <button class="btn" type="button" data-client-copy-all>${icon("copy", 14)}复制全部链接</button>
      </div>
    </div>
    <div class="client-release-side">
      <div class="client-side-head">
        <div><h3>平台覆盖</h3><p>点击任一平台可复制其下载链接</p></div>
        <span class="badge outline">${escapeHtml(summary)}</span>
      </div>
      <div class="client-platform-grid">${platformCells}</div>
      ${issueHtml}
    </div>
  </section>`;

  const envCard = `<details class="card client-env-card">
    <summary>环境变量兜底<span class="badge">${formatNumber(envEntries.length)} 项</span>${icon("chevronDown", 13)}</summary>
    <div class="client-env-list">${
      envEntries.length
        ? envEntries
            .map(
              (entry) =>
                `<div class="client-env-row" title="${escapeAttr(`${entry.name}=${entry.value || ""}`)}"><span>${escapeHtml(entry.name)}</span><span>${escapeHtml(entry.value || "未配置")}</span></div>`,
            )
            .join("")
        : '<div class="client-env-empty">未配置环境变量兜底。</div>'
    }</div>
  </details>`;

  const priorityCounts = {
    platformUrl: platformStates.filter((state) => state.source === "platform-url").length,
    genericUrl: platformStates.filter((state) => state.source === "generic-url").length,
    platformPackage: platformStates.filter((state) => state.source === "platform-package").length,
    genericPackage: platformStates.filter((state) => state.source === "generic-package").length,
  };
  const priorityItems = [
    ["平台专属下载地址", priorityCounts.platformUrl],
    ["通用下载地址", priorityCounts.genericUrl],
    ["平台专属安装包", priorityCounts.platformPackage],
    ["通用安装包", priorityCounts.genericPackage],
  ];
  const priorityHtml = priorityItems
    .map(
      ([label, count], index) => `<li class="${count ? "hit" : ""}">
        <span class="client-priority-index">${index + 1}</span>
        <div><div class="client-priority-label">${escapeHtml(label)}</div><div class="client-priority-value">${count ? `${formatNumber(count)} 个平台命中` : "当前未命中"}</div></div>
      </li>`,
    )
    .join("");

  const side = `<aside class="client-side">
    <section class="card">
      <div class="card-head"><div><h2 class="card-title">下载地址生效顺序</h2><p class="card-desc">自上而下，命中即停止。</p></div></div>
      <div class="card-body">
        <ol class="client-priority">${priorityHtml}</ol>
        <p class="client-side-note">每一步都先取管理端覆盖，再回退环境变量；四步都未命中时客户端不会收到下载地址。</p>
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h2 class="card-title">客户端读取</h2>${badge("自动", "success", true)}</div>
      <div class="card-body client-read-list">
        <div><span>接口</span><code>GET /api/v1/client/configs</code></div>
        <div><span>首次</span><strong>启动后 5 秒</strong></div>
        <div><span>轮询</span><strong>每 4 小时</strong></div>
        <div><span>生效</span><strong>保存后立即</strong></div>
      </div>
    </section>
    ${envCard}
  </aside>`;

  const packageRows = packages
    .slice()
    .sort((left, right) => new Date(right.updatedAt) - new Date(left.updatedAt))
    .map((item) => {
      const inferred = inferPackagePlatform(item.fileName);
      const usageMap = new Map();
      platformStates.forEach((state) => {
        if (state.source === "platform-package" && state.packageKey === item.objectKey) {
          usageMap.set(state.short, "");
        }
        if (state.source === "generic-package" && state.packageKey === item.objectKey) {
          usageMap.set("通用", "info");
        }
      });
      const usages = [...usageMap.entries()]
        .sort(([left], [right]) => (left === "通用" ? -1 : right === "通用" ? 1 : 0))
        .map(([label, tone]) => ({ label, tone }));
      const ext = packageExtension(item.fileName);
      const isGeneric = effectiveGenericKey === item.objectKey;
      const deleteDescription = usages.length
        ? `将删除 ${item.objectKey}；该安装包正在被 ${usages.map((usage) => usage.label).join("、")} 使用，删除后这些下载会失效。`
        : `将删除 ${item.objectKey}；仍指向该对象的客户端更新链接会失效。`;
      return `<tr data-client-package-row data-platform="${escapeAttr(inferred.os)}" data-used="${usages.length ? "true" : "false"}" data-search="${escapeAttr(`${item.fileName} ${item.objectKey}`.toLowerCase())}">
        <td>
          <div class="client-file-cell">
            <span class="client-file-ext ${packageExtensionClass(item.fileName)}">${escapeHtml(ext)}</span>
            <div class="client-file-main">
              <div class="client-file-name">${escapeHtml(item.fileName)}</div>
              <div class="client-file-key" title="${escapeAttr(item.objectKey)}">${escapeHtml(item.objectKey)}</div>
            </div>
          </div>
        </td>
        <td class="client-col-size">${escapeHtml(formatBytes(item.size))}</td>
        <td class="client-col-time" title="${escapeAttr(formatDateTime(item.updatedAt))}">${escapeHtml(formatShortDateTime(item.updatedAt))}</td>
        <td class="client-col-usage"><div class="client-uses">${renderRowUsage(usages)}</div></td>
        <td class="client-col-actions">
          <div class="table-actions client-row-actions">
            <button class="btn ghost sm" type="button" data-copy="${escapeAttr(item.url)}" title="复制下载链接">${icon("copy", 12)}<span class="client-copy-label">链接</span></button>
            <button class="icon-btn" type="button" data-client-package-menu data-key="${escapeAttr(item.objectKey)}" data-name="${escapeAttr(item.fileName)}" data-url="${escapeAttr(item.url)}" data-generic="${isGeneric ? "true" : "false"}" aria-label="更多操作">${icon("more", 15)}</button>
            ${
              canManage
                ? `<form class="inline-form" method="post" action="/admin/client-packages/package-delete" data-confirm-title="删除安装包" data-confirm-description="${escapeAttr(deleteDescription)}" data-confirm-label="删除" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<input type="hidden" name="objectKey" value="${escapeAttr(item.objectKey)}"><button class="icon-btn client-danger" type="submit" title="删除安装包" aria-label="删除安装包">${icon("trash", 15)}</button></form>`
                : ""
            }
          </div>
        </td>
      </tr>`;
    })
    .join("");

  const noMatchRow = `<tr data-client-package-no-match hidden><td colspan="5"><div class="empty"><div class="empty-icon">${icon("search", 16)}</div><div class="empty-title">没有匹配的安装包</div><div class="empty-desc">调整搜索或筛选条件，或者上传一个新的安装包。</div><button class="btn sm mt-8" type="button" data-client-package-clear>清除筛选</button></div></td></tr>`;
  const emptyDescription = packageError
    ? packageError
    : !storageConfigured
      ? "对象存储未配置，无法列出或上传安装包。"
      : !canManage
        ? "上传安装包需要 client_packages.manage 权限。"
        : "上传 dmg / exe / AppImage 等安装包后会显示下载地址。";
  const emptyTitle = packageError
    ? "无法读取安装包列表"
    : !storageConfigured
      ? "对象存储未配置"
      : "暂无安装包";
  const emptyRow = `<tr><td colspan="5"><div class="empty"><div class="empty-icon">${icon("package", 16)}</div><div class="empty-title">${emptyTitle}</div><div class="empty-desc">${escapeHtml(emptyDescription)}</div>${
    packageError || !canManage || !storageConfigured
      ? ""
      : `<button class="btn sm mt-8" type="button" data-client-upload-open>${icon("upload", 12)}上传安装包</button>`
  }</div></td></tr>`;

  const library = `<section class="card client-library" data-client-package-library data-can-manage="${canManage ? "true" : "false"}" data-size-label="${escapeAttr(formatBytes(totalSize))}">
    <div class="card-head">
      <div><h2 class="card-title">安装包库</h2><p class="card-desc">文件存储在 MinIO 的 <code>client-packages/</code> 下，客户端通过账号服务代理下载。</p></div>
      <span class="badge" data-client-package-count>${formatNumber(packages.length)} 个包</span>
    </div>
    <div class="client-library-toolbar">
      <label class="client-search">${icon("search", 14)}<input type="search" data-client-package-search placeholder="搜索文件名或对象键…" aria-label="搜索安装包"></label>
      <div class="client-filter-chips" role="group" aria-label="按平台筛选">
        <button class="client-chip active" type="button" data-client-package-platform="all">全部<span>${formatNumber(platformCounts.all)}</span></button>
        <button class="client-chip" type="button" data-client-package-platform="macos">macOS<span>${formatNumber(platformCounts.macos)}</span></button>
        <button class="client-chip" type="button" data-client-package-platform="windows">Windows<span>${formatNumber(platformCounts.windows)}</span></button>
        <button class="client-chip" type="button" data-client-package-platform="linux">Linux<span>${formatNumber(platformCounts.linux)}</span></button>
      </div>
      <button class="client-chip client-chip-toggle" type="button" data-client-package-used aria-pressed="false">${icon("check", 12)}仅看使用中</button>
      <span class="spacer"></span>
      <span class="client-library-summary" data-client-package-summary>${formatNumber(packages.length)} 个包 · ${formatBytes(totalSize)}</span>
    </div>
    <div class="table-wrap">
      <table class="client-package-table">
        <thead><tr><th scope="col">文件</th><th scope="col" class="client-col-size">大小</th><th scope="col" class="client-col-time">更新时间</th><th scope="col" class="client-col-usage">使用于</th><th scope="col" class="client-col-actions">操作</th></tr></thead>
        <tbody>${packageRows || emptyRow}${noMatchRow}</tbody>
      </table>
    </div>
    <div class="table-footer">
      <span data-client-package-footer>共 ${formatNumber(packages.length)} 个包 · ${formatBytes(totalSize)}</span>
      <span class="spacer"></span>
      <span>单包上限 ${escapeHtml(formatBytes(packageMaxBytes))} · 对象前缀 client-packages/</span>
    </div>
  </section>`;

  const configSourceMarkup = canManage
    ? renderConfigForm({
        csrfToken,
        clientUpdate,
        packages,
        envVersion,
        missingCount: missingOverrideKeys.length,
      })
    : renderReadonlyConfig({ clientUpdate, latestVersion, genericUrl, packages });

  const configSlot = `<div class="client-config-slot" data-client-config-slot>
    <section class="card client-config-source" id="client-config-source">
      <div class="card-head client-config-inline-head">
        <div><h2 class="card-title">更新配置</h2><p class="card-desc">客户端通过账号服务获取版本与下载地址；保存后立即生效。</p></div>
        ${badge(hasUpdateOverrides ? "管理端覆盖" : hasEnvConfig ? "环境变量" : "未配置", hasUpdateOverrides ? "info" : hasEnvConfig ? "outline" : "danger")}
      </div>
      ${configSourceMarkup}
    </section>
  </div>`;

  const drawer = canManage
    ? `<div class="drawer-backdrop client-config-backdrop" id="client-config-backdrop" hidden></div>
    <aside class="detail-drawer client-config-drawer" id="client-config-drawer" role="dialog" aria-modal="true" aria-labelledby="client-config-drawer-title" aria-hidden="true">
      <div class="detail-drawer-head">
        <div><h2 id="client-config-drawer-title">编辑发布配置</h2><p>保存后立即生效，无需重启客户端。</p></div>
        <button class="icon-btn" type="button" data-client-config-close aria-label="关闭">${icon("x", 16)}</button>
      </div>
      <div class="detail-drawer-body" data-client-config-drawer-body></div>
    </aside>`
    : "";

  const uploadDialog =
    canManage && storageConfigured
      ? `<dialog class="admin-dialog client-upload-dialog" id="client-package-upload" data-client-upload-dialog data-max-bytes="${escapeAttr(String(packageMaxBytes))}">
        <div class="admin-dialog-head">
          <div><h2>上传安装包</h2><p>上传到 MinIO 的 client-packages/ 目录，单个文件不超过 ${escapeHtml(formatBytes(packageMaxBytes))}。</p></div>
          <button class="icon-btn" type="button" data-client-upload-close aria-label="关闭">${icon("x", 16)}</button>
        </div>
        <div class="admin-dialog-body">
          <div class="client-drop" data-client-upload-drop tabindex="0" role="button" aria-label="选择或拖拽安装包">
            <span class="client-drop-icon">${icon("upload", 18)}</span>
            <div class="client-drop-title">拖拽安装包到此处，或 <span>选择文件</span></div>
            <div class="client-drop-hint">支持 dmg / exe / msi / pkg / AppImage / deb / rpm / zip / tar.gz<br>单个文件不超过 ${escapeHtml(formatBytes(packageMaxBytes))}</div>
            <input type="file" hidden data-client-upload-file accept="${escapeAttr(PACKAGE_ACCEPT)}">
          </div>
          <div class="client-filepick" data-client-upload-filecard hidden>
            <span class="client-file-ext ext-mac" data-client-upload-ext>FILE</span>
            <div class="client-filepick-main"><div class="client-filepick-name" data-client-upload-name></div><div class="client-filepick-size" data-client-upload-size></div></div>
            <button class="icon-btn" type="button" data-client-upload-remove aria-label="移除文件">${icon("x", 16)}</button>
          </div>
          <div class="client-upload-fields" data-client-upload-fields hidden>
            <div class="field">
              <label for="client-upload-key">对象键</label>
              <input class="input mono" id="client-upload-key" data-client-upload-key autocomplete="off" spellcheck="false">
              <span class="hint">必须以 client-packages/ 开头；默认使用文件名。</span>
              <span class="field-error" data-client-upload-key-error hidden></span>
            </div>
          </div>
          <div class="client-upload-progress" data-client-upload-progress hidden>
            <div class="client-progress"><i data-client-upload-bar></i></div>
            <span data-client-upload-status>准备上传…</span>
          </div>
          <div class="form-error" data-client-upload-error hidden></div>
        </div>
        <div class="admin-dialog-foot">
          <span class="subtle">上传后需在发布配置中选择才会对客户端生效</span>
          <span class="spacer"></span>
          <button class="btn" type="button" data-client-upload-close>取消</button>
          <button class="btn primary" type="button" data-client-upload-submit disabled>上传</button>
        </div>
      </dialog>`
      : "";

  const headActions = [
    `<a class="btn" href="/admin/client-packages">${icon("refresh", 14)}刷新</a>`,
    canManage && storageConfigured
      ? `<button class="btn primary" type="button" data-client-upload-open>${icon("upload", 14)}上传安装包</button>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  return layout(
    { title: "客户端安装包", active: "client-packages", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "运营 / 客户端安装包",
      title: "客户端安装包",
      description:
        "上传私有化客户端安装包，并按平台发布下载地址。客户端启动后自动检查更新，保存即生效。",
      actions: headActions,
    })}
    ${releaseCard}
    <div class="client-content-grid">
      ${library}
      ${side}
    </div>
    ${configSlot}
    ${drawer}
    ${uploadDialog}
    <footer class="client-page-foot">
      <span>安装包存储于 MinIO，客户端通过账号服务代理下载。</span>
      <span>对象前缀 client-packages/</span>
    </footer>`,
  );
}

function firstMissingSuffix(platformStates) {
  const state = platformStates.find((item) => item.missing);
  return state?.suffix ?? "";
}

function renderIssueAction(action, canManage) {
  if (!action) return "";
  if (action.kind === "refresh") {
    return `<a class="btn sm client-issue-action" href="/admin/client-packages">${escapeHtml(action.label)}</a>`;
  }
  if (!canManage) return `<span class="client-issue-hint">需要管理权限</span>`;
  if (action.kind === "config") {
    return `<a class="btn sm client-issue-action" href="#client-config-source" data-client-config-open>${escapeHtml(action.label)}</a>`;
  }
  return `<a class="btn sm client-issue-action" href="#client-config-source" data-client-config-fix="${escapeAttr(action.suffix || "")}">${escapeHtml(action.label)}</a>`;
}

function renderConfigForm({ csrfToken, clientUpdate, packages, envVersion, missingCount }) {
  const hasOverrideUrl = Boolean(httpUrl(clientUpdate.downloadUrl));
  const platformKeys = clientUpdate.platformPackageKeys ?? {};
  const platformUrls = clientUpdate.platformDownloadUrls ?? {};
  const configuredPlatforms = new Set([
    ...Object.entries(platformKeys)
      .filter(([, value]) => value)
      .map(([suffix]) => suffix),
    ...Object.entries(platformUrls)
      .filter(([, value]) => value)
      .map(([suffix]) => suffix),
  ]).size;
  const platformRows = PLATFORM_META.map((meta) => {
    const selected = platformKeys[meta.suffix] ?? "";
    const url = platformUrls[meta.suffix] ?? "";
    const state = url
      ? { text: "自定义 URL", className: "url" }
      : selected
        ? { text: "专属安装包", className: "ok" }
        : { text: "回退通用", className: "" };
    return `<div class="client-platform-config" data-client-platform-row="${escapeAttr(meta.suffix)}">
      <div class="client-platform-config-head">
        <span class="client-platform-ico">${icon(meta.icon, 13)}</span>
        <span class="client-platform-config-name">${escapeHtml(meta.name)}<em>${escapeHtml(meta.arch)}</em></span>
        <span class="client-platform-config-state ${state.className}" data-client-platform-state>${escapeHtml(state.text)}</span>
      </div>
      ${optionSelect({
        name: `packageKey_${meta.suffix}`,
        id: `client-update-package-key-${meta.suffix}`,
        selected,
        emptyLabel: "回退通用安装包",
        packages,
        label: `${meta.short} 安装包`,
      })}
      <input class="input mono" name="downloadUrl_${meta.suffix}" type="url" value="${escapeAttr(url)}" placeholder="自定义下载 URL（可选，优先级最高）" aria-label="${escapeAttr(`${meta.short} 自定义下载地址`)}" autocomplete="off" spellcheck="false">
    </div>`;
  }).join("");
  const autoKeys = clientUpdate.autoUpdatePackageKeys ?? {};
  const autoConfiguredCount = Object.values(autoKeys).filter(Boolean).length;
  const autoPlatformRows = PLATFORM_META.map((meta) => {
    const extension = meta.os === "macos" ? ".zip" : meta.os === "windows" ? ".exe" : ".AppImage";
    return `<div class="client-platform-config">
      <div class="client-platform-config-head">
        <span class="client-platform-ico">${icon(meta.icon, 13)}</span>
        <span class="client-platform-config-name">${escapeHtml(meta.name)}<em>${escapeHtml(meta.arch)}</em></span>
        <span class="client-platform-config-state">${escapeHtml(extension)}</span>
      </div>
      ${optionSelect({
        name: `autoUpdatePackageKey_${meta.suffix}`,
        id: `client-auto-update-package-${meta.suffix}`,
        selected: autoKeys[meta.suffix] ?? "",
        emptyLabel: "不发布自动更新",
        packages,
        label: `${meta.short} 自动更新安装包`,
        filter: (item) => isAutoUpdatePackageKeyValid(meta.suffix, item.objectKey),
      })}
    </div>`;
  }).join("");

  return `<form class="client-config-form" id="client-config-form" method="post" action="/admin/client-packages/config" novalidate data-client-config-form>
    ${renderCsrfField(csrfToken)}
    <section class="client-form-section">
      <h3>版本</h3>
      <div class="field">
        <label for="client-update-version">最新版本</label>
        <input class="input" id="client-update-version" name="latestVersion" value="${escapeAttr(clientUpdate.latestVersion ?? "")}" placeholder="例如 4.2.1" autocomplete="off" spellcheck="false">
        <span class="hint">semver 格式；留空回退环境变量${envVersion ? ` <code>${escapeHtml(envVersion)}</code>` : ""}。</span>
        <span class="field-error" data-client-error-for="latestVersion" hidden></span>
      </div>
    </section>
    <section class="client-form-section">
      <h3>通用下载</h3>
      <div class="form-grid">
        <div class="field">
          <label for="client-update-package-key">通用安装包</label>
          ${optionSelect({
            name: "packageKey",
            id: "client-update-package-key",
            selected: clientUpdate.packageKey ?? "",
            emptyLabel: "不设置（回退环境变量）",
            packages,
            label: "通用安装包",
          })}
          <span class="hint">未单独配置的平台会回退到这里。</span>
        </div>
        <div class="field">
          <label for="client-update-download-url">通用下载地址</label>
          <input class="input mono" id="client-update-download-url" name="downloadUrl" type="url" value="${escapeAttr(clientUpdate.downloadUrl ?? "")}" placeholder="https://…（可选）" autocomplete="off" spellcheck="false">
          <span class="hint">HTTP(S) 绝对地址，优先级高于安装包。</span>
          <span class="field-error" data-client-error-for="downloadUrl" hidden></span>
        </div>
      </div>
      <div class="form-note client-url-warning" data-client-url-warning ${hasOverrideUrl ? "" : "hidden"}>${icon("alert", 13)}<span>已设置通用下载地址：所有平台将优先使用该 URL，下方平台安装包配置会被忽略。</span></div>
    </section>
    <details class="client-advanced" data-client-config-advanced ${missingCount ? "open" : ""}>
      <summary>
        ${icon("chevronDown", 13)}<span>平台专属下载</span><span class="badge" data-client-config-advanced-count>${configuredPlatforms} / ${PLATFORM_META.length} 已配置</span><span class="spacer"></span><span class="subtle">未配置的平台回退通用安装包</span>
      </summary>
      <div class="client-platform-configs">
        <p class="client-advanced-note">平台专属 URL 与安装包优先于通用配置；自定义 URL 优先级最高。</p>
        ${platformRows}
      </div>
    </details>
    <section class="client-form-section">
      <h3>自动更新（electron-updater）</h3>
      <div class="form-grid">
        <div class="field">
          <label for="client-release-name">更新日志标题</label>
          <input class="input" id="client-release-name" name="releaseName" value="${escapeAttr(clientUpdate.releaseName ?? "")}" placeholder="例如 ZCode 4.2.0" autocomplete="off" spellcheck="false">
        </div>
        <div class="field">
          <label for="client-release-date">更新日志日期</label>
          <input class="input mono" id="client-release-date" name="releaseDate" value="${escapeAttr(clientUpdate.releaseDate ?? "")}" placeholder="2026-11-29T00:00:00.000Z（可选）" autocomplete="off" spellcheck="false">
        </div>
      </div>
      <div class="field">
        <label for="client-release-notes">更新日志（Markdown）</label>
        <textarea class="input mono" id="client-release-notes" name="releaseNotes" rows="8" placeholder="# 本次更新&#10;&#10;- 修复…">${escapeHtml(clientUpdate.releaseNotes ?? "")}</textarea>
        <span class="hint">重启进入新版本后展示；上限 64 KiB，按版本一份、多平台共用。</span>
      </div>
      <details class="client-advanced" ${autoConfiguredCount ? "open" : ""}>
        <summary>
          ${icon("chevronDown", 13)}<span>各平台自动更新安装包</span><span class="badge">${autoConfiguredCount} / ${PLATFORM_META.length} 已配置</span><span class="spacer"></span><span class="subtle">macOS 仅支持 .zip，Windows .exe，Linux .AppImage</span>
        </summary>
        <div class="client-platform-configs">
          <p class="client-advanced-note">客户端通过自建 feed 自动下载对应平台的安装包；未配置的平台不会下发自动更新。</p>
          ${autoPlatformRows}
        </div>
      </details>
    </section>
    <div class="client-config-note">${icon("alert", 13)}<span>服务器会校验 semver、对象键与 HTTP(S) 地址；保存后立即生效。</span></div>
    <div class="form-actions client-config-actions">
      <span class="client-config-dirty" data-client-config-dirty hidden>有未保存的更改</span>
      <span class="spacer"></span>
      <a class="btn" href="/admin/client-packages" data-client-config-close>取消</a>
      <button class="btn primary" type="submit" data-client-config-save>保存配置</button>
    </div>
  </form>`;
}

function renderReadonlyConfig({ clientUpdate, latestVersion, genericUrl, packages }) {
  const genericKey = clientUpdate.packageKey || "";
  const genericFile = packages.find((item) => item.objectKey === genericKey);
  const genericText = genericKey
    ? genericFile
      ? `${genericFile.fileName} · ${formatBytes(genericFile.size)}`
      : genericKey
    : "未覆盖（使用环境变量）";
  const platformKeys = clientUpdate.platformPackageKeys ?? {};
  const platformUrls = clientUpdate.platformDownloadUrls ?? {};
  const platformRows = PLATFORM_META.filter(
    (meta) => platformKeys[meta.suffix] || platformUrls[meta.suffix],
  );
  return `<div class="card-body">
    <div class="setting-row"><div><div class="name">最新版本</div><div class="desc mono">${escapeHtml(latestVersion || "未配置")}</div></div></div>
    <div class="setting-row"><div><div class="name">通用安装包</div><div class="desc mono">${escapeHtml(genericText)}</div></div></div>
    <div class="setting-row"><div><div class="name">通用下载地址</div><div class="desc mono">${escapeHtml(httpUrl(clientUpdate.downloadUrl) || genericUrl || "未配置")}</div></div></div>
    ${
      platformRows.length
        ? `<div class="client-readonly-platforms">${platformRows
            .map(
              (meta) =>
                `<div class="client-readonly-platform"><span>${escapeHtml(meta.short)}</span><span class="mono">${escapeHtml(platformUrls[meta.suffix] ? shortUrl(platformUrls[meta.suffix]) : platformKeys[meta.suffix])}</span></div>`,
            )
            .join("")}</div>`
        : ""
    }
    <div class="form-note">${icon("lock", 13)}<span>当前账号只有查看权限；修改发布配置需要 <span class="mono">client_packages.manage</span>。</span></div>
  </div>`;
}
