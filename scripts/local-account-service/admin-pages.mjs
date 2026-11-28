/* eslint-disable max-lines -- 管理端页面按路由集中渲染；拆分会把共享的表单、卡片与状态上下文复制到多个文件。 */
/** 管理端页面：概览、用户、角色（组织页拆分至 admin-pages-organizations.mjs）。 */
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
  timeAgo,
  toneForAction,
} from "./admin-ui/components.mjs";
import { renderAdminLayout } from "./admin-layout.mjs";

// 组织页与新文件共享这些渲染辅助；admin-pages-organizations.mjs 反向导入，不构成循环（组织页只被路由层引用）。
export function layout(options, content) {
  return renderAdminLayout({ ...options, content });
}

export function statusBadge(disabled) {
  return disabled ? badge("已禁用", "danger", true) : badge("正常", "success", true);
}

function auditRows(logs, limit = 5) {
  return logs
    .slice(0, limit)
    .map((log) => {
      const tone = toneForAction(log.action);
      return `<tr><td class="muted nowrap">${escapeHtml(formatDateTime(log.createdAt))}</td><td><div class="cell-main">${avatar(log.actorUsername ?? "-", 22)}<span>${escapeHtml(log.actorUsername ?? "-")}</span></div></td><td>${badge(log.action.split(".")[0] ?? "system", tone)}</td><td class="mono-cell">${escapeHtml(log.action)}</td><td class="cell-muted">${escapeHtml(log.targetType ?? "")} ${escapeHtml(log.targetId ?? "")}</td></tr>`;
    })
    .join("");
}

function dashboardAlerts(dashboard) {
  const counts = dashboard.counts;
  const alerts = [];
  if (counts.publishedConfigs === 0) {
    alerts.push({
      tone: "warning",
      icon: "sliders",
      title: "还没有已发布的模型配置",
      description: "客户端不会收到任何模型。创建配置并发布后再推送到目标。",
      href: "/admin/model-configs",
      action: "去创建",
    });
  }
  if (counts.activeAssignments === 0) {
    alerts.push({
      tone: "warning",
      icon: "layers",
      title: "模型配置尚未推送",
      description: "发布配置后需要按用户、角色或组织推送。",
      href: "/admin/model-configs",
      action: "查看配置",
    });
  }
  const quotaAlert = (dashboard.roleUsageToday ?? [])
    .filter((role) => Number(role.dailyTokenLimit) > 0)
    .map((role) => ({
      role,
      percent: (Number(role.usedTokens) / Number(role.dailyTokenLimit)) * 100,
    }))
    .filter((item) => item.percent >= 80)
    .sort((left, right) => right.percent - left.percent)[0];
  if (quotaAlert) {
    alerts.push({
      tone: "warning",
      icon: "alert",
      title: `「${quotaAlert.role.name}」今日用量已到 ${Math.min(Math.round(quotaAlert.percent), 999)}%`,
      description: `${formatCompact(quotaAlert.role.usedTokens)} / ${formatCompact(quotaAlert.role.dailyTokenLimit)} token`,
      href: `/admin/roles?role=${encodeURIComponent(quotaAlert.role.roleId)}`,
      action: "调整配额",
    });
  }
  if (counts.draftConfigs > 0 && dashboard.draftConfigs?.[0]) {
    alerts.push({
      tone: "info",
      icon: "layers",
      title: `「${dashboard.draftConfigs[0].name}」仍是草稿`,
      description: `${formatNumber(counts.draftConfigs)} 份配置尚未发布，客户端不会收到。`,
      href: `/admin/model-configs/${encodeURIComponent(dashboard.draftConfigs[0].id)}`,
      action: "去发布",
    });
  }
  const stale = dashboard.staleDisabledAccounts ?? { items: [], total: 0 };
  if (stale.total > 0) {
    const first = stale.items[0];
    alerts.push({
      tone: "danger",
      icon: "users",
      title: `${formatNumber(stale.total)} 个账号已禁用超过 7 天`,
      description: first
        ? `${first.displayName || first.username} · 最后变更 ${formatDateTime(first.disabledAt)}，可考虑归档。`
        : "禁用账号无法登录，也不会产生新的网关请求。",
      href: "/admin/users?status=disabled",
      action: "查看账号",
    });
  } else if (counts.disabledAccounts > 0) {
    alerts.push({
      tone: "danger",
      icon: "users",
      title: `${formatNumber(counts.disabledAccounts)} 个账号已禁用`,
      description: "禁用账号无法登录，也不会产生新的网关请求。",
      href: "/admin/users",
      action: "查看用户",
    });
  }
  if (alerts.length === 0) {
    alerts.push({
      tone: "success",
      icon: "check",
      title: "运行状态良好",
      description: "没有发现需要立即处理的配置或账号问题。",
      href: "/admin/usage",
      action: "查看用量",
    });
  }
  return alerts;
}

