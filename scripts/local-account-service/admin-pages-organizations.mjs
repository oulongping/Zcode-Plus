/** 管理端「组织」页：组织树、成员维护与组织额度池。从 admin-pages.mjs 拆出，避免单文件超过 lint 行数上限。 */
import {
  avatar,
  badge,
  emptyState,
  escapeAttr,
  escapeHtml,
  formatDateTime,
  formatNumber,
  icon,
  miniStats,
  pageHead,
  renderCsrfField,
} from "./admin-ui/components.mjs";
// layout 与额度相关渲染辅助仍由用户/角色页所在的 admin-pages.mjs 提供，保持单一实现。
import {
  layout,
  quotaInputField,
  quotaValueText,
  renderQuotaUsage,
  renderQuotaWindowNote,
  statusBadge,
} from "./admin-pages.mjs";

function renderNewOrgDialog(csrfToken, organizations) {
  const parentOptions = organizations
    .map(
      (organization) =>
        `<option value="${escapeAttr(organization.id)}">${escapeHtml(organization.name)}</option>`,
    )
    .join("");
  return `<dialog class="admin-dialog" id="new-org-dialog" data-auto-open aria-labelledby="new-org-title">
    <div class="admin-dialog-head"><div><h2 id="new-org-title">新建组织</h2><p>组织可以嵌套；成员关系在创建后维护。</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div>
    <div class="admin-dialog-body"><form id="new-org-form" method="post" action="/admin/organizations"><div class="field"><label for="new-org-name">名称</label><input class="input" id="new-org-name" name="name" maxlength="120" required></div><div class="field"><label for="new-org-description">描述</label><input class="input" id="new-org-description" name="description" maxlength="200"></div><div class="field"><label for="new-org-parent">上级组织（可选）</label><div class="select-wrap"><select class="select" id="new-org-parent" name="parent_id"><option value="">无（顶级组织）</option>${parentOptions}</select>${icon("chevronDown", 13)}</div></div>${renderCsrfField(csrfToken)}</form></div>
    <div class="admin-dialog-foot"><button type="button" class="btn" data-dialog-close>取消</button><button class="btn primary" type="submit" form="new-org-form">创建组织</button></div>
  </dialog>`;
}

function orgTreeMarkup(organizations, selectedId) {
  const ids = new Set(organizations.map((organization) => organization.id));
  const roots = organizations.filter(
    (organization) => !organization.parentId || !ids.has(organization.parentId),
  );
  const renderBranch = (nodes, depth) =>
    nodes
      .map((organization) => {
        const children = organizations.filter((item) => item.parentId === organization.id);
        return `<a class="list-item${organization.id === selectedId ? " active" : ""}" style="padding-left:${10 + depth * 14}px" href="/admin/organizations?org=${encodeURIComponent(organization.id)}"><div class="row1">${children.length ? icon("chevronDown", 12) : '<span style="width:12px"></span>'}<span class="name">${escapeHtml(organization.name)}</span><span class="spacer"></span>${badge(String(organization.memberCount))}</div><div class="row2" style="padding-left:19px"><span>${escapeHtml(organization.description ?? "未填写描述")}</span></div></a>${renderBranch(children, depth + 1)}`;
      })
      .join("");
  return renderBranch(roots, 0);
}

function renderAddOrgMemberDialog(csrfToken, organization, users) {
  const memberIds = new Set(organization.members.map((member) => member.accountId));
  const candidates = users.filter((user) => !memberIds.has(user.id));
  const checks = candidates
    .map(
      (user) =>
        `<label class="permission-row"><span><input class="checkbox" type="checkbox" name="account_ids" value="${escapeAttr(user.id)}"><span><span class="p-name">${escapeHtml(user.displayName || user.username)}</span><span class="p-desc mono">${escapeHtml(user.username)}</span></span></span></label>`,
    )
    .join("");
  return `<dialog class="admin-dialog wide" id="add-org-member-dialog" aria-labelledby="add-org-member-title">
    <div class="admin-dialog-head"><div><h2 id="add-org-member-title">添加成员</h2><p>把账号加入「${escapeHtml(organization.name)}」；主组织可在成员表中设置。</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div>
    <div class="admin-dialog-body"><form id="add-org-member-form" method="post" action="/admin/organizations/${escapeAttr(organization.id)}/members"><input type="hidden" name="mode" value="append"><div class="member-picker" style="max-height:360px;overflow:auto">${checks || emptyState("没有可添加的账号", "所有用户都已加入该组织。")}</div>${renderCsrfField(csrfToken)}</form></div>
    <div class="admin-dialog-foot"><button type="button" class="btn" data-dialog-close>取消</button><button class="btn primary" type="submit" form="add-org-member-form"${candidates.length ? "" : " disabled"}>添加成员</button></div>
  </dialog>`;
}

