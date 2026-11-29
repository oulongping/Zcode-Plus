/** 管理端页面：模型配置、使用详情、审计与设置。 */
import {
  avatar,
  badge,
  buildDailyUsageSeries,
  emptyState,
  escapeAttr,
  escapeHtml,
  formatChange,
  formatCompact,
  formatDateTime,
  formatNumber,
  icon,
  miniStats,
  pageHead,
  pagination,
  renderCsrfField,
  statCard,
  statDelta,
  statusBadge,
  toneForAction,
} from "./admin-ui/components.mjs";
import { renderAdminLayout } from "./admin-layout.mjs";
import { formatDateInTimeZone, resolveAdminTimeZone, shiftDate } from "./admin-time.mjs";

function layout(options, content) {
  return renderAdminLayout({ ...options, content });
}

const CONFIG_TEMPLATE = {
  schemaVersion: 1,
  defaults: {},
  providers: [],
  features: {},
};

function targetLabel(targetType, targetId, { users, roles, organizations }) {
  if (targetType === "global") return "全部用户";
  if (targetType === "user") {
    const user = users.find((item) => item.id === targetId);
    return user ? `用户 · ${user.displayName || user.username}` : `用户 · ${targetId}`;
  }
  if (targetType === "role") {
    const role = roles.find((item) => item.id === targetId);
    return role ? `角色 · ${role.name}` : `角色 · ${targetId}`;
  }
  if (targetType === "organization") {
    const organization = organizations.find((item) => item.id === targetId);
    return organization ? `组织 · ${organization.name}` : `组织 · ${targetId}`;
  }
  return `${targetType} · ${targetId ?? ""}`;
}

function renderNewConfigDialog(csrfToken, canManageSecret = true) {
  const secretField = canManageSecret
    ? `<div class="field full"><label for="new-config-api-key">上游 API Key <button type="button" class="label-action" data-password-toggle="new-config-api-key">显示</button></label><input class="input" id="new-config-api-key" name="upstream_api_key" type="password" autocomplete="new-password" placeholder="sk-...（可选）"><span class="hint">使用 AES-256-GCM 加密保存，客户端不可见；创建后也可在「上游 Key」中更新。</span></div>`
    : "";
  return `<dialog class="admin-dialog wide" id="new-config-dialog" data-auto-open aria-labelledby="new-config-title">
    <div class="admin-dialog-head"><div><h2 id="new-config-title">新建模型配置</h2><p>先创建一个可编辑的初始配置，后续可在结构化编辑器中维护供应商、模型和推送。</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div>
    <div class="admin-dialog-body"><form id="new-config-form" method="post" action="/admin/model-configs"><div class="field-grid"><div class="field"><label for="new-config-name">配置名称</label><input class="input" id="new-config-name" name="name" maxlength="120" required placeholder="例如 生产模型"></div><div class="field"><label for="new-provider-id">供应商 ID</label><input class="input" id="new-provider-id" name="provider_id" required placeholder="例如 corp-openai"></div><div class="field"><label for="new-provider-name">供应商显示名</label><input class="input" id="new-provider-name" name="provider_display_name" placeholder="例如 Corp OpenAI"></div><div class="field"><label for="new-provider-url">上游 Base URL</label><input class="input" id="new-provider-url" name="upstream_base_url" required placeholder="https://api.example.com/v1"><span class="hint">Anthropic 请填到 <span class="mono">/v1</span> 层级，例如 https://api.anthropic.com/v1。</span></div><div class="field"><label for="new-model-id">默认模型 ID</label><input class="input" id="new-model-id" name="model_id" required placeholder="例如 gpt-4.1"></div><div class="field"><label for="new-model-name">模型显示名</label><input class="input" id="new-model-name" name="model_display_name" placeholder="例如 GPT-4.1"></div><div class="field"><label for="new-model-context">上下文窗口</label><input class="input" id="new-model-context" name="context_window" type="number" value="128000" min="1"></div><div class="field"><label for="new-model-max-output">最大输出 token</label><input class="input" id="new-model-max-output" name="max_output_tokens" type="number" value="8192" min="1"></div><div class="field"><label for="new-model-api-type">上游协议</label><div class="select-wrap"><select class="select" id="new-model-api-type" name="model_api_type"><option value="openai-chat-completions">OpenAI Chat Completions</option><option value="openai-responses">OpenAI Responses</option><option value="anthropic-messages">Anthropic Messages</option></select>${icon("chevronDown", 13)}</div></div>${secretField}<div class="field full"><span class="label">输入与能力</span><div class="check-row"><label class="check-chip"><input type="checkbox" name="supports_image">图片</label><label class="check-chip"><input type="checkbox" name="supports_video">视频</label><label class="check-chip"><input type="checkbox" name="supports_audio">音频</label><label class="check-chip"><input type="checkbox" name="supports_pdf">PDF</label><label class="check-chip"><input type="checkbox" name="supports_tool_call" checked>工具调用</label></div><div class="check-row" style="margin-top:8px"><span class="subtle" style="font-size:11px">思考等级</span><label class="check-chip"><input type="checkbox" name="reasoning_levels" value="disabled">关闭</label><label class="check-chip"><input type="checkbox" name="reasoning_levels" value="low">低</label><label class="check-chip"><input type="checkbox" name="reasoning_levels" value="high">高</label><label class="check-chip"><input type="checkbox" name="reasoning_levels" value="max">最大</label></div><span class="hint">不勾选思考等级表示该模型不支持思考。</span></div></div>${renderCsrfField(csrfToken)}</form></div>
    <div class="admin-dialog-foot"><button type="button" class="btn" data-dialog-close>取消</button><button class="btn primary" type="submit" form="new-config-form">创建并编辑</button></div>
  </dialog>`;
}