export function renderDashboardPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  dashboard,
  usageReport,
}) {
  const counts = dashboard.counts;
  const usage = dashboard.usageToday;
  // 只有产生用量的日期才会出现在聚合结果里；趋势图必须补齐范围内的空白日期，
  // 否则今天首次产生用量时会被误判为“数据还不够”。
  const daily = buildDailyUsageSeries(
    usageReport?.daily ?? [],
    usageReport?.filters?.from,
    usageReport?.filters?.to,
  );
  const metric = query?.get("metric") === "requests" ? "requests" : "tokens";
  const tokenValues = daily.map((day) => Number(day.totalTokens ?? 0));
  const requestValues = daily.map((day) => Number(day.requests ?? 0));
  const accountGrowth = dashboard.accountGrowth ?? [];
  const yesterday = dashboard.usageYesterday ?? {};
  const usageBySource = dashboard.usageTodayBySource ?? {};
  const gatewayUsage = usageBySource.gateway ?? {};
  const clientUsage = usageBySource.client ?? {};
  const requestChange = formatChange(usage.requests, yesterday.requests);
  const tokenChange = formatChange(usage.totalTokens, yesterday.totalTokens);
  const alerts = dashboardAlerts(dashboard);
  const cards = [
    statCard({
      label: "账号总数",
      value: formatNumber(counts.accounts),
      iconName: "users",
      delta:
        dashboard.newAccountsThisWeek > 0
          ? statDelta(`+${formatNumber(dashboard.newAccountsThisWeek)} 本周`, "up")
          : statDelta(`${formatNumber(counts.disabledAccounts)} 个已禁用`),
      spark: accountGrowth.length > 1 ? accountGrowth.map((day) => day.total) : undefined,
    }),
    statCard({
      label: "今日请求",
      value: formatNumber(usage.requests),
      iconName: "activity",
      delta:
        (requestChange ? statDelta(requestChange.text, requestChange.direction) : "") ||
        statDelta("暂无对比"),
      breakdown: `网关 ${formatNumber(gatewayUsage.requests ?? 0)} · 客户端 ${formatNumber(clientUsage.requests ?? 0)}`,
      spark: requestValues.length > 1 ? requestValues : undefined,
      sparkColor: "var(--chart-2)",
    }),
    statCard({
      label: "今日 Token",
      value: formatCompact(usage.totalTokens),
      iconName: "zap",
      delta:
        (tokenChange ? statDelta(tokenChange.text, tokenChange.direction) : "") ||
        statDelta(
          `输入 ${formatCompact(usage.inputTokens)} / 输出 ${formatCompact(usage.outputTokens)}`,
        ),
      breakdown: `网关 ${formatCompact(gatewayUsage.totalTokens ?? 0)} · 客户端 ${formatCompact(clientUsage.totalTokens ?? 0)}`,
      spark: tokenValues.length > 1 ? tokenValues : undefined,
      sparkColor: "var(--chart-3)",
    }),
    statCard({
      label: "生效推送",
      value: formatNumber(counts.activeAssignments),
      iconName: "layers",
      hint: `覆盖 ${formatNumber(counts.coverageUsers)} 个用户`,
      spark:
        (dashboard.assignmentGrowth?.length ?? 0) > 1
          ? dashboard.assignmentGrowth.map((day) => day.total)
          : undefined,
      sparkColor: "var(--chart-4)",
    }),
  ];
  const chart = renderDashboardChart(daily, metric);
  const recent = dashboard.recentAudit ?? [];
  const legend =
    metric === "requests"
      ? '<div class="chart-legend"><span><span class="legend-dot" style="background:var(--chart-1)"></span>请求</span><span class="subtle">UTC</span></div>'
      : '<div class="chart-legend"><span><span class="legend-dot" style="background:var(--chart-1)"></span>输入 token</span><span><span class="legend-dot" style="background:var(--chart-3)"></span>输出 token</span><span class="subtle">单位：万</span></div>';
  return layout(
    { title: "概览", active: "dashboard", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "工作台 / 概览",
      title: "概览",
      description: "本地账号服务的运行状态、用量趋势与最近变更。",
      actions: `<a class="btn" href="/admin">${icon("refresh", 14)}刷新</a><a class="btn" href="/admin/usage">${icon("chart", 14)}查看用量</a><a class="btn primary" href="/admin/users?new=1">${icon("plus", 14)}新建用户</a>`,
    })}
    <div class="status-strip card">
      <div class="status-item"><span class="ico">${icon("activity", 14)}</span><div><div class="label">服务状态</div><div class="value">运行正常 · PostgreSQL 已连接</div></div></div>
      <div class="status-divider"></div>
      <div class="status-item grow"><span class="ico">${icon("server", 14)}</span><div style="min-width:0"><div class="label">网关地址</div><div class="value mono">http://127.0.0.1:4780/gateway/v1</div></div><button class="copy-btn" type="button" aria-label="复制网关地址" data-copy="http://127.0.0.1:4780/gateway/v1">${icon("copy", 13)}</button></div>
      <div class="status-divider"></div>
      <div class="status-item"><span class="ico">${icon("clock", 14)}</span><div><div class="label">数据更新</div><div class="value" title="${escapeAttr(dashboard.lastUsageAt ?? "")}">${escapeHtml(timeAgo(dashboard.lastUsageAt))}</div></div></div>
    </div>
    <div class="stat-grid">${cards.join("")}</div>
    <div class="dash-grid">
      <section class="card chart-card"><div class="card-head"><div><h2 class="card-title">近 7 天用量</h2><p class="card-desc">${metric === "requests" ? "网关与客户端上报的请求数" : "网关与客户端上报的 token 合计"}</p></div><div class="seg"><a class="${metric === "tokens" ? "active" : ""}" href="/admin?metric=tokens">Token</a><a class="${metric === "requests" ? "active" : ""}" href="/admin?metric=requests">请求</a></div></div><div class="card-body">${chart}${legend}</div></section>
      <section class="card alerts-card"><div class="card-head"><div><h2 class="card-title">需要关注</h2><p class="card-desc">按影响程度排序</p></div>${badge(`${alerts.length} 项`, "warning")}</div><div class="alert-list">${alerts
        .map(
          (alert) =>
            `<div class="alert-item"><span class="alert-icon ${alert.tone === "success" ? "info" : alert.tone === "danger" ? "danger" : alert.tone === "info" ? "info" : "warn"}">${icon(alert.icon, 13)}</span><div class="alert-body"><div class="alert-title">${escapeHtml(alert.title)}</div><div class="alert-desc">${escapeHtml(alert.description)}</div><a class="alert-action" href="${escapeAttr(alert.href)}">${escapeHtml(alert.action)}${icon("chevronRight", 11)}</a></div></div>`,
        )
        .join("")}</div></section>
    </div>
    <div class="dash-lower">
      <section class="card"><div class="card-head"><div><h2 class="card-title">最近活动</h2><p class="card-desc">最近 5 条审计记录</p></div><a class="btn ghost sm" href="/admin/audit">查看全部${icon("chevronRight", 12)}</a></div><div class="card-body flush"><div class="table-wrap"><table><thead><tr><th>时间</th><th>操作者</th><th>类型</th><th>动作</th><th>目标</th></tr></thead><tbody>${auditRows(recent) || `<tr><td colspan="5">${emptyState("暂无记录", "管理操作会显示在这里。")}</td></tr>`}</tbody></table></div></div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">快速操作</h2><p class="card-desc">最常用的入口</p></div></div><div class="quick-grid">${[
        ["plus", "新建用户", "创建本地账号并分配角色", "/admin/users?new=1"],
        ["sliders", "编辑模型配置", "供应商、模型与推送", "/admin/model-configs"],
        ["chart", "导出用量", "按时间与用户筛选 CSV", "/admin/usage"],
        ["audit", "查看审计", "管理操作与登录记录", "/admin/audit"],
      ]
        .map(
          ([iconName, title, description, href]) =>
            `<a class="quick-item" href="${escapeAttr(href)}"><span class="q-title">${icon(iconName, 13)}${escapeHtml(title)}</span><span class="q-desc">${escapeHtml(description)}</span></a>`,
        )
        .join("")}</div></section>
    </div>`,
  );
}

function renderDashboardChart(daily, metric) {
  const hasUsage = daily.some(
    (day) => Number(day.totalTokens ?? 0) > 0 || Number(day.requests ?? 0) > 0,
  );
  if (!hasUsage) {
    return emptyState("暂无用量", "产生了网关或客户端用量后，这里会显示趋势。");
  }
  if (daily.length < 2) {
    return emptyState("数据还不够", "至少需要两天的用量才能绘制趋势。");
  }
  const isRequests = metric === "requests";
  const input = daily.map((day) =>
    isRequests ? Number(day.requests ?? 0) : Number(day.inputTokens ?? 0) / 10000,
  );
  const output = isRequests ? [] : daily.map((day) => Number(day.outputTokens ?? 0) / 10000);
  const values = [...input, ...output];
  const max = Math.max(...values, 1);
  const width = 760;
  const height = 240;
  const padL = 38;
  const padR = 10;
  const padT = 12;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const x = (index) => padL + (index / (daily.length - 1)) * plotW;
  const y = (value) => padT + plotH - (value / max) * plotH;
  const line = (series) =>
    series
      .map(
        (value, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`,
      )
      .join(" ");
  const area = (series) =>
    `${line(series)} L ${x(daily.length - 1).toFixed(1)} ${padT + plotH} L ${x(0).toFixed(1)} ${padT + plotH} Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1]
    .map((ratio) => {
      const value = max * ratio;
      const label = max < 10 ? Number(value.toFixed(1)) : Math.round(value);
      return `<g><line class="chart-grid-line" x1="${padL}" x2="${width - padR}" y1="${y(value).toFixed(1)}" y2="${y(value).toFixed(1)}"/><text class="chart-axis" x="${padL - 7}" y="${(y(value) + 3).toFixed(1)}" text-anchor="end">${isRequests ? formatNumber(label) : `${label}万`}</text></g>`;
    })
    .join("");
  const labels = daily
    .map(
      (day, index) =>
        `<text class="chart-axis" x="${x(index).toFixed(1)}" y="${height - 8}" text-anchor="middle">${escapeHtml(String(day.date ?? "").slice(5))}</text>`,
    )
    .join("");
  const dots = input
    .map(
      (value, index) =>
        `<circle cx="${x(index).toFixed(1)}" cy="${y(value).toFixed(1)}" r="2.6" fill="var(--chart-1)"/>`,
    )
    .join("");
  const secondary = isRequests
    ? ""
    : `<path d="${area(output)}" fill="var(--chart-3)" opacity="0.1"/><path d="${line(output)}" fill="none" stroke="var(--chart-3)" stroke-width="1.6" stroke-dasharray="4 4" opacity="0.9"/>`;
  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="近 7 天用量趋势"><defs><linearGradient id="adminDashArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--chart-1)" stop-opacity="0.18"/><stop offset="1" stop-color="var(--chart-1)" stop-opacity="0"/></linearGradient></defs>${ticks}<path d="${area(input)}" fill="url(#adminDashArea)"/><path d="${line(input)}" fill="none" stroke="var(--chart-1)" stroke-width="2" stroke-linecap="round"/>${secondary}${dots}${labels}</svg>`;
}

