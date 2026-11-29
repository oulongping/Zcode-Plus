/** 管理端 HTML 布局、导航与登录页。 */
import { escapeHtml, icon, renderFlash } from "./admin-ui/components.mjs";

export { escapeHtml, formatDateTime, formatNumber } from "./admin-ui/components.mjs";

/** 与桌面端一致的新品牌标记：Z 字形 + 右上角蓝色加号，颜色跟随 brand-mark 前景色。 */
const BRAND_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="15" fill="none" viewBox="0 0 292 218" aria-hidden="true" focusable="false"><path fill="currentColor" d="M134.4 0.130152L116.48 25.6022C113.665 29.5699 109.054 32.0019 104.064 32.0019H6.3999V0Z"/><path fill="currentColor" d="M256 0.130127L102.401 217.732H0L153.599 0.130127H256Z"/><path fill="currentColor" d="M121.601 217.732L139.65 192.134C142.465 188.166 147.076 185.734 152.067 185.734H249.604V217.736H121.601Z"/><g fill="#4DA3FF"><rect x="262" y="27" width="28" height="10" rx="5"/><rect x="271" y="18" width="10" height="28" rx="5"/></g></svg>`;

const ADMIN_FAVICON = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23000'/%3E%3Cg transform='translate(12 17) scale(0.137)'%3E%3Cpath fill='%23fff' d='M134.4 0.130152L116.48 25.6022C113.665 29.5699 109.054 32.0019 104.064 32.0019H6.3999V0Z'/%3E%3Cpath fill='%23fff' d='M256 0.130127L102.401 217.732H0L153.599 0.130127H256Z'/%3E%3Cpath fill='%23fff' d='M121.601 217.732L139.65 192.134C142.465 188.166 147.076 185.734 152.067 185.734H249.604V217.736H121.601Z'/%3E%3Cg fill='%234DA3FF'%3E%3Crect x='262' y='27' width='28' height='10' rx='5'/%3E%3Crect x='271' y='18' width='10' height='28' rx='5'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E`;