export function renderModelConfigsPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  configs,
  canWrite = true,
  canManageSecret = true,
}) {
  // 统计条与表格都来自 listModelConfigs 的当页查询结果，不额外取数。
  const activeId = query?.get?.("config") ?? "";
  const publishedCount = configs.filter((config) => config.status === "published").length;
  const draftCount = configs.filter((config) => config.status === "draft").length;
  const modelTotal = configs.reduce(
    (sum, config) =>
      sum + config.providers.reduce((count, provider) => count + provider.modelCount, 0),
    0,
  );
  const activeAssignmentTotal = configs.reduce(
    (sum, config) => sum + Number(config.activeAssignments ?? 0),
    0,
  );
  const rows = configs
    .map((config) => {
      const modelCount = config.providers.reduce(
        (count, provider) => count + provider.modelCount,
        0,
      );
      const activeAssignments = Number(config.activeAssignments ?? 0);
      return `<tr class="clickable${config.id === activeId ? " selected" : ""}" data-config-drawer="${escapeAttr(config.id)}" data-config-item data-config-name="${escapeAttr(config.name)}">
        <td><div class="cell-main"><a class="table-link" href="/admin/model-configs/${escapeAttr(config.id)}">${escapeHtml(config.name)}</a></div></td>
        <td>${statusBadge(config.status)}</td>
        <td class="mono">r${escapeHtml(String(config.revision))}</td>
        <td class="nowrap">${formatNumber(config.providers.length)} 供应商 · ${formatNumber(modelCount)} 模型</td>
        <td class="cell-muted nowrap hide-sm">${escapeHtml(formatDateTime(config.updatedAt))}</td>
        <td class="mono">${activeAssignments > 0 ? `${formatNumber(activeAssignments)} 条生效` : "-"}</td>
        <td class="table-actions"><a class="btn ghost sm" href="/admin/model-configs/${escapeAttr(config.id)}">详情</a></td>
      </tr>`;
    })
    .join("");
  return layout(
    { title: "模型配置", active: "model-configs", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "模型服务 / 模型配置",
      title: "模型配置",
      description: "结构化维护供应商与模型，发布后按目标推送到客户端。点击行打开详情抽屉。",
      actions: canWrite
        ? `<button class="btn primary" type="button" data-open-dialog="new-config-dialog">${icon("plus", 14)}新建配置</button>`
        : "",
    })}
    ${miniStats([
      { iconName: "sliders", value: formatNumber(configs.length), label: "配置数" },
      { iconName: "check", tone: "ok", value: formatNumber(publishedCount), label: "已发布" },
      { iconName: "edit", tone: "warn", value: formatNumber(draftCount), label: "草稿" },
      { iconName: "layers", value: formatNumber(modelTotal), label: "模型总数" },
      { iconName: "zap", value: formatNumber(activeAssignmentTotal), label: "生效推送数" },
    ])}
    <div class="card filter-card"><div class="toolbar" style="flex:1">
      <div class="input-icon-wrap grow" style="flex:1 1 240px">${icon("search", 14)}<input class="input" id="config-search" placeholder="搜索配置名称" data-config-search></div>
      <span class="muted" style="font-size:11.5px">共 ${formatNumber(configs.length)} 个配置</span>
    </div></div>
    <section class="card" style="margin-top:14px"><div class="table-wrap"><table class="lt-table"><thead><tr><th>配置</th><th>状态</th><th>revision</th><th>供应商与模型</th><th class="hide-sm">更新时间</th><th>生效推送</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="7">${emptyState("暂无配置", "创建配置并发布后，客户端会收到模型清单。")}</td></tr>`}</tbody></table></div></section>
    ${canWrite ? renderNewConfigDialog(csrfToken, canManageSecret) : ""}`,
  );
}

export function renderModelConfigDetailPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  detail,
  users = [],
  roles = [],
  organizations = [],
  canWrite = true,
  canPublish = true,
  canManageSecret = true,
}) {
  const { config } = detail;
  return layout(
    {
      title: `模型配置 ${config.name}`,
      active: "model-configs",
      adminName,
      csrfToken,
      query,
      navCounts,
    },
    `${pageHead({
      eyebrow: "模型服务 / 模型配置",
      title: config.name,
      description: `revision ${escapeHtml(String(config.revision))} · 更新于 ${escapeHtml(formatDateTime(config.updatedAt))}`,
      actions: `<a class="btn" href="/admin/model-configs">${icon("arrowLeft", 14)}返回配置</a>`,
    })}
    ${renderModelConfigDetailSection({
      csrfToken,
      detail,
      users,
      roles,
      organizations,
      canWrite,
      canPublish,
      canManageSecret,
    })}`,
  );
}

export function renderModelConfigDrawer({
  csrfToken,
  detail,
  users = [],
  roles = [],
  organizations = [],
  canWrite = true,
  canPublish = true,
  canManageSecret = true,
}) {
  const { config } = detail;
  // 抽屉只换容器：详情头部、结构化编辑器与各 tab 与独立详情页共用同一渲染。
  return `<div data-drawer-template data-title="${escapeAttr(config.name)}" data-subtitle="${escapeAttr(`revision ${config.revision} · 更新于 ${formatDateTime(config.updatedAt)}`)}">
    ${renderModelConfigDetailInner({
      csrfToken,
      detail,
      users,
      roles,
      organizations,
      canWrite,
      canPublish,
      canManageSecret,
    })}
  </div>`;
}

function configHeader(config, { csrfToken, canWrite, canPublish }) {
  const archived = config.status === "archived";
  const published = config.status === "published";
  return `<div class="detail-head">
    <div style="min-width:0">
      <div class="detail-title"><input class="config-header-name" id="config-name" value="${escapeAttr(config.name)}" maxlength="120"${canWrite && !archived ? "" : " disabled"}><span data-config-status>${statusBadge(config.status)}</span><span class="badge mono" data-config-revision>revision ${escapeHtml(String(config.revision))}</span></div>
      <div class="detail-meta"><span>更新于 ${escapeHtml(formatDateTime(config.updatedAt))}</span><span>·</span><span class="mono">${escapeHtml(config.id)}</span></div>
    </div>
    <div class="detail-actions">
      <div class="seg">${[
        ["structured", "结构化", "list"],
        ["json", "JSON", "terminal"],
      ]
        .map(
          ([mode, label, iconName]) =>
            `<button type="button" class="${mode === "structured" ? "active" : ""}" data-config-mode="${mode}">${icon(iconName, 12)}${label}</button>`,
        )
        .join("")}</div>
      ${canWrite && !archived ? `<button class="btn" type="button" data-config-save disabled>${icon("check", 13)}保存草稿</button>` : ""}
      ${canPublish && !archived ? `<form class="inline-form" method="post" action="/admin/model-configs/${escapeAttr(config.id)}/publish" data-confirm-title="发布模型配置" data-confirm-description="发布后已连接的客户端会在下次同步时收到新版本。" data-confirm-label="确认发布">${renderCsrfField(csrfToken)}<button class="btn primary" type="submit" data-config-publish data-published="${published ? "true" : "false"}"${published ? " disabled" : ""}>${icon("zap", 13)}${published ? "已发布" : "发布"}</button></form>` : ""}
      ${canPublish && !archived ? `<form class="inline-form" method="post" action="/admin/model-configs/${escapeAttr(config.id)}/archive" data-confirm-title="归档模型配置" data-confirm-description="归档后将撤销全部推送，客户端回退到上一生效配置。此操作不可撤销。" data-confirm-label="确认归档" data-confirm-text="${escapeAttr(config.name)}" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<button class="btn danger sm" type="submit">${icon("trash", 13)}归档</button></form>` : ""}
    </div>
  </div>
  ${archived ? `<div class="detail-banner info">${icon("lock", 13)}此配置已归档，只读；所有推送已撤销。</div>` : ""}
  <div class="detail-banner warning" data-config-dirty-bar hidden>${icon("alert", 13)}有未保存的修改。发布前需要先保存草稿。</div>`;
}