function renderNewUserDialog(csrfToken, roles, canAssignRoles) {
  const roleChecks = roles
    .map(
      (role) =>
        `<label class="check-chip"><input type="checkbox" name="role_ids" value="${escapeAttr(role.id)}"${canAssignRoles ? "" : " disabled"}>${escapeHtml(role.name)}</label>`,
    )
    .join("");
  return `<dialog class="admin-dialog wide" id="new-user-dialog" data-auto-open aria-labelledby="new-user-title">
    <div class="admin-dialog-head"><div><h2 id="new-user-title">新建用户</h2><p>创建本地账号并分配初始角色；用户创建后可继续配置组织与配额。</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div>
    <div class="admin-dialog-body"><form id="new-user-form" method="post" action="/admin/users"><div class="field-grid"><div class="field"><label for="new-username">用户名</label><input class="input" id="new-username" name="username" maxlength="64" autocomplete="off" required placeholder="登录名，例如 alice"></div><div class="field"><label for="new-name">显示名</label><input class="input" id="new-name" name="display_name" maxlength="80" autocomplete="off"></div><div class="field"><label for="new-email">邮箱</label><input class="input" id="new-email" name="email" type="email" maxlength="200" autocomplete="off"></div><div class="field"><label for="new-password">初始密码 <button type="button" class="label-action" data-password-toggle="new-password">显示</button></label><input class="input" id="new-password" name="password" type="password" minlength="8" autocomplete="new-password" required><span class="hint">至少 8 位；创建后由用户自行修改。</span></div><div class="field full"><span class="label">角色</span><div class="check-row">${roleChecks || '<span class="subtle">暂无角色</span>'}</div></div></div>${renderCsrfField(csrfToken)}</form></div>
    <div class="admin-dialog-foot"><button type="button" class="btn" data-dialog-close>取消</button><button class="btn primary" type="submit" form="new-user-form">创建用户</button></div>
  </dialog>`;
}

function userOrganizationNames(user) {
  return (user.organizations ?? []).map((organization) => organization.name).join("、");
}