const NAV_GROUPS = [
  {
    title: "工作台",
    items: [{ key: "dashboard", href: "/admin", label: "概览", icon: "dashboard" }],
  },
  {
    title: "访问控制",
    items: [
      { key: "users", href: "/admin/users", label: "用户", icon: "users" },
      { key: "roles", href: "/admin/roles", label: "角色与权限", icon: "shield" },
      { key: "organizations", href: "/admin/organizations", label: "组织", icon: "building" },
      { key: "clients", href: "/admin/clients", label: "客户端", icon: "server" },
    ],
  },
  {
    title: "模型服务",
    items: [
      { key: "model-configs", href: "/admin/model-configs", label: "模型配置", icon: "sliders" },
      { key: "usage", href: "/admin/usage", label: "使用详情", icon: "chart" },
    ],
  },
  {
    title: "运营",
    items: [
      { key: "feedback", href: "/admin/feedback", label: "反馈", icon: "message" },
      {
        key: "plugin-marketplace",
        href: "/admin/plugin-marketplace",
        label: "插件市场",
        icon: "package",
      },
      {
        key: "client-packages",
        href: "/admin/client-packages",
        label: "客户端安装包",
        icon: "download",
      },
    ],
  },
  {
    title: "系统",
    items: [
      { key: "audit", href: "/admin/audit", label: "审计日志", icon: "audit" },
      { key: "settings", href: "/admin/settings", label: "设置", icon: "settings" },
    ],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((group) =>
  group.items.map((item) => ({ ...item, group: group.title })),
);

function resolveNavItem(active) {
  return ALL_NAV_ITEMS.find((item) => item.key === active) ?? ALL_NAV_ITEMS[0];
}

export function renderAdminLayout({
  title,
  active = "",
  adminName = "",
  csrfToken = "",
  content,
  query,
  navCounts = null,
}) {
  const current = resolveNavItem(active);
  const countFor = (key) =>
    navCounts
      ? {
          users: navCounts.users,
          roles: navCounts.roles,
          organizations: navCounts.organizations,
          "model-configs": navCounts.modelConfigs,
          feedback: navCounts.feedback,
        }[key]
      : null;
  const nav = NAV_GROUPS.map(
    (group) =>
      `<div class="nav-group"><div class="nav-title">${escapeHtml(group.title)}</div>${group.items
        .map((item) => {
          const count = countFor(item.key);
          return `<a class="nav-item${item.key === current.key ? " active" : ""}" href="${item.href}"${item.key === current.key ? ' aria-current="page"' : ""}>${icon(item.icon, 16)}<span class="nav-label">${escapeHtml(item.label)}</span>${count == null ? "" : `<span class="nav-count">${escapeHtml(String(count))}</span>`}</a>`;
        })
        .join("")}</div>`,
  ).join("");
  const commandItems = ALL_NAV_ITEMS.map(
    (item) =>
      `<button type="button" class="command-item" data-command-href="${item.href}" data-command-label="${escapeHtml(`${item.label} ${item.group}`)}">${icon(item.icon, 14)}<span>${escapeHtml(item.label)}</span><span class="shortcut">${escapeHtml(item.group)}</span></button>`,
  ).join("");

  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="zcode-admin-csrf" content="${escapeHtml(csrfToken)}">
<title>${escapeHtml(title)} · Zcode-Plus 管理控制台</title>
<link rel="icon" href="${ADMIN_FAVICON}">
<link rel="stylesheet" href="/admin/assets/admin.css">
<script src="/admin/assets/theme.js"></script>
<script src="/admin/assets/admin.js" defer></script>
</head>
<body data-page="${escapeHtml(current.key)}">
<div class="app">
  <aside class="sidebar" id="admin-sidebar">
    <div class="brand">
      <div class="brand-mark">${BRAND_MARK_SVG}</div>
      <div><div class="brand-name">Zcode-Plus 管理</div><div class="brand-sub">本地账号服务</div></div>
      <button class="icon-btn sidebar-close" type="button" aria-label="关闭导航" data-sidebar-toggle>${icon("x", 16)}</button>
    </div>
    <nav class="nav" aria-label="管理导航">${nav}</nav>
    <div class="sidebar-foot">
      <div class="env-pill"><span class="dot"></span>本地环境 · HTTPS</div>
      <div class="sidebar-user">
        <span class="avatar" style="width:26px;height:26px;background:#111;color:#fff;font-size:11px">管</span>
        <span class="meta"><span class="name">${escapeHtml(adminName || "管理员")}</span><span class="role">管理员</span></span>
        <form method="post" action="/admin/logout" class="inline-form" style="margin-left:auto">
          <input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}">
          <button class="icon-btn" type="submit" aria-label="退出登录" title="退出登录">${icon("logout", 15)}</button>
        </form>
      </div>
    </div>
  </aside>
  <div class="main">
    <header class="topbar">
      <button class="icon-btn menu-btn" type="button" aria-label="打开导航" data-sidebar-toggle>${icon("list", 17)}</button>
      <div class="crumb"><span>${escapeHtml(current.group)}</span>${icon("chevronRight", 12)}<strong>${escapeHtml(current.label)}</strong></div>
      <button class="topbar-search" type="button" data-command-open aria-label="搜索页面或操作">${icon("search", 14)}<span class="search-text">搜索页面或操作…</span><kbd>⌘K</kbd></button>
      <button class="icon-btn bordered" type="button" aria-label="切换主题" data-theme-toggle>${icon("moon", 15)}</button>
    </header>
    <main class="page">
      ${renderFlash(query)}
      ${content}
    </main>
  </div>
</div>
<div class="sidebar-backdrop" data-sidebar-toggle hidden></div>
<dialog class="command-dialog" id="admin-command" aria-label="搜索页面或操作">
  <div class="command-input">${icon("search", 16)}<input type="search" placeholder="搜索页面或操作…" data-command-input aria-label="搜索页面或操作"><kbd class="mono subtle">ESC</kbd></div>
  <div class="command-list" data-command-list>
    ${commandItems}
    <button type="button" class="command-item" data-command-href="/admin/users" data-command-action="new-user" data-command-label="新建用户">${icon("plus", 14)}<span>新建用户</span><span class="shortcut">操作</span></button>
    <button type="button" class="command-item" data-command-href="/admin/model-configs" data-command-action="new-config" data-command-label="新建模型配置">${icon("sliders", 14)}<span>新建模型配置</span><span class="shortcut">操作</span></button>
  </div>
  <div class="command-empty" data-command-empty hidden>没有匹配结果</div>
</dialog>
<dialog class="admin-dialog" id="admin-confirm" aria-labelledby="admin-confirm-title">
  <div class="admin-dialog-head"><div><h2 id="admin-confirm-title"></h2><p data-confirm-description></p></div><button type="button" class="icon-btn" aria-label="关闭" data-confirm-cancel>${icon("x", 16)}</button></div>
  <div class="admin-dialog-body"><div data-confirm-body></div><div class="form-error" data-confirm-error hidden></div></div>
  <div class="admin-dialog-foot"><button type="button" class="btn" data-confirm-cancel>取消</button><button type="button" class="btn primary" data-confirm-submit>确认</button></div>
</dialog>
<div class="drawer-backdrop" id="admin-drawer-backdrop" hidden></div>
<aside class="detail-drawer" id="admin-drawer" aria-hidden="true">
  <div class="detail-drawer-head"><div><h2 data-drawer-title></h2><p data-drawer-subtitle></p></div><button type="button" class="icon-btn" aria-label="关闭" data-drawer-close>${icon("x", 16)}</button></div>
  <div class="detail-drawer-body" data-drawer-body></div>
</aside>
<div class="toast-root" id="admin-toast-root"></div>
</body>
</html>`;
}

export function renderAdminLoginPage({ error, next = "" }) {
  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>管理员登录 · Zcode-Plus</title>
<link rel="icon" href="${ADMIN_FAVICON}">
<link rel="stylesheet" href="/admin/assets/admin.css">
<script src="/admin/assets/theme.js"></script>
</head>
<body class="login-page">
<main class="login-card">
  <div class="login-brand"><div class="brand-mark">${BRAND_MARK_SVG}</div><div><div class="brand-name">Zcode-Plus 管理控制台</div><div class="brand-sub">本地账号服务</div></div></div>
  <h1 class="login-title">管理员登录</h1>
  <p class="login-desc">仅限拥有管理权限的本地账号登录。</p>
  ${error ? `<div class="flash error" role="alert"><span class="flash-icon">${icon("alert", 14)}</span><span>${escapeHtml(error)}</span></div>` : ""}
  <form class="login-form" method="post" action="/admin/login">
    <input type="hidden" name="next" value="${escapeHtml(next)}">
    <div class="field"><label for="login-username">用户名</label><input class="input" id="login-username" name="username" maxlength="64" autocomplete="username" autofocus required></div>
    <div class="field"><label for="login-password">密码</label><input class="input" id="login-password" name="password" type="password" maxlength="256" autocomplete="current-password" required></div>
    <button class="btn primary" type="submit">登录</button>
  </form>
  <div class="login-foot">本地账号服务 · 仅监听本机与局域网</div>
</main>
</body>
</html>`;
}

export { renderCsrfField } from "./admin-ui/components.mjs";
export { renderFlash } from "./admin-ui/components.mjs";