function renderModelConfigDetailSection({
  csrfToken,
  detail,
  users,
  roles,
  organizations,
  canWrite = true,
  canPublish = true,
  canManageSecret = true,
}) {
  return `<section class="card detail-card" data-config-id="${escapeAttr(detail.config.id)}">${renderModelConfigDetailInner(
    {
      csrfToken,
      detail,
      users,
      roles,
      organizations,
      canWrite,
      canPublish,
      canManageSecret,
    },
  )}</section>`;
}

function renderModelConfigDetailInner({
  csrfToken,
  detail,
  users,
  roles,
  organizations,
  canWrite = true,
  canPublish = true,
  canManageSecret = true,
}) {
  const { config, revisions, assignments, secrets } = detail;
  const activeAssignments = assignments.filter((assignment) => !assignment.revokedAt);
  const history = assignments.filter((assignment) => assignment.revokedAt);
  const archived = config.status === "archived";
  const editor = canWrite && !archived;
  const secretRows = secrets
    .map(
      (secret) =>
        `<tr><td><div class="cell-title">${escapeHtml(secret.displayName)}</div><div class="cell-sub mono">${escapeHtml(secret.providerId)}</div></td><td class="mono" data-secret-hint="${escapeAttr(secret.providerId)}">${secret.hint ? escapeHtml(secret.hint) : "—"}</td><td data-secret-status="${escapeAttr(secret.providerId)}">${secret.hint ? badge("已配置", "success", true) : badge("未配置", "warning", true)}</td><td class="table-actions">${canManageSecret ? `<button class="btn sm" type="button" data-secret-provider="${escapeAttr(secret.providerId)}">${icon("key", 12)}更新 Key</button>` : ""}</td></tr>`,
    )
    .join("");
  const providerOptions = secrets.map(
    (secret) =>
      `<option value="${escapeAttr(secret.providerId)}">${escapeHtml(secret.displayName)} · ${escapeHtml(secret.providerId)}</option>`,
  );
  const assignmentRows = activeAssignments
    .map(
      (assignment) =>
        `<tr><td><span class="cell-title">${escapeHtml(targetLabel(assignment.targetType, assignment.targetId, { users, roles, organizations }))}</span></td><td>${badge(assignment.targetType)}</td><td class="mono">${formatNumber(assignment.priority)}</td><td class="cell-muted">${escapeHtml(formatDateTime(assignment.createdAt))}</td><td class="table-actions">${canPublish ? `<form class="inline-form" method="post" action="/admin/model-config-assignments/${escapeAttr(assignment.id)}/revoke" data-confirm-title="撤销推送" data-confirm-description="目标会回退到上一生效配置。" data-confirm-label="撤销推送" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<input type="hidden" name="config_id" value="${escapeAttr(config.id)}"><button class="btn ghost sm" type="submit">撤销</button></form>` : ""}</td></tr>`,
    )
    .join("");
  const historyRows = history
    .map(
      (assignment) =>
        `<tr><td>${escapeHtml(targetLabel(assignment.targetType, assignment.targetId, { users, roles, organizations }))}</td><td>${badge(assignment.targetType)}</td><td class="cell-muted">${escapeHtml(formatDateTime(assignment.revokedAt))}</td></tr>`,
    )
    .join("");
  const revisionRows = revisions
    .map(
      (revision, index) =>
        `<div class="timeline-item${index === 0 ? " current" : ""}"><span class="timeline-dot"></span><div class="timeline-main"><div class="timeline-title"><span>revision ${escapeHtml(String(revision.revision))}</span>${index === 0 ? badge("当前版本", "success") : ""}</div><div class="timeline-sub">${escapeHtml(revision.publishedUsername ? `发布人 ${revision.publishedUsername}` : "配置版本")}</div><div class="timeline-meta">${escapeHtml(formatDateTime(revision.publishedAt))}</div></div>${index === 0 || !canPublish ? "" : `<form class="inline-form" method="post" action="/admin/model-configs/${escapeAttr(config.id)}/rollback" data-confirm-title="回滚配置" data-confirm-description="回滚到 revision ${escapeHtml(String(revision.revision))} 后仍处于草稿状态，需要重新发布。" data-confirm-label="回滚" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<input type="hidden" name="revision" value="${escapeHtml(String(revision.revision))}"><button class="btn sm" type="submit">回滚</button></form>`}</div>`,
    )
    .join("");
  const targetOptions = [
    `<optgroup label="全部">${`<option value="global">全部用户（global）</option>`}</optgroup>`,
    `<optgroup label="角色">${roles.map((role) => `<option value="role:${escapeAttr(role.id)}">角色 · ${escapeHtml(role.name)}</option>`).join("")}</optgroup>`,
    `<optgroup label="组织">${organizations.map((organization) => `<option value="organization:${escapeAttr(organization.id)}">组织 · ${escapeHtml(organization.name)}</option>`).join("")}</optgroup>`,
    `<optgroup label="用户">${users.map((user) => `<option value="user:${escapeAttr(user.id)}">用户 · ${escapeHtml(user.displayName || user.username)}</option>`).join("")}</optgroup>`,
  ].join("");
  return `
      ${configHeader(config, { csrfToken, canWrite, canPublish })}
      <div data-tabs data-config-editor-tabs>
        <div class="tabs">${[
          ["schema", "供应商与模型"],
          ["targets", "推送到客户端"],
          ["revisions", "版本历史"],
          ["secrets", "上游 Key"],
        ]
          .map(
            ([key, label], index) =>
              `<button class="tab${index === 0 ? " active" : ""}" type="button" data-tab="${key}">${label}</button>`,
          )
          .join("")}</div>
        <div class="detail-body" data-tab-panel="schema">
          <div id="model-config-editor" data-config-id="${escapeAttr(config.id)}" data-assignment-count="${activeAssignments.length}" data-can-write="${editor ? "true" : "false"}" data-can-publish="${canPublish ? "true" : "false"}" data-can-manage-secret="${canManageSecret ? "true" : "false"}">
            <noscript><div class="form-error">需要启用 JavaScript 才能使用结构化编辑器；请使用下面的 JSON 表单。</div></noscript>
          </div>
          <textarea id="model-config-data" hidden>${escapeHtml(JSON.stringify(config.configJson ?? CONFIG_TEMPLATE))}</textarea>
          <textarea id="model-config-secret-hints" hidden>${escapeHtml(JSON.stringify(Object.fromEntries(secrets.map((secret) => [secret.providerId, secret.hint ?? null]))))}</textarea>
          <noscript><form method="post" action="/admin/model-configs/${escapeAttr(config.id)}/update" style="margin-top:14px"><div class="field"><label for="fallback-name">配置名称</label><input class="input" id="fallback-name" name="name" value="${escapeAttr(config.name)}" required></div><div class="field"><label for="fallback-json">配置 JSON</label><textarea class="textarea" id="fallback-json" name="config_json" rows="18" required>${escapeHtml(JSON.stringify(config.configJson ?? CONFIG_TEMPLATE, null, 2))}</textarea></div><div class="form-actions"><span class="spacer"></span><button class="btn primary" type="submit">保存</button></div>${renderCsrfField(csrfToken)}</form></noscript>
        </div>
        <div class="detail-body" data-tab-panel="targets" hidden>
          <div class="detail-section"><div class="section-head"><div><h3>推送到客户端</h3><p>按账号、角色或组织推送整份配置；同一目标同时只有一条生效推送，重新推送会自动撤销旧推送。</p></div>${badge(`当前 ${activeAssignments.length} 条`, "outline")}</div>
            ${canPublish ? `<form method="post" action="/admin/model-configs/${escapeAttr(config.id)}/assignments" class="target-row"><div class="field"><label for="target">目标</label><div class="select-wrap"><select class="select" id="target" name="target" style="width:100%">${targetOptions}</select>${icon("chevronDown", 13)}</div></div><div class="field priority"><label for="priority">优先级</label><input class="input" id="priority" name="priority" type="number" value="0" min="0"></div><button class="btn primary" type="submit"${config.status === "published" ? "" : " disabled"}>${icon("zap", 13)}推送</button>${renderCsrfField(csrfToken)}</form>${config.status === "published" ? "" : '<p class="section-note">只有已发布的配置才能推送。</p>'}` : '<p class="muted">当前账号没有推送权限。</p>'}
          </div>
          <div class="detail-section"><div class="section-head"><div><h3>生效推送</h3><p>优先级 user &gt; organization &gt; role &gt; global。</p></div></div><div class="table-wrap"><table><thead><tr><th>目标</th><th>类型</th><th>优先级</th><th>时间</th><th></th></tr></thead><tbody>${assignmentRows || `<tr><td colspan="5">${emptyState("暂无生效推送", "选择目标并推送后，客户端会在下次同步时生效。")}</td></tr>`}</tbody></table></div></div>
          ${historyRows ? `<div class="detail-section"><div class="section-head"><div><h3>已撤销</h3></div></div><div class="table-wrap"><table><thead><tr><th>目标</th><th>类型</th><th>撤销时间</th></tr></thead><tbody>${historyRows}</tbody></table></div></div>` : ""}
        </div>
        <div class="detail-body" data-tab-panel="revisions" hidden><div class="timeline">${revisionRows || emptyState("尚未发布", "发布后这里会显示版本历史。")}</div></div>
        <div class="detail-body" data-tab-panel="secrets" hidden>
          <div class="detail-section"><div class="section-head"><div><h3>上游 Key</h3><p>使用 AES-256-GCM 加密保存；页面只显示摘要，客户端永远拿不到完整 Key。</p></div>${badge("加密存储", "success", true)}</div><div class="table-wrap"><table><thead><tr><th>供应商</th><th>Key 摘要</th><th>状态</th><th></th></tr></thead><tbody>${secretRows || `<tr><td colspan="4">${emptyState("配置中没有供应商", "先在「供应商与模型」中添加供应商。")}</td></tr>`}</tbody></table></div></div>
          ${canManageSecret ? `<div class="detail-section"><div class="section-head"><div><h3>更新 Key</h3><p>保存后立即生效，只保存密文。</p></div></div>${providerOptions ? `<form method="post" action="/admin/model-configs/${escapeAttr(config.id)}/secrets" class="target-row"><div class="field"><label for="secret-provider">供应商</label><div class="select-wrap"><select class="select" id="secret-provider" name="provider_id" style="width:100%">${providerOptions}</select>${icon("chevronDown", 13)}</div></div><div class="field"><label for="secret">上游 API Key</label><input class="input" id="secret" name="secret" type="password" placeholder="输入新的 Key" required></div><button class="btn primary" type="submit">保存 Key</button>${renderCsrfField(csrfToken)}</form>` : '<p class="muted">配置中没有供应商。</p>'}</div>` : ""}
        </div>
      </div>`;
}