export function renderUsersPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  users,
  total,
  roles,
  dashboard = null,
  search,
  roleId = "",
  status = "",
  limit,
  offset,
  canCreate = true,
  canAssignRoles = true,
  canUpdate = true,
  canDisable = true,
}) {
  const activeUserId = query?.get?.("user") ?? "";
  const counts = dashboard?.counts ?? {};
  const usageToday = dashboard?.usageToday ?? {};
  // 统计条口径是全局账号与当日用量（dashboard counts + usage 汇总），
  // 不用当前筛选后的分页结果，否则搜索/筛选时数字会误导。
  const stats = miniStats([
    {
      iconName: "users",
      value: formatNumber(counts.accounts ?? total),
      label: "账号总数",
    },
    {
      iconName: "check",
      tone: "ok",
      value: formatNumber(Math.max((counts.accounts ?? 0) - (counts.disabledAccounts ?? 0), 0)),
      label: "正常",
    },
    {
      iconName: "lock",
      tone: "bad",
      value: formatNumber(counts.disabledAccounts ?? 0),
      label: "已禁用",
    },
    { iconName: "activity", value: formatNumber(usageToday.requests ?? 0), label: "今日请求" },
    { iconName: "zap", value: formatCompact(usageToday.totalTokens ?? 0), label: "今日 Token" },
  ]);
  const rows = users
    .map((user) => {
      const roleBadges = user.roles.length
        ? user.roles.map((role) => badge(role.name)).join(" ")
        : '<span class="subtle">未分配</span>';
      return `<tr class="clickable${user.id === activeUserId ? " selected" : ""}" data-user-drawer="${escapeAttr(user.id)}" data-user-name="${escapeAttr(user.displayName || user.username)}" data-user-subtitle="${escapeAttr(`${user.username}${user.email ? ` · ${user.email}` : ""}`)}">
        <td><div class="cell-main">${avatar(user.displayName || user.username, 28)}<div><a class="table-link" href="/admin/users/${escapeAttr(user.id)}">${escapeHtml(user.displayName || user.username)}</a><div class="cell-sub mono">${escapeHtml(user.username)}</div></div></div></td>
        <td><div class="toolbar" style="gap:4px">${roleBadges}</div></td>
        <td class="cell-muted">${escapeHtml(userOrganizationNames(user) || "-")}</td>
        <td>${statusBadge(user.disabled)}</td>
        <td class="cell-muted nowrap hide-sm">${escapeHtml(formatDateTime(user.lastLoginAt))}</td>
        <td class="mono">${formatCompact(user.usage7d ?? 0)}</td>
        <td class="table-actions">${canUpdate ? `<a class="btn ghost sm" href="/admin/users/${escapeAttr(user.id)}">详情</a>` : ""}${canDisable ? `<form class="inline-form" method="post" action="/admin/users/${escapeAttr(user.id)}/${user.disabled ? "enable" : "disable"}" data-confirm-title="${user.disabled ? "启用账号" : "禁用账号"}" data-confirm-description="${escapeAttr(user.displayName || user.username)} 的登录会话与网关 token 会立即失效。" data-confirm-label="${user.disabled ? "启用账号" : "禁用账号"}" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<button class="btn ghost sm ${user.disabled ? "" : "danger"}" type="submit">${user.disabled ? "启用" : "禁用"}</button></form>` : ""}</td>
      </tr>`;
    })
    .join("");
  const roleOptions = roles
    .map(
      (role) =>
        `<option value="${escapeAttr(role.id)}"${role.id === roleId ? " selected" : ""}>${escapeHtml(role.name)}</option>`,
    )
    .join("");
  const exportQuery = new URLSearchParams();
  if (search) exportQuery.set("search", search);
  if (roleId) exportQuery.set("role", roleId);
  if (status) exportQuery.set("status", status);
  return layout(
    { title: "用户", active: "users", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "访问控制 / 用户",
      title: "用户",
      description: "管理本地账号、角色与网关使用情况。",
      actions: `<a class="btn" href="/admin/users/export?${exportQuery.toString()}">${icon("download", 14)}导出</a>${canCreate ? `<button class="btn primary" type="button" data-open-dialog="new-user-dialog">${icon("plus", 14)}新建用户</button>` : ""}`,
    })}
    ${stats}
    <div class="card filter-card">
      <form method="get" action="/admin/users" class="toolbar" style="flex:1">
        <div class="input-icon-wrap grow" style="flex:1 1 240px">${icon("search", 14)}<input class="input" name="search" placeholder="搜索用户名、显示名或邮箱" value="${escapeAttr(search)}"></div>
        <div class="select-wrap"><select class="select" name="role" style="width:140px"><option value="">全部角色</option>${roleOptions}</select>${icon("chevronDown", 13)}</div>
        <div class="select-wrap"><select class="select" name="status" style="width:120px"><option value="">全部状态</option><option value="active"${status === "active" ? " selected" : ""}>正常</option><option value="disabled"${status === "disabled" ? " selected" : ""}>已禁用</option></select>${icon("chevronDown", 13)}</div>
        <button class="btn" type="submit">筛选</button>
        ${search || roleId || status ? `<a class="btn ghost" href="/admin/users">${icon("filterX", 13)}重置</a>` : ""}
        <span class="spacer"></span><span class="muted" style="font-size:11.5px">共 ${formatNumber(total)} 个用户</span>
      </form>
    </div>
    <section class="card"><div class="table-wrap"><table class="lt-table"><thead><tr><th>用户</th><th>角色</th><th class="hide-sm">组织</th><th>状态</th><th class="hide-sm">最近登录</th><th>7 天 Token</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="7">${emptyState("没有匹配用户", "调整搜索关键词或筛选条件。")}</td></tr>`}</tbody></table></div>${pagination({ total, limit, offset, basePath: "/admin/users", search, extraParams: { role: roleId, status } })}</section>
    ${canCreate ? renderNewUserDialog(csrfToken, roles, canAssignRoles) : ""}`,
  );
}

const QUOTA_PERIOD_LABELS = { day: "每日", week: "每周", month: "每月" };

export function quotaValueText(value, unit = "") {
  return value == null ? "不限" : `${formatCompact(value)}${unit}`;
}

export function renderQuotaWindowNote(quotaUsage) {
  if (!quotaUsage?.window) {
    return "";
  }
  return `<p class="section-note">周期口径：${QUOTA_PERIOD_LABELS[quotaUsage.window.period] ?? escapeHtml(quotaUsage.window.period)} · ${escapeHtml(quotaUsage.window.from)} ~ ${escapeHtml(quotaUsage.window.to)}（UTC）</p>`;
}

export function renderQuotaUsage(quotaUsage) {
  if (!quotaUsage) {
    return "";
  }
  return `<div class="kv-grid"><div class="kv"><div class="k">本周期 Token</div><div class="v" style="font-size:18px;font-weight:650">${formatCompact(quotaUsage.periodTokens)}</div></div><div class="kv"><div class="k">本周期积分</div><div class="v" style="font-size:18px;font-weight:650">${formatCompact(quotaUsage.periodCredits)}</div></div><div class="kv"><div class="k">今日 Token</div><div class="v" style="font-size:18px;font-weight:650">${formatCompact(quotaUsage.dailyTokens)}</div></div></div>`;
}

export function quotaInputField({ label, name, value, step = "1", canManageQuota }) {
  return `<div class="field"><label for="${escapeAttr(name)}">${escapeHtml(label)}</label><input class="input" id="${escapeAttr(name)}" name="${escapeAttr(name)}" type="number" min="0" step="${escapeAttr(step)}" value="${escapeAttr(value ?? "")}" placeholder="不限"${canManageQuota ? "" : " disabled"}></div>`;
}

function renderUserQuotaForm({ user, quota, canManageQuota, csrfToken }) {
  const personal = quota?.personal ?? {};
  const organization = quota?.organization ?? null;
  const effective = quota?.effective ?? null;
  const organizationNote = organization
    ? `主组织额度：RPM ${quotaValueText(organization.rpmLimit)} · 日 ${quotaValueText(organization.dailyTokenLimit, " token")} · 周期 ${quotaValueText(organization.periodTokenLimit, " token")} · 积分 ${quotaValueText(organization.creditLimit)}；个人额度不能高于组织额度。`
    : "当前账号没有主组织，个人额度只受角色额度约束。";
  return `<div class="section-note" style="margin-bottom:10px">${escapeHtml(organizationNote)}</div>
    <form method="post" action="/admin/users/${escapeAttr(user.id)}/quotas"><div class="field-grid">
      ${quotaInputField({ label: "每分钟请求数（RPM）", name: "rpm_limit", value: personal.rpmLimit, canManageQuota })}
      ${quotaInputField({ label: "每日 token 上限", name: "daily_token_limit", value: personal.dailyTokenLimit, canManageQuota })}
      ${quotaInputField({ label: "周期 token 配额", name: "period_token_limit", value: personal.periodTokenLimit, canManageQuota })}
      ${quotaInputField({ label: "周期积分配额", name: "credit_limit", value: personal.creditLimit, step: "0.000001", canManageQuota })}
    </div>
    <div style="margin-top:12px">${renderQuotaUsage(quota?.usage)}</div>
    ${renderQuotaWindowNote(quota?.usage)}
    <p class="section-note">留空表示不限。当前生效：RPM ${quotaValueText(effective?.rpmLimit)} · 日 ${quotaValueText(effective?.dailyTokenLimit, " token")} · 周期 ${quotaValueText(effective?.periodTokenLimit, " token")} · 积分 ${quotaValueText(effective?.creditLimit)}。</p>
    ${canManageQuota ? `<div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存个人额度</button></div>${renderCsrfField(csrfToken)}` : ""}</form>`;
}