function renderOrganizationQuotaSection({ organization, canManageQuota, csrfToken }) {
  const quota = organization.quota ?? {};
  const periodOptions = [
    ["month", "每月"],
    ["week", "每周"],
    ["day", "每日"],
  ]
    .map(
      ([value, label]) =>
        `<option value="${value}"${(quota.period ?? "month") === value ? " selected" : ""}>${label}</option>`,
    )
    .join("");
  const memberQuotas = organization.memberQuotas ?? [];
  const memberRows = memberQuotas
    .map(
      (member) =>
        `<tr><td><div class="cell-main">${avatar(member.displayName || member.username, 26)}<div><div class="cell-title">${escapeHtml(member.displayName || member.username)}</div><div class="cell-sub mono">${escapeHtml(member.username)}</div></div></div></td><td class="mono">${quotaValueText(member.rpmLimit)}</td><td class="mono">${quotaValueText(member.dailyTokenLimit, " token")}</td><td class="mono">${quotaValueText(member.periodTokenLimit, " token")}</td><td class="mono">${quotaValueText(member.creditLimit)}</td></tr>`,
    )
    .join("");
  return `<div class="detail-section"><div class="section-head"><div><h3>额度池</h3><p>组织额度是个人额度的上限；周期 token 与积分为成员共享池，网关强制执行。</p></div>${badge("网关强制", "outline")}</div>
    <form method="post" action="/admin/organizations/${escapeAttr(organization.id)}/quotas"><div class="form-grid">
      ${quotaInputField({ label: "每分钟请求数（RPM）", name: "rpm_limit", value: quota.rpmLimit, canManageQuota })}
      ${quotaInputField({ label: "每日 token 上限", name: "daily_token_limit", value: quota.dailyTokenLimit, canManageQuota })}
      ${quotaInputField({ label: "周期 token 配额", name: "period_token_limit", value: quota.periodTokenLimit, canManageQuota })}
      <div class="field"><label for="period">周期口径</label><div class="select-wrap"><select class="select" id="period" name="period"${canManageQuota ? "" : " disabled"}>${periodOptions}</select>${icon("chevronDown", 13)}</div></div>
      ${quotaInputField({ label: "周期积分配额", name: "credit_limit", value: quota.creditLimit, step: "0.000001", canManageQuota })}
    </div>
    <div style="margin-top:12px">${renderQuotaUsage(organization.quotaUsage)}</div>
    ${renderQuotaWindowNote(organization.quotaUsage)}
    <p class="section-note">留空表示不限。个人 RPM 与日 token 不能高于组织额度；周期 token 与积分的成员分配合计不能超过组织额度。</p>
    ${canManageQuota ? `<div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存组织额度</button></div>${renderCsrfField(csrfToken)}` : ""}</form>
    <div class="section-head" style="margin-top:16px"><div><h3>成员分配</h3><p>个人额度在成员详情页配置。</p></div>${badge(`共 ${formatNumber(memberQuotas.length)} 人`, "outline")}</div>
    <div class="table-wrap"><table><thead><tr><th>成员</th><th>RPM</th><th>日 token</th><th>周期 token</th><th>周期积分</th></tr></thead><tbody>${memberRows || `<tr><td colspan="5">${emptyState("还没有成员", "添加成员后可在这里查看个人额度分配。")}</td></tr>`}</tbody></table></div>
  </div>`;
}