function usageHref(filters, metric, overrides = {}) {
  const params = new URLSearchParams();
  const from = overrides.from ?? filters.from;
  const to = overrides.to ?? filters.to;
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  if (filters.accountId) params.set("account_id", filters.accountId);
  if (filters.source) params.set("source", filters.source);
  if ((overrides.metric ?? metric) === "requests") params.set("metric", "requests");
  return `/admin/usage?${params.toString()}`;
}

function usageRangeSeg(filters, metric) {
  const timeZone = filters.timeZone || resolveAdminTimeZone();
  const today = formatDateInTimeZone(new Date(), timeZone);
  const presets = [
    { key: "today", label: "今天", from: today, to: today },
    { key: "7d", label: "7 天", from: shiftDate(today, -6), to: today },
    { key: "30d", label: "30 天", from: shiftDate(today, -29), to: today },
  ];
  const active =
    presets.find((preset) => preset.from === filters.from && preset.to === filters.to)?.key ??
    "custom";
  return `<div class="seg">${presets
    .map(
      (preset) =>
        `<a class="${active === preset.key ? "active" : ""}" href="${escapeAttr(usageHref(filters, metric, preset))}">${preset.label}</a>`,
    )
    .join(
      "",
    )}<a class="${active === "custom" ? "active" : ""}" href="${escapeAttr(usageHref(filters, metric))}">自定义</a></div>`;
}

