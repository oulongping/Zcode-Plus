/** 管理端内部插件市场：目录、草稿发布、插件包与资源维护。 */
import {
  badge,
  emptyState,
  escapeAttr,
  escapeHtml,
  formatDateTime,
  formatNumber,
  icon,
  miniStats,
  monoBadge,
  pageHead,
  renderCsrfField,
} from "./admin-ui/components.mjs";
import { renderAdminLayout } from "./admin-layout.mjs";

const CATEGORIES = ["文档", "数据", "开发", "运维", "协作", "未分类"];

function layout(options, content) {
  return renderAdminLayout({ ...options, content });
}

function formatBytes(value) {
  const size = Number(value ?? 0);
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${size} B`;
}

function shortSha(value) {
  const text = String(value ?? "");
  return text.length > 16 ? `${text.slice(0, 16)}…` : text;
}

function readTitle(entry) {
  return String(entry?.displayName || entry?.name || "");
}

function pluginIcon(entry, origin) {
  const title = readTitle(entry);
  const letter = escapeHtml((title || "P").slice(0, 1).toUpperCase());
  if (entry?.icon && entry.iconAvailable) {
    return `<span class="plugin-icon"><img src="${escapeAttr(`${origin}/plugin-marketplace/assets/${entry.icon.split("/").map(encodeURIComponent).join("/")}`)}" alt=""></span>`;
  }
  return `<span class="plugin-icon fallback">${letter}</span>`;
}

function draftBadge(entry) {
  if (entry.draftState === "added") return badge("新增", "warning", true);
  if (entry.draftState === "updated") return badge("有更新", "info", true);
  return badge("已发布", "success", true);
}

function packageValidationBadge(validation) {
  if (!validation) return '<span class="badge outline">未校验</span>';
  if (!validation.ok) return '<span class="badge danger">校验失败</span>';
  if (Array.isArray(validation.warnings) && validation.warnings.length) {
    return `<span class="badge warning">通过 · ${validation.warnings.length} 警告</span>`;
  }
  return '<span class="badge success">通过</span>';
}

function renderStatusCard({ overview, packages, origin, canManage, csrfToken }) {
  const configured = overview.configured !== false;
  const unhealthy = Boolean(overview.manifestError || overview.draftError);
  const pending = overview.pendingChanges ?? [];
  const packageShas = new Set((packages ?? []).map((item) => item.sha256));
  const iconIssues = (overview.plugins ?? []).filter((entry) => entry.icon && !entry.iconAvailable);
  const sourceIssues = (overview.plugins ?? []).filter(
    (entry) => entry.source?.sha256 && !packageShas.has(entry.source.sha256),
  );
  const failedPackages = (packages ?? []).filter((item) => item.validation && !item.validation.ok);
  const pendingHtml = pending.length
    ? pending
        .slice(0, 5)
        .map((change) => {
          const tone =
            change.type === "add"
              ? "add"
              : change.type === "remove"
                ? "remove"
                : change.type === "meta" || change.type === "featured"
                  ? "meta"
                  : "update";
          const op =
            change.type === "add"
              ? "+"
              : change.type === "remove"
                ? "−"
                : change.type === "update"
                  ? "↑"
                  : "·";
          const version =
            change.type === "update"
              ? `${escapeHtml(change.from || "?")} → ${escapeHtml(change.to || "?")}`
              : escapeHtml(change.version || "");
          return `<div class="pending-item"><span class="pending-op ${tone}">${op}</span><span class="pending-name mono">${escapeHtml(change.name)}</span><span class="pending-ver">${version}</span><span class="pending-tag">${change.type === "add" ? "新增" : change.type === "remove" ? "下架" : "更新"}</span></div>`;
        })
        .join("")
    : `<div class="market-ok">${icon("checkCircle", 13)}<span>目录已同步，没有待发布变更。</span></div>`;
  const issues = [];
  if (!configured) {
    issues.push(
      `<div class="market-issue danger">${icon("alert", 12)}<span>未配置 <code>LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR</code>，无法维护目录与资源。</span></div>`,
    );
  }
  if (overview.manifestError) {
    issues.push(
      `<div class="market-issue danger">${icon("alert", 12)}<span>marketplace.json 无法解析：${escapeHtml(overview.manifestError)}</span></div>`,
    );
  }
  if (overview.draftError) {
    issues.push(
      `<div class="market-issue danger">${icon("alert", 12)}<span>草稿目录无法解析：${escapeHtml(overview.draftError)}</span></div>`,
    );
  }
  if (sourceIssues.length) {
    issues.push(
      `<div class="market-issue warn">${icon("alert", 12)}<span>${sourceIssues.length} 个条目的 sha256 未匹配已上传插件包</span></div>`,
    );
  }
  if (iconIssues.length) {
    issues.push(
      `<div class="market-issue warn">${icon("alert", 12)}<span>${iconIssues.length} 个条目的图标文件不存在</span></div>`,
    );
  }
  if (failedPackages.length) {
    issues.push(
      `<div class="market-issue danger">${icon("alert", 12)}<span>${failedPackages.length} 个插件包校验失败</span></div>`,
    );
  }
  return `<section class="card market-status">
    <div class="market-status-main">
      <div class="eyebrow">内部市场 · 私有化离线分发</div>
      <div class="market-title"><h2>${escapeHtml(overview.name)}</h2>${monoBadge(overview.id)}${!configured ? badge("未配置", "warning", true) : unhealthy ? badge("目录异常", "danger", true) : badge("运行中", "success", true)}</div>
      <p class="market-desc">客户端只读取 <code>marketplace.json</code>；管理端编辑写入草稿，发布后覆盖正式目录。</p>
      <div class="fact-list">
        <div class="fact-row"><span>目录地址</span><code>${escapeHtml(`${origin}/plugin-marketplace/marketplace.json`)}</code><button class="icon-btn sm" type="button" data-copy="${escapeAttr(`${origin}/plugin-marketplace/marketplace.json`)}" aria-label="复制目录地址">${icon("copy", 13)}</button></div>
        <div class="fact-row"><span>资源根</span><code>${escapeHtml(`${origin}/plugin-marketplace/assets`)}</code><button class="icon-btn sm" type="button" data-copy="${escapeAttr(`${origin}/plugin-marketplace/assets`)}" aria-label="复制资源根">${icon("copy", 13)}</button></div>
        <div class="fact-row"><span>最近发布</span><span>${overview.revision ? `r${formatNumber(overview.revision)} · ${escapeHtml(formatDateTime(overview.lastPublishedAt))} · ${escapeHtml(overview.lastPublishedBy)}` : "尚未发布"}</span></div>
      </div>
    </div>
    <div class="market-status-side">
      <div class="side-head"><div><h3>发布与健康</h3><p>客户端下次打开插件商店或手动刷新后生效</p></div>${badge(pending.length ? `${pending.length} 项待发布` : "已同步", pending.length ? "warning" : "success")}</div>
      <div class="pending-list">${pendingHtml}</div>
      ${issues.join("")}
      <p class="market-note">发布前会校验插件名、semver、安装源与图标的完整性；发布和丢弃都会写入审计。</p>
      <div class="market-actions">
        ${canManage && configured ? (pending.length ? `<a class="btn primary" href="/admin/plugin-marketplace?publish=1">${icon("upload", 14)}发布目录 <span class="btn-count">${pending.length}</span></a>` : `<button class="btn primary" type="button" disabled>${icon("upload", 14)}发布目录</button>`) : ""}
        ${canManage && configured && overview.draftExists ? `<form class="inline-form" method="post" action="/admin/plugin-marketplace/discard" data-confirm-title="丢弃草稿" data-confirm-description="所有未发布的目录修改会被删除，正式目录不受影响。" data-confirm-label="丢弃草稿" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<button class="btn sm" type="submit">丢弃草稿</button></form>` : ""}
      </div>
    </div>
  </section>`;
}

function renderPluginRow(entry, { origin, canManage, csrfToken }) {
  const issues = [];
  if (entry.icon && !entry.iconAvailable) issues.push("图标不存在");
  if (!entry.source?.sha256) issues.push("缺少 sha256");
  return `<tr data-plugin-row data-search="${escapeAttr(`${entry.name} ${readTitle(entry)} ${entry.category ?? ""} ${entry.sourceHost ?? ""}`.toLowerCase())}">
    <td><div class="plugin-cell">${pluginIcon(entry, origin)}<div class="plugin-meta"><div class="plugin-name">${escapeHtml(readTitle(entry))}${entry.draftState !== "published" ? `<span class="pending-dot"></span>` : ""}</div><div class="plugin-id mono">${escapeHtml(entry.name)}@zcode-plus</div>${issues.length ? `<div class="plugin-issues">${issues.map((item) => badge(item, "danger")).join("")}</div>` : ""}</div></div></td>
    <td><span class="mono">${escapeHtml(entry.version ?? "-")}</span></td>
    <td>${escapeHtml(entry.category || "未分类")}</td>
    <td class="hide-sm"><div class="source-cell"><span class="mono">${escapeHtml(entry.sourceHost || "未配置")}</span>${entry.source?.type === "zip" ? badge("zip", "outline") : ""}</div></td>
    <td>${draftBadge(entry)}</td>
    <td class="table-actions">
      ${canManage ? `<a class="btn ghost sm" href="/admin/plugin-marketplace?edit=${encodeURIComponent(entry.name)}&tab=plugins">${icon("edit", 13)}编辑</a><form class="inline-form" method="post" action="/admin/plugin-marketplace/plugin-delete" data-confirm-title="从目录移除" data-confirm-description="将从草稿目录移除 ${escapeAttr(readTitle(entry))}；发布后才对客户端生效。" data-confirm-label="移除" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<input type="hidden" name="name" value="${escapeAttr(entry.name)}"><button class="btn danger sm" type="submit">移除</button></form>` : ""}
    </td>
  </tr>`;
}

function renderPluginsPanel({ overview, origin, canManage, csrfToken }) {
  const rows = (overview.plugins ?? []).map((entry) =>
    renderPluginRow(entry, { origin, canManage, csrfToken }),
  );
  return `<div class="market-toolbar"><label class="search"><span class="sr-only">搜索插件</span><input class="input" id="plugin-search" type="search" placeholder="搜索插件名称、ID 或分类…" aria-label="搜索插件"></label><span class="spacer"></span><span class="muted small">${formatNumber(overview.plugins.length)} 个条目 · ${formatNumber(overview.pendingChanges.length)} 个待发布</span>${canManage ? `<a class="btn primary sm" href="/admin/plugin-marketplace?new=1&tab=plugins">${icon("plus", 13)}新增插件</a>` : ""}</div>
    <div class="table-wrap"><table class="lt-table plugin-table"><thead><tr><th>插件</th><th>版本</th><th>分类</th><th class="hide-sm">安装源</th><th>状态</th><th class="table-actions">操作</th></tr></thead><tbody id="plugin-table-body">${rows.join("") || `<tr><td colspan="6">${emptyState("还没有插件条目", "导入插件包或新增条目后，目录会出现在这里。", canManage ? `<a class="btn sm" href="/admin/plugin-marketplace?import=1">导入插件包</a>` : "")}</td></tr>`}</tbody></table></div>
    <div class="panel-foot"><span id="plugin-filter-count"></span><span class="spacer"></span><span>目录只列当前版本 · 旧版本保留在插件包列表</span></div>`;
}

function renderPackagesPanel({ packages, canManage, csrfToken }) {
  const rows = (packages ?? []).map(
    (item) => `<tr data-package-row data-package-id="${escapeAttr(item.id)}">
      <td><div class="file-cell"><span class="ext-icon">ZIP</span><div class="file-main"><div class="file-name">${escapeHtml(item.fileName)}</div><div class="file-key mono">${escapeHtml(item.objectKey)}</div></div></div></td>
      <td class="nowrap">${escapeHtml(formatBytes(item.size))}</td>
      <td><span class="mono small" title="${escapeAttr(item.sha256)}">${escapeHtml(shortSha(item.sha256))}</span></td>
      <td data-package-validation>${packageValidationBadge(item.validation)}</td>
      <td class="nowrap hide-sm">${escapeHtml(formatDateTime(item.createdAt))}</td>
      <td class="table-actions">
        <button class="icon-btn sm" type="button" data-copy="${escapeAttr(item.url)}" aria-label="复制公开地址">${icon("copy", 14)}</button>
        ${canManage ? `<button class="btn ghost sm" type="button" data-package-validate="${escapeAttr(item.id)}">${icon("refresh", 13)}校验</button><form class="inline-form" method="post" action="/admin/plugin-marketplace/package-delete" data-confirm-title="删除插件包" data-confirm-description="将删除 ${escapeAttr(item.objectKey)}，引用该地址的插件会安装失败。" data-confirm-label="删除" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<input type="hidden" name="id" value="${escapeAttr(item.id)}"><button class="btn danger sm" type="submit">删除</button></form>` : ""}
      </td>
    </tr>`,
  );
  return `<div class="market-toolbar"><span class="muted small">文件在 MinIO 的 <code>plugin-packages/</code> 下，由账号服务代理下载。</span><span class="spacer"></span>${canManage ? `<a class="btn primary sm" href="/admin/plugin-marketplace?upload=1&tab=packages">${icon("upload", 13)}上传插件包</a>` : ""}</div>
    <div class="table-wrap"><table class="lt-table"><thead><tr><th>文件</th><th>大小</th><th>SHA256</th><th>校验</th><th class="hide-sm">上传时间</th><th class="table-actions">操作</th></tr></thead><tbody>${rows.join("") || `<tr><td colspan="6">${emptyState("还没有插件包", "上传 zip 后会显示对象键、sha256 与校验结果。")}</td></tr>`}</tbody></table></div>
    <div class="panel-foot"><span>共 ${formatNumber((packages ?? []).length)} 个包 · ${escapeHtml(formatBytes((packages ?? []).reduce((sum, item) => sum + Number(item.size || 0), 0)))}</span><span class="spacer"></span><span>单个 zip 不超过 50 MB · 上传时校验清单并计算 sha256</span></div>`;
}

function renderAssetsPanel({ overview, canManage, csrfToken }) {
  const rows = (overview.assets ?? []).map((asset) => {
    const used = (overview.plugins ?? []).filter((entry) => entry.icon === asset.path);
    const url = `${overview.publicOrigin ?? ""}/plugin-marketplace/assets/${asset.path.split("/").map(encodeURIComponent).join("/")}`;
    return `<tr><td><div class="file-cell"><span class="ext-icon">${escapeHtml((asset.path.split(".").at(-1) || "FILE").toUpperCase().slice(0, 4))}</span><div class="file-main"><div class="file-name">${escapeHtml(asset.path.split("/").at(-1))}</div><div class="file-key mono">${escapeHtml(asset.path)}</div></div></div></td>
      <td class="nowrap">${escapeHtml(formatBytes(asset.size))}</td>
      <td>${used.length ? used.map((entry) => badge(readTitle(entry), "info")).join(" ") : badge("未引用", "outline")}</td>
      <td class="nowrap hide-sm">${escapeHtml(formatDateTime(asset.updatedAt))}</td>
      <td class="table-actions"><button class="icon-btn sm" type="button" data-copy="${escapeAttr(url)}" aria-label="复制资源地址">${icon("copy", 14)}</button>${canManage ? `<form class="inline-form" method="post" action="/admin/plugin-marketplace/asset-delete" data-confirm-title="删除市场资源" data-confirm-description="删除 ${escapeAttr(asset.path)}；引用该图标的插件会回退到默认图标。" data-confirm-label="删除" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<input type="hidden" name="path" value="${escapeAttr(asset.path)}"><button class="btn danger sm" type="submit">删除</button></form>` : ""}</td>
    </tr>`;
  });
  return `${canManage && overview.configured !== false ? `<div class="market-toolbar"><span class="muted small">图标、横幅与 <code>icon-sources.json</code> 存放在 <code>&lt;市场目录&gt;/assets/</code>。</span><span class="spacer"></span><div class="toolbar" data-marketplace-upload-form><input class="input" data-marketplace-asset-path placeholder="例如 documents/icon.png" aria-label="资源路径"><input class="input" type="file" data-marketplace-asset-file aria-label="选择文件"><button class="btn primary sm" type="button" data-marketplace-upload>${icon("upload", 13)}上传</button></div></div>` : ""}
    <div class="table-wrap"><table class="lt-table"><thead><tr><th>路径</th><th>大小</th><th>被引用</th><th class="hide-sm">更新时间</th><th class="table-actions">操作</th></tr></thead><tbody>${rows.join("") || `<tr><td colspan="5">${emptyState("暂无资源", "上传图标或 icon-sources.json 后会显示在这里。")}</td></tr>`}</tbody></table></div>
    <div class="panel-foot"><span>共 ${formatNumber((overview.assets ?? []).length)} 个文件</span><span class="spacer"></span><span>支持 PNG / JPEG / WebP / GIF / SVG / ICO / JSON · 单个文件不超过 2 MB</span></div>`;
}

function renderHistoryPanel({ overview }) {
  const history = overview.history ?? [];
  if (!history.length) {
    return `<div class="panel-body">${emptyState("还没有发布记录", "发布目录后会在这里保留最近 50 次修订。")}</div>`;
  }
  return `<div class="history-list">${history
    .map(
      (entry) =>
        `<details class="history-item"><summary><span class="mono">r${escapeHtml(entry.revision)}</span><span class="history-time">${escapeHtml(formatDateTime(entry.at))}</span><span class="history-by">${escapeHtml(entry.by)}</span><span class="history-summary">${escapeHtml(entry.summary)}</span>${icon("chevronDown", 13)}</summary><pre class="history-snapshot">${escapeHtml(JSON.stringify(entry.snapshot ?? entry.changes ?? [], null, 2))}</pre></details>`,
    )
    .join(
      "",
    )}</div><div class="panel-foot"><span>保留最近 50 次发布修订</span><span class="spacer"></span><span>客户端只读取最新目录</span></div>`;
}

function renderPluginDialog({ entry, packages, canManage, csrfToken, autoOpen, origin }) {
  if (!canManage) return "";
  const editing = Boolean(entry);
  const value = (key) => escapeAttr(entry?.[key] ?? "");
  const categories =
    entry?.category && !CATEGORIES.includes(entry.category)
      ? [entry.category, ...CATEGORIES]
      : CATEGORIES;
  const categoryOptions = categories
    .map(
      (category) =>
        `<option value="${escapeAttr(category)}"${(entry?.category || "未分类") === category ? " selected" : ""}>${escapeHtml(category)}</option>`,
    )
    .join("");
  const packageOptions = (packages ?? [])
    .map((item) => {
      const name = item.validation?.manifest?.name || "";
      const version = item.validation?.manifest?.version || "";
      return `<option value="${escapeAttr(item.objectKey)}" data-url="${escapeAttr(item.url)}" data-sha="${escapeAttr(item.sha256)}" data-name="${escapeAttr(name)}" data-version="${escapeAttr(version)}">${escapeHtml(item.fileName)} · ${escapeHtml(shortSha(item.sha256))}${name ? ` · ${escapeHtml(name)}@${escapeHtml(version)}` : ""}</option>`;
    })
    .join("");
  return `<dialog class="admin-dialog wide" id="plugin-edit-dialog"${autoOpen ? " data-auto-open-now" : ""} aria-labelledby="plugin-edit-title">
    <div class="admin-dialog-head"><div><h2 id="plugin-edit-title">${editing ? "编辑插件条目" : "新增插件条目"}</h2><p>保存后写入草稿目录，发布后才对客户端生效。</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div>
    <div class="admin-dialog-body"><form id="plugin-edit-form" method="post" action="/admin/plugin-marketplace/plugin-save">
      <div class="form-grid">
        <div class="field"><label for="plugin-name">插件 ID</label><input class="input mono" id="plugin-name" name="name" value="${value("name")}" ${editing ? "readonly" : 'placeholder="例如 documents"'} required pattern="[a-z0-9][a-z0-9._-]*"><span class="hint">小写字母、数字、点、下划线和连字符。</span></div>
        <div class="field"><label for="plugin-version">版本</label><input class="input mono" id="plugin-version" name="version" value="${value("version")}" placeholder="1.0.0" required data-plugin-version><span class="hint">semver；新版本必须高于当前目录版本。</span></div>
        <div class="field"><label for="plugin-display-name">显示名</label><input class="input" id="plugin-display-name" name="display_name" value="${value("displayName")}" placeholder="例如 文档处理" maxlength="80" data-plugin-display></div>
        <div class="field"><label for="plugin-category">分类</label><div class="select-wrap"><select class="select" id="plugin-category" name="category">${categoryOptions}</select>${icon("chevronDown", 13)}</div></div>
      </div>
      <div class="field"><label for="plugin-description">描述</label><textarea class="textarea" id="plugin-description" name="description" maxlength="500" rows="3">${escapeHtml(entry?.description ?? "")}</textarea></div>
      <div class="form-grid">
        <div class="field"><label for="plugin-author">作者</label><input class="input" id="plugin-author" name="author" value="${value("author")}" maxlength="80"></div>
        <div class="field"><label for="plugin-homepage">官网 / 内部文档</label><input class="input" id="plugin-homepage" name="homepage" value="${value("homepage")}" placeholder="http://…（可选）"></div>
      </div>
      <div class="field"><label for="plugin-icon">图标路径</label><input class="input mono" id="plugin-icon" name="icon" value="${value("icon")}" placeholder="documents/icon.png"><span class="hint">相对 <code>&lt;市场目录&gt;/assets/</code>；留空使用默认图标。</span></div>
      <div class="field"><label for="plugin-package">从已上传插件包选择</label><div class="select-wrap"><select class="select" id="plugin-package" data-plugin-package><option value="">不自动填充</option>${packageOptions}</select>${icon("chevronDown", 13)}</div><span class="hint">选择后自动填充安装源 URL、sha256，并在插件包包含清单时填充版本与名称。</span></div>
      <div class="field"><label for="plugin-source-url">安装源 URL</label><input class="input mono" id="plugin-source-url" name="source_url" value="${escapeAttr(entry?.source?.url ?? "")}" placeholder="${escapeAttr(`${origin}/plugin-packages/...`)}"><span class="hint">必须指向客户端可访问的 zip 文件。</span></div>
      <div class="field"><label for="plugin-sha256">SHA256</label><input class="input mono" id="plugin-sha256" name="sha256" value="${escapeAttr(entry?.source?.sha256 ?? "")}" placeholder="64 位十六进制" data-plugin-sha></div>
      <div class="field"><label for="plugin-prompts">示例提示词</label><textarea class="textarea" id="plugin-prompts" name="example_prompts" rows="3" placeholder="每行一个">${escapeHtml((entry?.examplePrompts ?? []).join("\n"))}</textarea></div>
      ${renderCsrfField(csrfToken)}
    </form></div>
    <div class="admin-dialog-foot"><button type="button" class="btn" data-dialog-close>取消</button><button class="btn primary" type="submit" form="plugin-edit-form">${editing ? "保存草稿" : "添加到草稿"}</button></div>
  </dialog>`;
}

function renderPublishDialog({ overview, canManage, csrfToken, autoOpen }) {
  if (!canManage) return "";
  const pending = overview.pendingChanges ?? [];
  const changes = pending
    .map((change) => {
      const version =
        change.type === "update"
          ? `${escapeHtml(change.from || "?")} → ${escapeHtml(change.to || "?")}`
          : escapeHtml(change.version || "");
      return `<div class="publish-change"><span class="pending-op ${change.type === "add" ? "add" : change.type === "remove" ? "remove" : "update"}">${change.type === "add" ? "+" : change.type === "remove" ? "−" : "↑"}</span><span class="mono">${escapeHtml(change.name)}</span><span>${version}</span><span class="spacer"></span><span class="muted">${change.type === "add" ? "新增" : change.type === "remove" ? "下架" : "更新"}</span></div>`;
    })
    .join("");
  return `<dialog class="admin-dialog" id="publish-dialog"${autoOpen ? " data-auto-open-now" : ""} aria-labelledby="publish-dialog-title">
    <div class="admin-dialog-head"><div><h2 id="publish-dialog-title">发布市场目录</h2><p>新修订发布后，客户端下次打开插件商店或手动刷新后生效。</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div>
    <div class="admin-dialog-body"><div class="publish-summary">${badge(`r${formatNumber(overview.revision)} → r${formatNumber(overview.revision + 1)}`, "info")}${badge(`${pending.length} 项变更`, "warning")}<span class="muted">${escapeHtml(overview.pendingSummary || "")}</span></div><div class="publish-changes">${changes || `<div class="muted">没有待发布变更</div>`}</div><form id="publish-form" method="post" action="/admin/plugin-marketplace/publish">${renderCsrfField(csrfToken)}</form></div>
    <div class="admin-dialog-foot"><button type="button" class="btn" data-dialog-close>取消</button><button class="btn primary" type="submit" form="publish-form"${pending.length ? "" : " disabled"}>发布目录</button></div>
  </dialog>`;
}

function renderImportDialog({ canManage }) {
  if (!canManage) return "";
  return `<dialog class="admin-dialog wide" id="import-dialog" data-auto-open-now aria-labelledby="import-dialog-title">
    <div class="admin-dialog-head"><div><h2 id="import-dialog-title">导入插件包</h2><p>读取真实 zip，校验清单后上传到对象存储并写入草稿目录。</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div>
    <div class="admin-dialog-body" data-import-dialog-body>
      <div class="upload-drop"><label class="drop-zone" for="import-file"><span>${icon("upload", 18)}</span><strong>选择或拖拽插件 zip</strong><small>需包含 .zcode-plugin / .claude-plugin / .codex-plugin 的 plugin.json；纯 SKILL.md 需先封装为插件</small></label><input id="import-file" type="file" accept=".zip" hidden data-import-file></div>
      <div class="form-grid"><div class="field"><label for="import-key">对象键</label><input class="input mono" id="import-key" data-import-key placeholder="plugin-packages/name/1.0.0/name-1.0.0.zip"></div><div class="field"><label for="import-category">分类（可选）</label><input class="input" id="import-category" data-import-category placeholder="例如 文档" maxlength="32"></div></div>
      <div class="validation-panel" data-import-validation hidden></div>
      <div class="form-error" data-import-error hidden></div>
    </div>
    <div class="admin-dialog-foot"><span class="foot-hint" data-import-hint>校验失败不会写入草稿</span><span class="spacer"></span><button type="button" class="btn" data-dialog-close>取消</button><button type="button" class="btn primary" data-import-submit disabled>校验并导入</button></div>
  </dialog>`;
}

function renderPackageUploadDialog({ canManage }) {
  if (!canManage) return "";
  return `<dialog class="admin-dialog" id="package-upload-dialog" data-auto-open-now aria-labelledby="package-upload-title">
    <div class="admin-dialog-head"><div><h2 id="package-upload-title">上传插件包</h2><p>只上传 zip，不修改目录；上传后自动校验清单与 sha256。</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div>
    <div class="admin-dialog-body"><div class="upload-drop"><label class="drop-zone" for="package-file"><span>${icon("upload", 18)}</span><strong>选择或拖拽插件 zip</strong><small>单个文件不超过 50 MB</small></label><input id="package-file" type="file" accept=".zip" hidden data-package-file></div><div class="field"><label for="package-key">对象键</label><input class="input mono" id="package-key" data-package-key placeholder="plugin-packages/manual/demo-1.0.0.zip"></div><div class="validation-panel" data-package-validation-panel hidden></div><div class="form-error" data-package-error hidden></div></div>
    <div class="admin-dialog-foot"><span class="foot-hint">失败时不会写入插件包列表</span><span class="spacer"></span><button type="button" class="btn" data-dialog-close>取消</button><button type="button" class="btn primary" data-package-submit disabled>上传并校验</button></div>
  </dialog>`;
}

function renderValidationDialog() {
  return `<dialog class="admin-dialog wide" id="package-validation-dialog" aria-labelledby="package-validation-title"><div class="admin-dialog-head"><div><h2 id="package-validation-title">插件包校验结果</h2><p data-validation-desc></p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div><div class="admin-dialog-body" data-validation-body></div><div class="admin-dialog-foot"><span class="spacer"></span><button type="button" class="btn" data-dialog-close>关闭</button></div></dialog>`;
}

export function renderPluginMarketplacePage({
  csrfToken,
  adminName,
  query,
  navCounts,
  overview,
  packages = [],
  origin = "",
  canManage,
}) {
  const search = query ?? new URLSearchParams();
  const editName = search.get("edit") ?? "";
  const safeOverview = {
    ...overview,
    plugins: Array.isArray(overview.plugins) ? overview.plugins : [],
    pendingChanges: Array.isArray(overview.pendingChanges) ? overview.pendingChanges : [],
    history: Array.isArray(overview.history) ? overview.history : [],
    assets: Array.isArray(overview.assets) ? overview.assets : [],
  };
  const editingEntry = editName
    ? (safeOverview.plugins.find((entry) => entry.name === editName) ?? null)
    : null;
  const isNew = search.get("new") === "1";
  const autoOpenEdit = Boolean(editingEntry) || isNew;
  const autoOpenPublish = search.get("publish") === "1" && safeOverview.pendingChanges.length > 0;
  const autoOpenImport = search.get("import") === "1";
  const autoOpenUpload = search.get("upload") === "1";
  const viewOverview = { ...safeOverview, publicOrigin: origin };
  const configured = safeOverview.configured !== false;
  const pendingCount = safeOverview.pendingChanges.length;
  const failedPackageCount = (packages ?? []).filter(
    (item) => item.validation && !item.validation.ok,
  ).length;
  const iconIssueCount = safeOverview.plugins.filter(
    (entry) => entry.icon && !entry.iconAvailable,
  ).length;
  const stats = miniStats([
    { iconName: "package", value: formatNumber(safeOverview.plugins.length), label: "插件条目" },
    {
      iconName: "checkCircle",
      value: formatNumber(safeOverview.publishedCount),
      label: "已发布",
      tone: "ok",
    },
    {
      iconName: "upload",
      value: formatNumber(pendingCount),
      label: "待发布",
      tone: pendingCount ? "warn" : "",
    },
    { iconName: "layers", value: formatNumber(packages.length), label: "插件包" },
    { iconName: "globe", value: formatNumber(safeOverview.assets.length), label: "市场资源" },
    {
      iconName: "alert",
      value: formatNumber(failedPackageCount + iconIssueCount),
      label: "待处理异常",
      tone: failedPackageCount + iconIssueCount ? "bad" : "ok",
    },
  ]);
  const tabs = [
    ["plugins", "插件目录", safeOverview.plugins.length],
    ["packages", "插件包", packages.length],
    ["assets", "市场资源", safeOverview.assets.length],
    ["history", "发布记录", safeOverview.history.length],
  ];
  const tabMarkup = tabs
    .map(
      ([key, label, count], index) =>
        `<button class="tab${index === 0 ? " active" : ""}" type="button" data-tab="${key}">${escapeHtml(label)}<span class="tab-count">${formatNumber(count)}</span></button>`,
    )
    .join("");
  return layout(
    { title: "插件市场", active: "plugin-marketplace", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "运营 / 插件市场",
      title: "插件市场",
      description: "维护内部插件目录与 zip 插件包；客户端只读取正式目录，发布后生效。",
      actions: `<a class="btn" href="/admin/plugin-marketplace">${icon("refresh", 14)}刷新</a>${canManage && configured ? `<a class="btn primary" href="/admin/plugin-marketplace?import=1&tab=plugins">${icon("upload", 14)}导入插件包</a>` : ""}`,
    })}
    ${renderStatusCard({ overview: viewOverview, packages, origin, canManage, csrfToken })}
    ${stats}
    <section class="card market-module"><div data-tabs><div class="tabs">${tabMarkup}</div>
      <div data-tab-panel="plugins">${renderPluginsPanel({ overview: viewOverview, origin, canManage, csrfToken })}</div>
      <div data-tab-panel="packages" hidden>${renderPackagesPanel({ packages, canManage, csrfToken })}</div>
      <div data-tab-panel="assets" hidden>${renderAssetsPanel({ overview: viewOverview, canManage, csrfToken })}</div>
      <div data-tab-panel="history" hidden>${renderHistoryPanel({ overview: viewOverview })}</div>
    </div></section>
    ${renderPluginDialog({ entry: isNew ? null : editingEntry, packages, canManage: canManage && configured, csrfToken, autoOpen: autoOpenEdit, origin })}
    ${renderPublishDialog({ overview: viewOverview, canManage: canManage && configured, csrfToken, autoOpen: autoOpenPublish })}
    ${autoOpenImport && configured ? renderImportDialog({ canManage }) : ""}
    ${autoOpenUpload ? renderPackageUploadDialog({ canManage }) : ""}
    ${renderValidationDialog()}`,
  );
}