export function renderOrganizationsPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  organizations,
  assignments = [],
  organization,
  users = [],
  canWrite = true,
  canManageQuota = false,
}) {
  const usersById = new Map(users.map((user) => [user.id, user]));
  // 统计条：成员分配是成员关系合计（同一账号可属多个组织，不去重）；
  // 已推送配置按有生效推送的组织数统计（listActiveAssignments 的 organization 目标）。
  const pushedOrgIds = new Set(
    assignments
      .filter((assignment) => assignment.targetType === "organization" && assignment.targetId)
      .map((assignment) => assignment.targetId),
  );
  const rootCount = organizations.filter(
    (item) => !item.parentId || !organizations.some((org) => org.id === item.parentId),
  ).length;
  const stats = miniStats([
    { iconName: "building", value: formatNumber(organizations.length), label: "组织数" },
    { iconName: "layers", value: formatNumber(rootCount), label: "顶级组织" },
    {
      iconName: "users",
      value: formatNumber(
        organizations.reduce((sum, item) => sum + Number(item.memberCount ?? 0), 0),
      ),
      label: "成员分配",
    },
    {
      iconName: "plus",
      value: formatNumber(organizations.filter((item) => Number(item.childCount ?? 0) > 0).length),
      label: "含子组织",
    },
    {
      iconName: "zap",
      tone: pushedOrgIds.size > 0 ? "ok" : "",
      value: formatNumber(pushedOrgIds.size),
      label: "已推送配置",
    },
  ]);
  const parentOptions = organization
    ? organizations
        .filter((item) => item.id !== organization.id)
        .map(
          (item) =>
            `<option value="${escapeAttr(item.id)}"${item.id === organization.parentId ? " selected" : ""}>${escapeHtml(item.name)}</option>`,
        )
        .join("")
    : "";
  const memberRows = organization
    ? organization.members
        .map((member) => {
          const user = usersById.get(member.accountId);
          const roleBadges = user?.roles.length
            ? user.roles.map((role) => badge(role.name)).join(" ")
            : '<span class="subtle">未分配</span>';
          return `<tr><td><div class="cell-main">${avatar(member.displayName || member.username, 26)}<div><div class="cell-title">${escapeHtml(member.displayName || member.username)}</div><div class="cell-sub mono">${escapeHtml(member.username)}</div></div></div></td><td><div class="toolbar" style="gap:4px">${roleBadges}</div></td><td>${user ? statusBadge(user.disabled) : badge("未知", "warning")}</td><td>${member.isPrimary ? badge("主组织", "success", true) : ""}</td><td class="table-actions">${canWrite && !member.isPrimary ? `<form class="inline-form" method="post" action="/admin/organizations/${escapeAttr(organization.id)}/members/primary" data-confirm-title="设为主组织" data-confirm-description="${escapeAttr(member.username)} 的主组织会切换为「${escapeAttr(organization.name)}」。" data-confirm-label="设为主组织">${renderCsrfField(csrfToken)}<input type="hidden" name="account_id" value="${escapeAttr(member.accountId)}"><button class="btn ghost sm" type="submit">设为主组织</button></form>` : ""}${canWrite ? `<form class="inline-form" method="post" action="/admin/organizations/${escapeAttr(organization.id)}/members/remove" data-confirm-title="移除成员" data-confirm-description="${escapeAttr(member.username)} 会离开「${escapeAttr(organization.name)}」。如果这是其主组织，需要重新指定。" data-confirm-label="移除成员" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<input type="hidden" name="account_id" value="${escapeAttr(member.accountId)}"><button class="btn ghost sm danger" type="submit">移除</button></form>` : ""}</td></tr>`;
        })
        .join("")
    : "";
  const detail = organization
    ? `<section class="card detail-card">
        <div class="detail-head"><div><div class="detail-title"><h2>${escapeHtml(organization.name)}</h2>${badge(`${organization.members.length} 人`)}</div><div class="detail-meta"><span class="mono">${escapeHtml(organization.id)}</span><span>·</span><span>创建于 ${escapeHtml(formatDateTime(organization.createdAt))}</span>${organization.parentId ? `<span>·</span><span>上级 ${escapeHtml(organizations.find((item) => item.id === organization.parentId)?.name ?? organization.parentId)}</span>` : ""}</div></div><div class="detail-actions">${canWrite ? `<button class="btn sm" type="button" data-open-dialog="new-org-dialog" data-dialog-parent="${escapeAttr(organization.id)}">${icon("plus", 13)}添加子组织</button>` : ""}</div></div>
        <div class="detail-body">
          <div class="detail-section"><div class="section-head"><div><h3>基本信息</h3><p>组织用于按层级推送模型配置。</p></div></div>${canWrite ? `<form method="post" action="/admin/organizations/${escapeAttr(organization.id)}/update"><div class="form-grid"><div class="field"><label for="org-name">名称</label><input class="input" id="org-name" name="name" value="${escapeAttr(organization.name)}" maxlength="120" required></div><div class="field"><label for="org-parent">上级组织</label><div class="select-wrap"><select class="select" id="org-parent" name="parent_id"><option value="">无（顶级组织）</option>${parentOptions}</select>${icon("chevronDown", 13)}</div></div><div class="field full"><label for="org-description">描述</label><input class="input" id="org-description" name="description" value="${escapeAttr(organization.description ?? "")}" maxlength="200"></div></div><div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存</button></div>${renderCsrfField(csrfToken)}</form>` : `<div class="kv-grid"><div class="kv"><div class="k">名称</div><div class="v">${escapeHtml(organization.name)}</div></div><div class="kv"><div class="k">描述</div><div class="v">${escapeHtml(organization.description ?? "-")}</div></div></div>`}</div>
          ${renderOrganizationQuotaSection({ organization, canManageQuota, csrfToken })}
          <div class="detail-section"><div class="section-head"><div><h3>成员</h3><p>主组织每个账号只能有一个。</p></div><div class="toolbar">${badge(`共 ${formatNumber(organization.members.length)} 人`, "outline")}${canWrite ? `<button class="btn sm" type="button" data-open-dialog="add-org-member-dialog">${icon("plus", 13)}添加成员</button>` : ""}</div></div><div class="table-wrap"><table><thead><tr><th>用户</th><th>角色</th><th>状态</th><th>主组织</th><th></th></tr></thead><tbody>${memberRows || `<tr><td colspan="5">${emptyState("还没有成员", "添加成员后会显示在这里。")}</td></tr>`}</tbody></table></div></div>
          <div class="detail-section danger-zone"><div class="section-head"><div><h3>删除组织</h3><p>删除会移除成员关系，并撤销推送到该组织的模型配置。</p></div>${canWrite ? `<form class="inline-form" method="post" action="/admin/organizations/${escapeAttr(organization.id)}/delete" data-confirm-title="删除组织" data-confirm-description="「${escapeAttr(organization.name)}」的成员关系会被移除，并撤销推送到该组织的模型配置。" data-confirm-label="删除组织" data-confirm-text="${escapeAttr(organization.name)}" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<button class="btn danger sm" type="submit">删除组织</button></form>` : ""}</div></div>
        </div>
      </section>`
    : `<section class="card detail-card">${emptyState(organizations.length ? "选择一个组织" : "暂无组织", organizations.length ? "从左侧选择组织，或新建一个组织。" : "创建组织后可按组织推送模型配置。")}</section>`;
  return layout(
    { title: "组织", active: "organizations", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "访问控制 / 组织",
      title: "组织",
      description: "维护组织层级与成员，模型配置可按组织下发。",
      actions: canWrite
        ? `<button class="btn primary" type="button" data-open-dialog="new-org-dialog">${icon("plus", 14)}新建组织</button>`
        : "",
    })}
    ${stats}
    <div class="split-layout">
      <section class="card list-card"><div class="list-head"><span class="card-title">组织树</span><span class="spacer"></span>${badge(`${organizations.length} 个`)}</div><div class="org-tree">${orgTreeMarkup(organizations, organization?.id) || emptyState("暂无组织", "新建组织后会显示在这里。")}</div></section>
      ${detail}
    </div>
    ${canWrite ? renderNewOrgDialog(csrfToken, organizations) : ""}
    ${canWrite && organization ? renderAddOrgMemberDialog(csrfToken, organization, users) : ""}`,
  );
}