function statCardWithChange({
  label,
  value,
  iconName,
  current,
  previous,
  hint,
  spark,
  sparkColor,
}) {
  const change = formatChange(current, previous);
  return statCard({
    label,
    value,
    iconName,
    delta: change ? statDelta(change.text, change.direction) : statDelta(hint),
    spark,
    sparkColor,
  });
}

function renderUsageTopList(rows, { emptyTitle, emptyDescription, mono = false, name, value }) {
  if (!rows.length) return emptyState(emptyTitle, emptyDescription);
  const max = Math.max(...rows.map((row) => Number(value(row)) || 0), 1);
  return `<div class="top-list">${rows
    .map((row, index) => {
      const rowName = name(row);
      const rowValue = Number(value(row)) || 0;
      return `<div class="top-row"><span class="top-name${mono ? " mono" : ""}" title="${escapeAttr(rowName)}">${escapeHtml(rowName)}</span><span class="progress${index % 2 ? " p2" : ""}"><span style="width:${Math.round((rowValue / max) * 100)}%"></span></span><span class="top-value">${formatCompact(rowValue)}</span></div>`;
    })
    .join("")}</div>`;
}

function renderQuotaUsage(rows) {
  const filtered = rows.filter((row) => Number(row.dailyTokenLimit) > 0);
  if (!filtered.length) {
    return emptyState("未设置角色配额", "在角色详情中配置每日 token 上限后，这里会显示使用进度。");
  }
  return `<div class="top-list">${filtered
    .map((row, index) => {
      const limit = Number(row.dailyTokenLimit);
      const used = Number(row.usedTokens);
      const percent = Math.min(Math.round((used / limit) * 100), 100);
      return `<div class="top-row"><span class="top-name" title="${escapeAttr(row.name)}">${escapeHtml(row.name)}</span><span class="progress${index % 2 ? " p2" : ""}"><span style="width:${percent}%;background:${percent > 75 ? "var(--warning)" : "var(--chart-2)"}"></span></span><span class="top-value">${formatCompact(used)} / ${formatCompact(limit)}</span></div>`;
    })
    .join("")}</div>`;
}

function renderUsageBars(daily, metric) {
  if (!daily.length) return "";
  const isRequests = metric === "requests";
  const totals = daily.map((row) =>
    Number(
      isRequests ? row.requests : Number(row.inputTokens ?? 0) + Number(row.outputTokens ?? 0),
    ),
  );
  if (!totals.some((value) => value > 0)) {
    return emptyState("暂无数据", "调整筛选范围或等待网关产生用量。");
  }
  const max = Math.max(...totals, 1);
  return `<div class="chart-bars">${daily
    .map((row) => {
      const input = Number(row.inputTokens ?? 0);
      const output = Number(row.outputTokens ?? 0);
      const total = Number(isRequests ? row.requests : input + output);
      const height = Math.max(4, Math.round((total / max) * 100));
      const inputPercent = total ? Math.round((input / total) * 100) : 0;
      const outputPercent = total ? 100 - inputPercent : 0;
      const title = isRequests
        ? `${row.date} · ${formatNumber(total)} 请求`
        : `${row.date} · ${formatCompact(total)} token`;
      return `<div class="bar-col"><div class="bar-stack" style="height:${height}%" title="${escapeAttr(title)}"><div class="bar-out" style="height:${outputPercent}%"></div><div class="bar-in" style="height:${isRequests ? 100 : inputPercent}%"></div></div><span class="bar-label">${escapeHtml(String(row.date).slice(5))}</span></div>`;
    })
    .join("")}</div>`;
}

function renderUsageSourceSplit(bySource) {
  const items = [
    {
      key: "gateway",
      label: "网关",
      description: "经 /gateway/v1 转发的托管模型请求",
      data: bySource?.gateway ?? {},
    },
    {
      key: "client",
      label: "客户端上报",
      description: "本地 Agent 的已完成用量（非托管 Provider）",
      data: bySource?.client ?? {},
    },
  ];
  const totalTokens = items.reduce((sum, item) => sum + Number(item.data.totalTokens ?? 0), 0);
  const totalRequests = items.reduce((sum, item) => sum + Number(item.data.requests ?? 0), 0);
  return `<div class="source-split">${items
    .map((item) => {
      const tokens = Number(item.data.totalTokens ?? 0);
      const requests = Number(item.data.requests ?? 0);
      const tokenShare = totalTokens > 0 ? Math.round((tokens / totalTokens) * 100) : 0;
      const requestShare = totalRequests > 0 ? Math.round((requests / totalRequests) * 100) : 0;
      return `<div class="source-item"><div class="source-head"><span class="source-title">${badge(item.label, item.key === "gateway" ? "success" : "")}</span><span class="source-share">${totalTokens > 0 ? `${tokenShare}% token` : "—"}</span></div><div class="progress${item.key === "gateway" ? "" : " p2"}"><span style="width:${tokenShare}%"></span></div><div class="source-meta">${formatCompact(tokens)} token · ${formatNumber(requests)} 请求${totalRequests > 0 ? `（${requestShare}%）` : ""}</div><div class="source-desc">${item.description}</div></div>`;
    })
    .join("")}</div>`;
}