export function renderUserDetailPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  detail,
  roles,
  canAssignRoles = true,
  canUpdate = true,
  canDisable = true,
  canResetPassword = true,
  canRevokeSessions = true,
  canManageQuota = false,
}) {
  const { user, effective, usage, quota } = detail;
  const roleChecks = roles
    .map(
      (role) =>
        `<label class="check-chip"><input type="checkbox" name="role_ids" value="${escapeAttr(role.id)}"${user.roles.some((item) => item.id === role.id) ? " checked" : ""}${canAssignRoles ? "" : " disabled"}>${escapeHtml(role.name)}</label>`,
    )
    .join("");
  const chainRows = (effective?.effective?.chain ?? [])
    .map(
      (item) =>
        `<tr><td>${escapeHtml(item.targetType)}${item.targetId ? ` · ${escapeHtml(item.targetId)}` : ""}</td><td><a class="table-link" href="/admin/model-configs?config=${encodeURIComponent(item.configId)}">${escapeHtml(item.configName)}</a></td><td class="mono">${item.revision == null ? "-" : escapeHtml(String(item.revision))}</td><td>${item.deliverable ? badge("可下发", "success", true) : badge("未发布", "warning", true)}</td><td>${item.selected ? badge("生效", "success", true) : ""}</td></tr>`,
    )
    .join("");
  const organizations = user.organizations
    .map(
      (organization) =>
        `${escapeHtml(organization.name)}${organization.isPrimary ? "（主组织）" : ""}`,
    )
    .join("、");
  const profileForm = canUpdate
    ? `<form method="post" action="/admin/users/${escapeAttr(user.id)}/update"><div class="field-grid"><div class="field"><label for="display-name">显示名</label><input class="input" id="display-name" name="display_name" value="${escapeAttr(user.displayName)}" maxlength="80"></div><div class="field"><label for="email">邮箱</label><input class="input" id="email" name="email" value="${escapeAttr(user.email ?? "")}" type="email" maxlength="200"></div><div class="field full"><span class="label">角色</span><div class="check-row">${roleChecks || '<span class="subtle">暂无角色</span>'}</div></div></div>${canAssignRoles ? "" : '<p class="hint">当前账号没有分配角色的权限，角色不会被修改。</p>'}<div class="form-actions"><span class="spacer"></span><button class="btn primary" type="submit">保存资料</button></div>${renderCsrfField(csrfToken)}</form>`
    : '<p class="muted">当前账号没有编辑用户资料的权限。</p>';
  return layout(
    { title: `用户 ${user.username}`, active: "users", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "访问控制 / 用户",
      title: user.displayName || user.username,
      description: `${user.username}${user.email ? ` · ${user.email}` : ""}`,
      actions: `<a class="btn" href="/admin/users">${icon("arrowLeft", 14)}返回用户</a>`,
    })}
    <div class="card" style="margin-bottom:14px"><div class="detail-head"><div style="display:flex;align-items:center;gap:14px">${avatar(user.displayName || user.username, 44)}<div><div class="detail-title"><h2>${escapeHtml(user.displayName || user.username)}</h2>${statusBadge(user.disabled)}</div><div class="detail-meta mono">${escapeHtml(user.id)}</div></div></div><div class="toolbar">${organizations ? badge(organizations, "outline") : badge("未加入组织")}</div></div></div>
    <div class="role-layout">
      <div>
        <section class="card"><div class="card-head"><div><h2 class="card-title">账号操作</h2><p class="card-desc">危险操作会立即生效并写入审计。</p></div></div><div class="card-body" style="display:grid;gap:8px">
          ${canResetPassword ? `<form method="post" action="/admin/users/${escapeAttr(user.id)}/reset-password" data-confirm-title="重置密码" data-confirm-description="${escapeAttr(user.displayName || user.username)} 的旧会话与网关 token 会立即失效。" data-confirm-label="重置密码">${renderCsrfField(csrfToken)}<div class="field"><label for="reset-password">新密码</label><input class="input" id="reset-password" name="password" type="password" minlength="8" required></div><button class="btn" type="submit" style="margin-top:8px">${icon("key", 13)}重置密码并下线</button></form>` : ""}
          ${canRevokeSessions ? `<form method="post" action="/admin/users/${escapeAttr(user.id)}/revoke-sessions" data-confirm-title="强制下线" data-confirm-description="撤销 ${escapeAttr(user.displayName || user.username)} 的全部管理会话与网关 token。" data-confirm-label="强制下线">${renderCsrfField(csrfToken)}<button class="btn" type="submit">强制下线</button></form><form method="post" action="/admin/users/${escapeAttr(user.id)}/revoke-gateway-tokens" data-confirm-title="撤销网关 token" data-confirm-description="撤销后客户端需要重新获取 token。" data-confirm-label="撤销 token">${renderCsrfField(csrfToken)}<button class="btn" type="submit">撤销网关 token</button></form>` : ""}
          ${canDisable ? `<form method="post" action="/admin/users/${escapeAttr(user.id)}/${user.disabled ? "enable" : "disable"}" data-confirm-title="${user.disabled ? "启用账号" : "禁用账号"}" data-confirm-description="${escapeAttr(user.displayName || user.username)} 的登录会话与网关 token 会立即失效。" data-confirm-label="${user.disabled ? "启用账号" : "禁用账号"}" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<button class="btn danger" type="submit">${user.disabled ? "启用账号" : "禁用账号"}</button></form>` : ""}
        </div></section>
        <section class="card" style="margin-top:14px"><div class="card-head"><div><h2 class="card-title">用量</h2><p class="card-desc">全部时间累计</p></div></div><div class="card-body"><div class="kv-grid"><div class="kv"><div class="k">总 Token</div><div class="v" style="font-size:18px;font-weight:650">${formatCompact(usage.totalTokens)}</div></div><div class="kv"><div class="k">请求数</div><div class="v" style="font-size:18px;font-weight:650">${formatNumber(usage.requests)}</div></div></div><div class="section-note">组织：${organizations || "未加入组织"}；最近登录：${escapeHtml(formatDateTime(user.lastLoginAt))}</div></div></section>
        <section class="card" style="margin-top:14px"><div class="card-head"><div><h2 class="card-title">个人额度</h2><p class="card-desc">从主组织额度池分配；留空表示不限。</p></div></div><div class="card-body">${renderUserQuotaForm({ user, quota, canManageQuota, csrfToken })}</div></section>
      </div>
      <div>
        <section class="card"><div class="card-head"><div><h2 class="card-title">资料与角色</h2><p class="card-desc">修改显示名、邮箱和角色。</p></div></div><div class="card-body">${profileForm}</div></section>
        <section class="card" style="margin-top:14px"><div class="card-head"><div><h2 class="card-title">生效模型配置</h2><p class="card-desc">按 user &gt; organization &gt; role &gt; global 解析。</p></div>${effective?.effective ? badge(effective.effective.assignment.targetType, "success") : badge("未配置", "warning")}</div><div class="card-body">${effective?.effective ? `<p class="muted">当前来自 <a class="table-link" href="/admin/model-configs?config=${encodeURIComponent(effective.effective.config.id)}">${escapeHtml(effective.effective.config.name)}</a> · revision ${escapeHtml(String(effective.effective.revision))}</p>` : '<p class="muted">当前没有生效的模型配置。</p>'}<div class="table-wrap"><table><thead><tr><th>层级</th><th>配置</th><th>revision</th><th>状态</th><th></th></tr></thead><tbody>${chainRows || `<tr><td colspan="5">${emptyState("没有匹配的推送", "在模型配置页推送后才会出现在这里。")}</td></tr>`}</tbody></table></div></div></section>
      </div>
    </div>`,
  );
}

export function renderUserDrawer({
  csrfToken,
  detail,
  roles,
  canAssignRoles = true,
  canUpdate = true,
  canDisable = true,
  canResetPassword = true,
  canRevokeSessions = true,
  canManageQuota = false,
}) {
  const { user, effective, usage, quota } = detail;
  const title = user.displayName || user.username;
  const subtitle = `${user.username}${user.email ? ` · ${user.email}` : ""}`;
  const organizations = user.organizations
    .map(
      (organization) =>
        `${escapeHtml(organization.name)}${organization.isPrimary ? "（主组织）" : ""}`,
    )
    .join("、");
  const roleChecks = roles
    .map(
      (role) =>
        `<label class="check-chip"><input type="checkbox" name="role_ids" value="${escapeAttr(role.id)}"${user.roles.some((item) => item.id === role.id) ? " checked" : ""}${canAssignRoles ? "" : " disabled"}>${escapeHtml(role.name)}</label>`,
    )
    .join("");
  const profileForm = canUpdate
    ? `<form method="post" action="/admin/users/${escapeAttr(user.id)}/update"><div class="field-grid"><div class="field"><label for="drawer-display-name">显示名</label><input class="input" id="drawer-display-name" name="display_name" value="${escapeAttr(user.displayName)}" maxlength="80"></div><div class="field"><label for="drawer-email">邮箱</label><input class="input" id="drawer-email" name="email" value="${escapeAttr(user.email ?? "")}" type="email" maxlength="200"></div><div class="field full"><span class="label">角色</span><div class="check-row">${roleChecks || '<span class="subtle">暂无角色</span>'}</div></div></div>${canAssignRoles ? "" : '<p class="hint">当前账号没有分配角色的权限，角色不会被修改。</p>'}<div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存资料</button></div>${renderCsrfField(csrfToken)}</form>`
    : `<div class="kv-grid"><div class="kv"><div class="k">显示名</div><div class="v">${escapeHtml(user.displayName)}</div></div><div class="kv"><div class="k">邮箱</div><div class="v">${escapeHtml(user.email ?? "-")}</div></div></div>`;
  return `<div data-drawer-template data-title="${escapeAttr(title)}" data-subtitle="${escapeAttr(subtitle)}">
    <div class="detail-section">
      <div class="toolbar">${avatar(title, 44)}<div style="min-width:0"><div style="font-size:14px;font-weight:600">${escapeHtml(title)}</div><div class="subtle mono">${escapeHtml(user.username)}</div></div><span class="spacer"></span>${statusBadge(user.disabled)}</div>
      <div class="kv-grid"><div class="kv"><div class="k">邮箱</div><div class="v">${escapeHtml(user.email ?? "-")}</div></div><div class="kv"><div class="k">组织</div><div class="v">${organizations || "未加入组织"}</div></div><div class="kv"><div class="k">最近登录</div><div class="v">${escapeHtml(formatDateTime(user.lastLoginAt))}</div></div><div class="kv"><div class="k">创建时间</div><div class="v">${escapeHtml(formatDateTime(user.createdAt))}</div></div></div>
    </div>
    <div class="detail-section"><div class="section-head"><div><h3>资料与角色</h3><p>修改后立即生效，并写入审计。</p></div></div>${profileForm}</div>
    <div class="detail-section"><div class="section-head"><div><h3>用量与模型</h3></div>${badge("全部时间")}</div><div class="kv-grid"><div class="kv"><div class="k">总 Token</div><div class="v" style="font-size:18px;font-weight:650">${formatCompact(usage.totalTokens)}</div></div><div class="kv"><div class="k">请求数</div><div class="v" style="font-size:18px;font-weight:650">${formatNumber(usage.requests)}</div></div></div><p class="section-note">生效模型：${effective?.effective ? `<a class="table-link" href="/admin/model-configs?config=${encodeURIComponent(effective.effective.config.id)}">${escapeHtml(effective.effective.config.name)}</a> · revision ${escapeHtml(String(effective.effective.revision))}` : "当前没有生效的模型配置。"}</p></div>
    <div class="detail-section"><div class="section-head"><div><h3>个人额度</h3><p>${quota?.organization ? "受主组织额度池约束。" : "未加入主组织，仅受角色额度约束。"}</p></div>${canManageQuota ? `<a class="table-link" href="/admin/users/${escapeAttr(user.id)}">配置</a>` : ""}</div>${renderQuotaUsage(quota?.usage)}<p class="section-note">生效：RPM ${quotaValueText(quota?.effective?.rpmLimit)} · 日 ${quotaValueText(quota?.effective?.dailyTokenLimit, " token")} · 周期 ${quotaValueText(quota?.effective?.periodTokenLimit, " token")} · 积分 ${quotaValueText(quota?.effective?.creditLimit)}</p></div>
    <div class="detail-section"><div class="section-head"><div><h3>账号操作</h3><p>危险操作会立即生效并写入审计。</p></div></div><div class="toolbar" style="flex-wrap:wrap">
      ${canResetPassword ? `<form method="post" action="/admin/users/${escapeAttr(user.id)}/reset-password" data-confirm-title="重置密码" data-confirm-description="${escapeAttr(title)} 的旧会话与网关 token 会立即失效。" data-confirm-label="重置密码">${renderCsrfField(csrfToken)}<div class="field" style="margin:0"><label for="drawer-reset-password">新密码</label><input class="input" id="drawer-reset-password" name="password" type="password" minlength="8" required></div><button class="btn sm" type="submit">${icon("key", 12)}重置密码</button></form>` : ""}
      ${canRevokeSessions ? `<form class="inline-form" method="post" action="/admin/users/${escapeAttr(user.id)}/revoke-sessions" data-confirm-title="强制下线" data-confirm-description="撤销 ${escapeAttr(title)} 的全部管理会话与网关 token。" data-confirm-label="强制下线">${renderCsrfField(csrfToken)}<button class="btn sm" type="submit">强制下线</button></form><form class="inline-form" method="post" action="/admin/users/${escapeAttr(user.id)}/revoke-gateway-tokens" data-confirm-title="撤销网关 token" data-confirm-description="撤销后客户端需要重新获取 token。" data-confirm-label="撤销 token">${renderCsrfField(csrfToken)}<button class="btn sm" type="submit">撤销网关 token</button></form>` : ""}
      ${canDisable ? `<form class="inline-form" method="post" action="/admin/users/${escapeAttr(user.id)}/${user.disabled ? "enable" : "disable"}" data-confirm-title="${user.disabled ? "启用账号" : "禁用账号"}" data-confirm-description="${escapeAttr(title)} 的登录会话与网关 token 会立即失效。" data-confirm-label="${user.disabled ? "启用账号" : "禁用账号"}" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<button class="btn danger sm" type="submit">${user.disabled ? "启用账号" : "禁用账号"}</button></form>` : ""}
    </div></div>
  </div>`;
}

const ROLE_PERMISSION_GROUPS = [
  { title: "用户与组织", prefixes: ["user.", "role.", "organization.", "client."] },
  { title: "模型配置", prefixes: ["model_config.", "model_secret."] },
  { title: "用量与审计", prefixes: ["usage.", "audit."] },
  { title: "系统", prefixes: ["gateway.", "admin."] },
];

function permissionGroup(permission) {
  return (
    ROLE_PERMISSION_GROUPS.find((group) =>
      group.prefixes.some((prefix) => permission.key.startsWith(prefix)),
    ) ?? ROLE_PERMISSION_GROUPS[ROLE_PERMISSION_GROUPS.length - 1]
  );
}

function roleListItems(roles, selectedRoleId) {
  return roles
    .map(
      (role) =>
        `<a class="role-item${role.id === selectedRoleId ? " active" : ""}" href="/admin/roles?role=${encodeURIComponent(role.id)}"><div class="row1"><span class="name">${escapeHtml(role.name)}</span>${role.isSystem ? badge("系统") : badge("自定义", "outline")}</div><div class="sub"><span class="mono">${escapeHtml(role.roleKey)}</span><span>·</span><span>${formatNumber(role.userCount)} 人</span></div></a>`,
    )
    .join("");
}

function renderNewRoleDialog(csrfToken) {
  return `<dialog class="admin-dialog" id="new-role-dialog" data-auto-open aria-labelledby="new-role-title">
    <div class="admin-dialog-head"><div><h2 id="new-role-title">新建角色</h2><p>创建后可在右侧配置权限与网关配额。</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${icon("x", 16)}</button></div>
    <div class="admin-dialog-body"><form id="new-role-form" method="post" action="/admin/roles"><div class="field"><label for="role-key">角色标识</label><input class="input" id="role-key" name="role_key" maxlength="64" required placeholder="例如 developer"><span class="hint">小写字母、数字、点、下划线和短横线。</span></div><div class="field"><label for="role-name">名称</label><input class="input" id="role-name" name="name" maxlength="80" required></div><div class="field"><label for="role-description">描述</label><input class="input" id="role-description" name="description" maxlength="200"></div>${renderCsrfField(csrfToken)}</form></div>
    <div class="admin-dialog-foot"><button type="button" class="btn" data-dialog-close>取消</button><button class="btn primary" type="submit" form="new-role-form">创建角色</button></div>
  </dialog>`;
}

export function renderRolesPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  roles,
  permissions,
  roleUsageToday = [],
  canWrite = true,
  selectedRoleId,
  members = [],
}) {
  const selected =
    roles.find((role) => role.id === selectedRoleId) ??
    roles.find((role) => role.id === query?.get?.("role")) ??
    roles[0];
  // 统计条：最高配额用量取当日角色用量百分比的最大值；未设配额的角色不参与计算。
  const quotaPercents = roleUsageToday
    .filter((row) => Number(row.dailyTokenLimit) > 0)
    .map((row) => (Number(row.usedTokens) / Number(row.dailyTokenLimit)) * 100);
  const maxQuotaPercent = quotaPercents.length ? Math.max(...quotaPercents) : null;
  const stats = miniStats([
    { iconName: "shield", value: formatNumber(roles.length), label: "角色数" },
    {
      iconName: "lock",
      value: formatNumber(roles.filter((role) => role.isSystem).length),
      label: "系统角色",
    },
    {
      iconName: "users",
      value: formatNumber(roles.reduce((sum, role) => sum + Number(role.userCount ?? 0), 0)),
      label: "成员分配",
    },
    { iconName: "key", value: formatNumber(permissions.length), label: "权限项" },
    {
      iconName: "zap",
      tone: maxQuotaPercent != null && maxQuotaPercent >= 80 ? "warn" : "",
      value: maxQuotaPercent == null ? "—" : `${Math.min(Math.round(maxQuotaPercent), 999)}%`,
      label: "最高配额用量",
    },
  ]);
  if (!selected) {
    return layout(
      { title: "角色与权限", active: "roles", adminName, csrfToken, query, navCounts },
      `${pageHead({ eyebrow: "访问控制 / 角色与权限", title: "角色与权限" })}${card({ title: "暂无角色", description: "至少需要一个管理员角色。", body: emptyState("暂无角色", "请先通过 CLI 或数据库种子创建角色。") })}`,
    );
  }
  return layout(
    { title: "角色与权限", active: "roles", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "访问控制 / 角色与权限",
      title: "角色与权限",
      description: "配置角色权限和网关配额；系统角色不可删除。",
      actions: canWrite
        ? `<button class="btn primary" type="button" data-open-dialog="new-role-dialog">${icon("plus", 14)}新建角色</button>`
        : "",
    })}
    ${stats}
    <div class="role-layout">
      <section class="card list-card"><div class="list-head"><span class="card-title">角色</span><span class="spacer"></span>${badge(`${roles.length} 个`)}</div><div class="role-list">${roleListItems(roles, selected.id)}</div></section>
      <section class="card detail-card">
        <div class="detail-head"><div><div class="detail-title"><h2>${escapeHtml(selected.name)}</h2>${selected.isSystem ? badge("系统角色", "warning") : badge("自定义角色", "outline")}</div><div class="detail-meta"><span class="mono">${escapeHtml(selected.roleKey)}</span><span>·</span><span>${formatNumber(selected.userCount)} 个用户</span><span>·</span><span>RPM ${selected.rpmLimit == null ? "不限" : formatNumber(selected.rpmLimit)}</span><span>·</span><span>日 token ${selected.dailyTokenLimit == null ? "不限" : formatCompact(selected.dailyTokenLimit)}</span></div></div><div class="detail-actions">${selected.isSystem ? badge("系统角色只读") : canWrite ? `<form class="inline-form" method="post" action="/admin/roles/${escapeAttr(selected.id)}/delete" data-confirm-title="删除角色" data-confirm-description="删除后 ${formatNumber(selected.userCount)} 个成员会失去对应权限。" data-confirm-label="删除角色" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<button class="btn danger sm" type="submit">${icon("trash", 13)}删除角色</button></form>` : ""}</div></div>
        <div data-tabs>
          <div class="tabs">${[
            ["permissions", "权限"],
            ["quotas", "配额"],
            ["members", "成员"],
          ]
            .map(
              ([key, label], index) =>
                `<button class="tab${index === 0 ? " active" : ""}" type="button" data-tab="${key}">${label}</button>`,
            )
            .join("")}</div>
          <div class="detail-body" data-tab-panel="permissions">${renderRolePermissions(selected, permissions, canWrite, csrfToken)}</div>
          <div class="detail-body" data-tab-panel="quotas" hidden>${renderRoleQuotas(selected, canWrite, csrfToken)}</div>
          <div class="detail-body" data-tab-panel="members" hidden>${renderRoleMembers(selected, members, canWrite, csrfToken)}</div>
        </div>
      </section>
    </div>
    ${canWrite ? renderNewRoleDialog(csrfToken) : ""}`,
  );
}