export function renderUsagePage({ csrfToken, adminName, query, navCounts, report, accounts }) {
  const {
    filters,
    summary,
    previousSummary,
    bySource,
    daily,
    users,
    models,
    events,
    totalEvents,
    page,
    pageSize,
    roleUsageToday,
  } = report;
  const previous = previousSummary ?? {};
  const timeZone = filters.timeZone || resolveAdminTimeZone();
  const series = buildDailyUsageSeries(daily, filters.from, filters.to);
  const metric = query?.get("metric") === "requests" ? "requests" : "tokens";
  const accountOptions = accounts
    .map(
      (account) =>
        `<option value="${escapeAttr(account.id)}"${filters.accountId === account.id ? " selected" : ""}>${escapeHtml(account.displayName || account.username)}</option>`,
    )
    .join("");
  const estimatedPercent =
    summary.totalTokens > 0 ? (summary.estimatedTokens / summary.totalTokens) * 100 : 0;
  const estimatedRatioSpark = series.map((row) =>
    Number(row.totalTokens) > 0 ? (Number(row.estimatedTokens) / Number(row.totalTokens)) * 100 : 0,
  );
  const cards = [
    statCardWithChange({
      label: "总 Token",
      value: formatCompact(summary.totalTokens),
      iconName: "zap",
      current: summary.totalTokens,
      previous: previous.totalTokens,
      hint: "输入与输出合计",
      spark: series.map((row) => row.totalTokens),
    }),
    statCardWithChange({
      label: "输入 Token",
      value: formatCompact(summary.inputTokens),
      iconName: "arrowUpRight",
      current: summary.inputTokens,
      previous: previous.inputTokens,
      hint: "提示词与上下文",
      spark: series.map((row) => row.inputTokens),
    }),
    statCardWithChange({
      label: "输出 Token",
      value: formatCompact(summary.outputTokens),
      iconName: "arrowLeft",
      current: summary.outputTokens,
      previous: previous.outputTokens,
      hint: "模型生成",
      spark: series.map((row) => row.outputTokens),
    }),
    statCardWithChange({
      label: "请求数",
      value: formatNumber(summary.requests),
      iconName: "activity",
      current: summary.requests,
      previous: previous.requests,
      hint: "网关与客户端上报",
      spark: series.map((row) => row.requests),
    }),
    statCard({
      label: "活跃用户",
      value: formatNumber(summary.activeUsers),
      iconName: "users",
      hint: `活跃 ${formatNumber(summary.activeUsers)} / ${formatNumber(navCounts?.users ?? 0)}`,
      spark: series.map((row) => row.activeUsers),
    }),
    statCard({
      label: "估算占比",
      value: `${estimatedPercent.toFixed(1)}%`,
      iconName: "alert",
      hint: "上游未返回 usage 时按字符估算",
      spark: estimatedRatioSpark,
      sparkColor: "var(--chart-4)",
    }),
  ].join("");
  const eventRows = events
    .map((event) => {
      const tone =
        event.statusCode == null
          ? ""
          : event.statusCode >= 500
            ? "danger"
            : event.statusCode === 429
              ? "warning"
              : "success";
      return `<tr><td class="cell-muted nowrap">${escapeHtml(formatDateTime(event.reportedAt).slice(5))}</td><td>${escapeHtml(event.username)}</td><td class="hide-sm">${badge(event.source === "gateway" ? "网关" : "客户端")}</td><td class="mono">${escapeHtml(`${event.providerId}/${event.modelId}`)}</td><td class="mono">${formatNumber(event.totalTokens)}${event.estimated ? ` ${badge("估算", "warning")}` : ""}</td><td>${event.statusCode == null ? "-" : badge(String(event.statusCode), tone)}</td><td class="cell-muted hide-sm">${event.latencyMs == null ? "-" : `${formatNumber(event.latencyMs)} ms`}</td></tr>`;
    })
    .join("");
  const exportQuery = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) exportQuery.set(key, String(value));
  }
  const eventOffset = (page - 1) * pageSize;
  const pageFooter =
    pagination({
      total: totalEvents,
      limit: pageSize,
      offset: eventOffset,
      basePath: "/admin/usage",
      extraParams: {
        from: filters.from,
        to: filters.to,
        account_id: filters.accountId,
        source: filters.source,
        metric: metric === "requests" ? "requests" : "",
      },
    }) ||
    `<div class="table-footer"><span class="total">共 ${formatNumber(totalEvents)} 条 · 第 1 / 1 页</span></div>`;
  const legend =
    metric === "requests"
      ? '<div class="chart-legend"><span><span class="legend-dot" style="background:var(--chart-1)"></span>请求</span></div>'
      : '<div class="chart-legend"><span><span class="legend-dot" style="background:var(--chart-1)"></span>输入</span><span><span class="legend-dot" style="background:var(--chart-3)"></span>输出</span></div>';
  return layout(
    { title: "使用详情", active: "usage", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "模型服务 / 使用详情",
      title: "使用详情",
      description: "网关与客户端上报的用量、Top 用户和模型分布。",
      actions: `<a class="btn" href="/admin/usage/export?${exportQuery.toString()}">${icon("download", 14)}导出 CSV</a>`,
    })}
    <div class="card filter-card">${usageRangeSeg(filters, metric)}<form method="get" action="/admin/usage" class="toolbar" style="flex:1"><input class="input" id="from" name="from" type="date" aria-label="开始日期" value="${escapeAttr(filters.from ?? "")}" style="width:132px"><span class="subtle">—</span><input class="input" id="to" name="to" type="date" aria-label="结束日期" value="${escapeAttr(filters.to ?? "")}" style="width:132px"><div class="select-wrap"><select class="select" name="account_id" aria-label="用户" style="width:130px"><option value="">全部用户</option>${accountOptions}</select>${icon("chevronDown", 13)}</div><div class="select-wrap"><select class="select" name="source" aria-label="来源" style="width:130px"><option value="">全部来源</option><option value="gateway"${filters.source === "gateway" ? " selected" : ""}>网关</option><option value="client"${filters.source === "client" ? " selected" : ""}>客户端上报</option></select>${icon("chevronDown", 13)}</div>${metric === "requests" ? '<input type="hidden" name="metric" value="requests">' : ""}<button class="btn primary" type="submit">筛选</button><span class="spacer"></span><span class="muted" style="font-size:11.5px">${escapeHtml(filters.from)} 至 ${escapeHtml(filters.to)} · ${escapeHtml(timeZone)}</span></form></div>
    <div class="stat-grid six">${cards}</div>
    <section class="card" style="margin-top:14px"><div class="card-head"><div><h2 class="card-title">来源构成</h2><p class="card-desc">网关与客户端上报分开展示；筛选来源后上方卡片只统计所选来源</p></div>${badge(timeZone)}</div><div class="card-body">${renderUsageSourceSplit(bySource)}</div></section>
    <div class="dash-grid"><section class="card"><div class="card-head"><div><h2 class="card-title">用量趋势</h2><p class="card-desc">${metric === "requests" ? "按日聚合，请求数" : "按日聚合，输入与输出 token"}</p></div><div class="seg"><a class="${metric === "tokens" ? "active" : ""}" href="${escapeAttr(usageHref(filters, "tokens"))}">Token</a><a class="${metric === "requests" ? "active" : ""}" href="${escapeAttr(usageHref(filters, "requests"))}">请求</a></div></div><div class="card-body">${renderUsageBars(series, metric)}${legend}</div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">Top 模型</h2><p class="card-desc">按 token 排序</p></div></div><div class="card-body">${renderUsageTopList(models, { emptyTitle: "暂无模型用量", emptyDescription: "还没有模型产生用量。", mono: true, name: (row) => `${row.providerId}/${row.modelId}`, value: (row) => row.totalTokens })}</div></section></div>
    <div class="split-layout two-col"><section class="card"><div class="card-head"><div><h2 class="card-title">Top 用户</h2><p class="card-desc">按 token 排序</p></div></div><div class="card-body">${renderUsageTopList(users, { emptyTitle: "暂无用户用量", emptyDescription: "还没有用户产生用量。", name: (row) => row.displayName || row.username, value: (row) => row.totalTokens })}</div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">配额使用</h2><p class="card-desc">今日 token / 角色上限（UTC 日界）</p></div></div><div class="card-body">${renderQuotaUsage(roleUsageToday ?? [])}</div></section></div>
    <section class="card" style="margin-top:14px"><div class="card-head"><div><h2 class="card-title">最近明细</h2><p class="card-desc">网关与客户端上报记录</p></div>${badge(timeZone)}</div><div class="table-wrap"><table><thead><tr><th>时间</th><th>用户</th><th class="hide-sm">来源</th><th>模型</th><th>Token</th><th>状态</th><th class="hide-sm">延迟</th></tr></thead><tbody>${eventRows || `<tr><td colspan="7">${emptyState("暂无数据", "网关或客户端上报后会显示明细。")}</td></tr>`}</tbody></table></div>${pageFooter}</section>`,
  );
}

export function renderAuditPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  logs,
  limit,
  offset,
  total,
}) {
  const rows = logs
    .map((log) => {
      const tone = toneForAction(log.action);
      return `<tr class="clickable" data-audit-detail="${escapeAttr(JSON.stringify(log.detail ?? {}))}" data-audit-title="${escapeAttr(log.action)}" data-audit-subtitle="${escapeAttr(formatDateTime(log.createdAt))}" data-audit-actor="${escapeAttr(log.actorUsername ?? "-")}" data-audit-action="${escapeAttr(log.action)}" data-audit-target="${escapeAttr(`${log.targetType ?? ""} ${log.targetId ?? ""}`.trim())}" data-audit-ip="${escapeAttr(log.ip ?? "-")}"><td class="cell-muted nowrap">${escapeHtml(formatDateTime(log.createdAt))}</td><td><div class="cell-main">${avatar(log.actorUsername ?? "-", 24)}<span>${escapeHtml(log.actorUsername ?? "-")}</span></div></td><td class="mono-cell">${escapeHtml(log.action)}</td><td>${badge(log.action.split(".")[0] ?? "system", tone)}</td><td class="cell-muted">${escapeHtml(log.targetType ?? "")} ${escapeHtml(log.targetId ?? "")}</td><td class="cell-muted hide-sm mono">${escapeHtml(log.ip ?? "-")}</td></tr>`;
    })
    .join("");
  const pages = Math.max(1, Math.ceil((total ?? logs.length) / limit));
  const current = Math.floor(offset / limit) + 1;
  return layout(
    { title: "审计日志", active: "audit", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "系统 / 审计日志",
      title: "审计日志",
      description: "所有管理操作与登录事件的完整记录。点击行查看详情。",
      actions: `<a class="btn" href="/admin/audit">${icon("refresh", 14)}刷新</a>`,
    })}
    <section class="card"><div class="card-head"><div><h2 class="card-title">操作记录</h2><p class="card-desc">共 ${formatNumber(total ?? logs.length)} 条</p></div></div><div class="table-wrap"><table><thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>类型</th><th>目标</th><th class="hide-sm">IP</th></tr></thead><tbody>${rows || `<tr><td colspan="6">${emptyState("暂无审计记录", "管理操作会记录在这里。")}</td></tr>`}</tbody></table></div><div class="table-footer"><span class="total">第 ${current} / ${pages} 页</span><span class="spacer"></span><div class="pages">${offset > 0 ? `<a class="page-btn" href="/admin/audit?offset=${Math.max(offset - limit, 0)}">上一页</a>` : ""}${offset + limit < (total ?? logs.length) ? `<a class="page-btn" href="/admin/audit?offset=${offset + limit}">下一页</a>` : ""}</div></div></section>`,
  );
}

export function renderSettingsPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  retention,
  clientPresence = { activeMinutes: 5, idleMinutes: 30 },
  deploymentLinks = {},
  effectiveLinks = {},
  feedbackNotification = {},
  canWrite = true,
}) {
  const linkLabels = [
    ["docsUrl", "产品文档"],
    ["communityUrl", "社区"],
    ["feedbackUrl", "反馈表单"],
    ["termsUrl", "使用条款"],
    ["privacyUrl", "隐私说明"],
  ];
  const hasLinkOverrides = linkLabels.some(
    ([name]) => String(deploymentLinks[name] ?? "").trim().length > 0,
  );
  const linkRows = linkLabels
    .map(([name, label]) => {
      const url = String(effectiveLinks[name] ?? "").trim() || "/";
      return `<div class="setting-row"><div><div class="name">${label}</div><div class="desc mono">${escapeHtml(url)}</div></div><div class="control"><a class="btn sm" href="${escapeAttr(url)}" target="_blank" rel="noreferrer">打开</a></div></div>`;
    })
    .join("");
  const linkFields = linkLabels
    .map(([name, label]) => {
      const effective = String(effectiveLinks[name] ?? "").trim() || "/";
      return `<div class="field"><label for="link-${name}">${label}</label><input class="input" id="link-${name}" name="${name}" type="url" value="${escapeAttr(String(deploymentLinks[name] ?? ""))}" placeholder="${escapeAttr(effective)}"><span class="hint">留空使用当前生效地址：${escapeHtml(effective)}</span></div>`;
    })
    .join("");
  return layout(
    { title: "设置", active: "settings", adminName, csrfToken, query, navCounts },
    `${pageHead({ eyebrow: "系统 / 设置", title: "设置", description: "保留策略、客户端在线判定、网关与安全设置。" })}
    <div class="settings-grid">
      <section class="card"><div class="card-head"><div><h2 class="card-title">保留策略</h2><p class="card-desc">服务启动时以及每 24 小时清理过期数据。</p></div></div><div class="card-body">${canWrite ? `<form method="post" action="/admin/settings/retention"><div class="form-grid"><div class="field"><label for="retention-audit">审计保留天数</label><input class="input" id="retention-audit" name="audit" type="number" min="1" max="3650" value="${escapeAttr(String(retention.audit))}" required><span class="hint">范围 1–3650 天</span></div><div class="field"><label for="retention-usage">用量保留天数</label><input class="input" id="retention-usage" name="usage" type="number" min="1" max="3650" value="${escapeAttr(String(retention.usage))}" required><span class="hint">范围 1–3650 天</span></div></div><div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存</button></div>${renderCsrfField(csrfToken)}</form>` : `<p class="muted">审计保留 ${retention.audit} 天，用量保留 ${retention.usage} 天。</p>`}</div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">客户端在线判定</h2><p class="card-desc">「客户端」页按最近一次认证请求计算状态。</p></div></div><div class="card-body">${canWrite ? `<form method="post" action="/admin/settings/clients"><div class="form-grid"><div class="field"><label for="client-active-minutes">活跃窗口（分钟）</label><input class="input" id="client-active-minutes" name="active_minutes" type="number" min="1" max="1440" value="${escapeAttr(String(clientPresence.activeMinutes))}" required><span class="hint">窗口内有请求视为活跃，1–1440</span></div><div class="field"><label for="client-idle-minutes">空闲窗口（分钟）</label><input class="input" id="client-idle-minutes" name="idle_minutes" type="number" min="1" max="10080" value="${escapeAttr(String(clientPresence.idleMinutes))}" required><span class="hint">窗口内有请求视为空闲，需 ≥ 活跃窗口</span></div></div><div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存</button></div>${renderCsrfField(csrfToken)}</form>` : `<p class="muted">活跃 ≤ ${clientPresence.activeMinutes} 分钟；超过活跃窗口为空闲，超过空闲窗口为离线。</p>`}</div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">部署链接</h2><p class="card-desc">默认使用账号服务内置页面，无需配置；仅在需要指向内部文档站或外部系统时覆盖。</p></div>${badge(hasLinkOverrides ? "已覆盖" : "内置页面", "info")}</div><div class="card-body">${linkRows}${canWrite ? `<details style="margin-top:12px"><summary class="muted" style="cursor:pointer;font-size:12px">高级：覆盖部署链接</summary><form method="post" action="/admin/settings/links" style="margin-top:10px"><div class="form-grid">${linkFields}</div><div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存覆盖</button></div>${renderCsrfField(csrfToken)}</form></details>` : ""}</div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">反馈通知</h2><p class="card-desc">新反馈写入后异步推送；支持飞书/企业微信机器人或通用 JSON Webhook。</p></div>${badge(feedbackNotification.webhookUrl ? "已启用" : "未配置", feedbackNotification.webhookUrl ? "success" : "", Boolean(feedbackNotification.webhookUrl))}</div><div class="card-body">${canWrite ? `<form method="post" action="/admin/settings/notifications"><div class="field"><label for="feedback-webhook">Webhook URL</label><input class="input" id="feedback-webhook" name="webhook_url" type="url" value="${escapeAttr(String(feedbackNotification.webhookUrl ?? ""))}" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."><span class="hint">留空关闭通知；失败只记录日志，不影响反馈入库。</span></div><div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存</button></div>${renderCsrfField(csrfToken)}</form>` : `<p class="muted">${escapeHtml(feedbackNotification.webhookUrl || "未配置通知")}</p>`}</div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">网关</h2><p class="card-desc">客户端通过此地址调用已授权模型。</p></div>${badge("运行中", "success", true)}</div><div class="card-body"><div class="setting-row"><div><div class="name">Base URL</div><div class="desc mono">http://127.0.0.1:4780/gateway/v1</div></div><div class="control"><button class="btn sm" type="button" data-copy="http://127.0.0.1:4780/gateway/v1">${icon("copy", 12)}复制</button></div></div><div class="setting-row"><div><div class="name">Gateway token 有效期</div><div class="desc">客户端登录后短期换取，默认 15 分钟。</div></div><div class="control"><span class="mono">15 分钟</span></div></div><div class="setting-row"><div><div class="name">上游 Key 加密</div><div class="desc">AES-256-GCM，密钥保存在 .local-account。</div></div><div class="control">${badge("已启用", "success", true)}</div></div></div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">安全</h2><p class="card-desc">管理端仅监听本机 / 局域网。</p></div></div><div class="card-body"><div class="setting-row"><div><div class="name">管理会话</div><div class="desc">滑动续期，闲置 8 小时后失效。</div></div><div class="control"><span class="mono">8 小时</span></div></div><div class="setting-row"><div><div class="name">CSRF 保护</div><div class="desc">所有写操作要求会话级 token。</div></div><div class="control">${badge("已启用", "success", true)}</div></div><div class="setting-row"><div><div class="name">HTTPS</div><div class="desc">自签名证书，仅用于本地管理端。</div></div><div class="control">${badge("自签名", "warning", true)}</div></div></div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">外观</h2><p class="card-desc">仅影响当前浏览器的管理端显示。</p></div></div><div class="card-body"><div class="setting-row"><div><div class="name">主题</div><div class="desc">跟随系统或固定浅色 / 深色。</div></div><div class="control"><div class="seg">${[
        ["light", "浅色"],
        ["dark", "深色"],
        ["system", "跟随系统"],
      ]
        .map(
          ([preference, label]) =>
            `<button type="button" data-theme-choice="${preference}">${label}</button>`,
        )
        .join(
          "",
        )}</div></div></div><div class="setting-row"><div><div class="name">界面语言</div><div class="desc">当前仅提供简体中文。</div></div><div class="control"><span class="mono">zh-CN</span></div></div></div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">关于</h2><p class="card-desc">本地账号服务与管理控制台。</p></div></div><div class="card-body"><div class="kv-grid"><div class="kv"><div class="k">版本</div><div class="v">4.0.0</div></div><div class="kv"><div class="k">Schema</div><div class="v">v6</div></div><div class="kv"><div class="k">Client API</div><div class="v mono">127.0.0.1:4780</div></div><div class="kv"><div class="k">Admin</div><div class="v mono">127.0.0.1:4782</div></div></div><div class="form-note" style="margin-top:14px">${icon("globe", 13)}<span>后端契约见 docs/admin/local-account-admin-backend.md。</span></div></div></section>
    </div>`,
  );
}