function renderRolePermissions(role, permissions, canWrite, csrfToken) {
  const grouped = new Map(ROLE_PERMISSION_GROUPS.map((group) => [group.title, []]));
  for (const permission of permissions) {
    grouped.get(permissionGroup(permission).title).push(permission);
  }
  const groups = [...grouped.entries()]
    .filter(([, items]) => items.length)
    .map(([title, items]) => {
      const checked = items.filter((item) => role.permissions.includes(item.key)).length;
      return `<div class="permission-group" data-check-scope><div class="permission-group-head"><div><h4>${escapeHtml(title)}</h4><p>已选 ${checked} / ${items.length} 项</p></div><label class="inline" style="font-size:11px"><input class="checkbox" type="checkbox" data-check-all ${checked === items.length ? "checked" : ""}${canWrite && !role.isSystem ? "" : " disabled"}>全选</label></div><form method="post" action="/admin/roles/${escapeAttr(role.id)}/permissions">${renderCsrfField(csrfToken)}${items
        .map(
          (permission) =>
            `<div class="permission-row"><label><input class="checkbox" type="checkbox" name="permission_keys" value="${escapeAttr(permission.key)}"${role.permissions.includes(permission.key) ? " checked" : ""}${canWrite && !role.isSystem ? "" : " disabled"}><span><span class="p-name">${escapeHtml(permission.description)}</span><span class="p-desc">${escapeHtml(permission.key)}</span></span></label></div>`,
        )
        .join(
          "",
        )}${canWrite && !role.isSystem ? `<div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存权限</button></div>` : ""}</form></div>`;
    })
    .join("");
  return `<div class="toolbar" style="margin-bottom:12px"><div class="input-icon-wrap" style="flex:1 1 260px">${icon("search", 14)}<input class="input" id="permission-search" placeholder="搜索权限名称或 key" data-permission-search></div><span class="muted" style="font-size:11.5px">${role.roleKey === "admin" ? "管理员角色固定拥有全部权限。" : "修改后立即生效，并写入审计。"}</span></div>${groups}`;
}

function renderRoleQuotas(role, canWrite, csrfToken) {
  return `<form method="post" action="/admin/roles/${escapeAttr(role.id)}/quotas"><div class="field-grid"><div class="field"><label for="rpm-limit">每分钟请求数（RPM）</label><input class="input" id="rpm-limit" name="rpm_limit" type="number" min="0" value="${role.rpmLimit ?? ""}" placeholder="不限"${canWrite ? "" : " disabled"}></div><div class="field"><label for="daily-limit">每日 token 上限</label><input class="input" id="daily-limit" name="daily_token_limit" type="number" min="0" value="${role.dailyTokenLimit ?? ""}" placeholder="不限"${canWrite ? "" : " disabled"}></div></div><p class="section-note">同一账号有多个角色时取最宽松的限制；留空表示不限。</p>${canWrite ? `<div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存配额</button></div>${renderCsrfField(csrfToken)}` : ""}</form>`;
}

function renderRoleMembers(role, members, canWrite, csrfToken) {
  const canRemove = canWrite && role.roleKey !== "admin";
  const rows = members
    .map((user) => {
      const organizations = userOrganizationNames(user);
      return `<tr><td><div class="cell-main">${avatar(user.displayName || user.username, 26)}<div><div class="cell-title">${escapeHtml(user.displayName || user.username)}</div><div class="cell-sub mono">${escapeHtml(user.username)}</div></div></div></td><td class="cell-muted">${escapeHtml(organizations || "-")}</td><td>${statusBadge(user.disabled)}</td><td class="table-actions">${canRemove ? `<form class="inline-form" method="post" action="/admin/roles/${escapeAttr(role.id)}/members/remove" data-confirm-title="移除成员" data-confirm-description="${escapeAttr(user.displayName || user.username)} 会失去「${escapeAttr(role.name)}」的权限。" data-confirm-label="移除成员" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<input type="hidden" name="account_id" value="${escapeAttr(user.id)}"><button class="btn ghost sm" type="submit">移除</button></form>` : ""}</td></tr>`;
    })
    .join("");
  return `<div class="toolbar" style="margin-bottom:10px"><span class="muted" style="font-size:11.5px">共 ${formatNumber(role.userCount)} 个成员</span><span class="spacer"></span>${canWrite ? `<a class="btn sm" href="/admin/users?role=${encodeURIComponent(role.id)}">${icon("plus", 13)}分配成员</a>` : ""}</div><div class="table-wrap"><table><thead><tr><th>用户</th><th>组织</th><th>状态</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="4">${emptyState("没有成员", "把用户分配到这个角色后会显示在这里。")}</td></tr>`}</tbody></table></div>${role.roleKey === "admin" ? '<p class="section-note">管理员角色成员不能在角色页移除，避免误锁管理入口。</p>' : ""}`;
}
