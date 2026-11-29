/** Admin listener 的 HTML 页面路由（登录、概览与详情页）。 */
import {
  ADMIN_SESSION_TTL_MS,
  buildClearSessionCookie,
  buildSessionCookie,
} from "./admin-auth.mjs";
import { hasPermission } from "./admin-store.mjs";
import { readAdminForm, usageToCsv } from "./admin-http-utils.mjs";
import { sendHtml, sendRedirect } from "./http-utils.mjs";
import { escapeHtml, renderAdminLoginPage } from "./admin-layout.mjs";
import {
  renderDashboardPage,
  renderRolesPage,
  renderUserDetailPage,
  renderUserDrawer,
  renderUsersPage,
} from "./admin-pages.mjs";
import { renderOrganizationsPage } from "./admin-pages-organizations.mjs";
import {
  renderAuditPage,
  renderModelConfigDetailPage,
  renderModelConfigDrawer,
  renderModelConfigsPage,
  renderSettingsPage,
  renderUsagePage,
} from "./admin-pages-system.mjs";
import { renderClientsPage } from "./admin-pages-clients.mjs";
import { renderFeedbackDetailPage, renderFeedbackPage } from "./admin-pages-feedback.mjs";
import { renderPluginMarketplacePage } from "./admin-pages-plugin-marketplace.mjs";
import { renderClientPackagesPage } from "./admin-pages-client-packages.mjs";
import { CLIENT_PACKAGE_MAX_BYTES } from "./admin-client-packages-service.mjs";
import { buildPluginPackageUrl } from "./plugin-packages.mjs";
import { buildClientPackageUrl } from "./client-packages.mjs";
import { resolveClientUpdateLatestVersion } from "./client-update-config.mjs";
import { resolveDeploymentLinks } from "./deployment-links.mjs";
import { formatDateInTimeZone, shiftDate } from "./admin-time.mjs";

const PAGE_LIMIT = 50;

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function usersToCsv(users) {
  const header = [
    "username",
    "display_name",
    "email",
    "roles",
    "organizations",
    "status",
    "last_login_at",
  ];
  const rows = users.map((user) => [
    user.username,
    user.displayName,
    user.email ?? "",
    user.roles.map((role) => role.name).join("|"),
    (user.organizations ?? []).map((organization) => organization.name).join("|"),
    user.disabled ? "disabled" : "active",
    user.lastLoginAt ?? "",
  ]);
  return `\ufeff${[header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

function isSecure(request, context) {
  return context.secureCookies ?? Boolean(request.socket.encrypted);
}

export function sendErrorPage(response, status, title, message) {
  sendHtml(
    response,
    status,
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="font:15px/1.6 -apple-system,sans-serif;padding:40px"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><p><a href="/admin">返回管理首页</a> · <a href="/admin/login">重新登录</a></p></body></html>`,
  );
}

function requirePage(response, auth, permission) {
  if (hasPermission(auth.access, permission)) {
    return true;
  }
  sendErrorPage(response, 403, "没有权限", "当前账号没有访问该页面的权限。");
  return false;
}

export async function handleAdminLogin(request, response, url, context, auth) {
  if (request.method === "GET") {
    if (auth) {
      sendRedirect(response, "/admin", 302);
      return;
    }
    sendHtml(response, 200, renderAdminLoginPage({ next: url.searchParams.get("next") ?? "" }));
    return;
  }
  if (request.method !== "POST") {
    sendErrorPage(response, 405, "方法不允许", "请使用登录表单。");
    return;
  }
  const form = await readAdminForm(request);
  const nextParam = form.get("next") ?? "";
  const next = nextParam.startsWith("/admin") && !nextParam.startsWith("//") ? nextParam : "/admin";
  const result = await context.adminAuth.login(request, form.get("username"), form.get("password"));
  if (!result.ok) {
    sendHtml(response, 401, renderAdminLoginPage({ error: result.error, next }));
    return;
  }
  response.setHeader(
    "set-cookie",
    buildSessionCookie(result.token, {
      secure: isSecure(request, context),
      maxAgeSeconds: Math.floor(ADMIN_SESSION_TTL_MS / 1000),
    }),
  );
  sendRedirect(response, next, 303);
}

export async function handleAdminLogout(request, response, auth, context) {
  if (request.method !== "POST") {
    sendErrorPage(response, 405, "方法不允许", "请从管理页退出。");
    return;
  }
  const form = await readAdminForm(request);
  if (auth && !context.adminAuth.verifyCsrf(auth.session, form.get("_csrf"))) {
    sendErrorPage(response, 403, "CSRF 校验失败", "请刷新页面后重试。");
    return;
  }
  await context.adminAuth.logout(request);
  response.setHeader("set-cookie", buildClearSessionCookie({ secure: isSecure(request, context) }));
  sendRedirect(response, "/admin/login", 303);
}

export async function handleAdminPage(request, response, url, auth, context) {
  if (request.method !== "GET") {
    sendErrorPage(response, 405, "方法不允许", "页面路由只接受 GET 请求。");
    return;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const service = context.adminService;
  const pageOptions = {
    csrfToken: auth.session.csrfToken,
    adminName: auth.session.account?.displayName ?? auth.session.account?.username ?? "",
    query: url.searchParams,
    navCounts: await service.getNavCounts(),
  };

  if (segments.length === 1) {
    if (!requirePage(response, auth, "admin.dashboard.read")) return;
    const to = formatDateInTimeZone();
    const from = shiftDate(to, -6);
    const [dashboard, usageReport] = await Promise.all([
      service.getDashboard(),
      service.getUsageReport({ from, to }),
    ]);
    sendHtml(response, 200, renderDashboardPage({ ...pageOptions, dashboard, usageReport }));
    return;
  }

  if (segments[1] === "users") {
    if (!requirePage(response, auth, "user.read")) return;
    if (segments[2] === "export" && segments.length === 3) {
      const filters = {
        search: url.searchParams.get("search") ?? "",
        roleId: url.searchParams.get("role") ?? "",
        status: url.searchParams.get("status") ?? "",
      };
      // 导出按 200 条分页拉取，避免只导出首屏。
      const rows = [];
      for (let offset = 0; offset < 10_000; offset += 200) {
        const page = await service.listUsers({ ...filters, limit: 200, offset });
        rows.push(...page.items);
        if (rows.length >= page.total) break;
      }
      sendHtml(response, 200, usersToCsv(rows), {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="zcode-users-${Date.now()}.csv"`,
      });
      return;
    }
    if (segments.length === 4 && segments[3] === "drawer") {
      const detail = await service.getUserDetail(segments[2]);
      if (!detail) {
        sendErrorPage(response, 404, "用户不存在", "请刷新用户列表后重试。");
        return;
      }
      const roleData = await service.listRoles();
      sendHtml(
        response,
        200,
        renderUserDrawer({
          csrfToken: pageOptions.csrfToken,
          detail,
          roles: roleData.roles,
          canAssignRoles: hasPermission(auth.access, "user.role.assign"),
          canUpdate: hasPermission(auth.access, "user.update"),
          canDisable: hasPermission(auth.access, "user.disable"),
          canResetPassword: hasPermission(auth.access, "user.reset_password"),
          canRevokeSessions: hasPermission(auth.access, "session.revoke"),
          canManageQuota: hasPermission(auth.access, "gateway.manage"),
        }),
      );
      return;
    }
    if (segments.length === 2) {
      const search = url.searchParams.get("search") ?? "";
      const roleId = url.searchParams.get("role") ?? "";
      const status = url.searchParams.get("status") ?? "";
      const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
      // 统计条指标（账号总数/正常/已禁用/今日请求/今日 Token）来自全局 counts 与当日用量汇总，
      // 不能用当前筛选分页的结果拼凑。
      const [users, roleData, dashboard] = await Promise.all([
        service.listUsers({ search, roleId, status, limit: PAGE_LIMIT, offset }),
        service.listRoles(),
        service.getDashboard(),
      ]);
      sendHtml(
        response,
        200,
        renderUsersPage({
          ...pageOptions,
          users: users.items,
          total: users.total,
          roles: roleData.roles,
          dashboard,
          search,
          roleId,
          status,
          limit: PAGE_LIMIT,
          offset,
          canCreate: hasPermission(auth.access, "user.create"),
          canAssignRoles: hasPermission(auth.access, "user.role.assign"),
          canUpdate: hasPermission(auth.access, "user.update"),
          canDisable: hasPermission(auth.access, "user.disable"),
        }),
      );
      return;
    }
    const detail = await service.getUserDetail(segments[2]);
    if (!detail) {
      sendErrorPage(response, 404, "用户不存在", "请返回用户列表重新选择。");
      return;
    }
    const roleData = await service.listRoles();
    sendHtml(
      response,
      200,
      renderUserDetailPage({
        ...pageOptions,
        detail,
        roles: roleData.roles,
        canAssignRoles: hasPermission(auth.access, "user.role.assign"),
        canUpdate: hasPermission(auth.access, "user.update"),
        canDisable: hasPermission(auth.access, "user.disable"),
        canResetPassword: hasPermission(auth.access, "user.reset_password"),
        canRevokeSessions: hasPermission(auth.access, "session.revoke"),
        canManageQuota: hasPermission(auth.access, "gateway.manage"),
      }),
    );
    return;
  }

  if (segments[1] === "roles") {
    if (!requirePage(response, auth, "role.read")) return;
    // 「最高配额用量」需要当日角色用量，与角色列表并行取数。
    const [data, dashboard] = await Promise.all([service.listRoles(), service.getDashboard()]);
    const selectedRoleId = segments[2] ?? url.searchParams.get("role") ?? undefined;
    if (segments.length > 2 && !data.roles.some((item) => item.id === segments[2])) {
      sendErrorPage(response, 404, "角色不存在", "请返回角色列表重新选择。");
      return;
    }
    const selectedRole =
      data.roles.find((role) => role.id === selectedRoleId) ?? data.roles[0] ?? null;
    const members = selectedRole
      ? (await service.listUsers({ roleId: selectedRole.id, limit: 200 })).items
      : [];
    sendHtml(
      response,
      200,
      renderRolesPage({
        ...pageOptions,
        roles: data.roles,
        permissions: data.permissions,
        roleUsageToday: dashboard.roleUsageToday,
        selectedRoleId: selectedRole?.id,
        members,
        canWrite: hasPermission(auth.access, "role.write"),
      }),
    );
    return;
  }

  if (segments[1] === "organizations") {
    if (!requirePage(response, auth, "organization.read")) return;
    // 「已推送配置」按有生效推送的组织数统计，与组织列表并行取数。
    const [organizations, assignments] = await Promise.all([
      service.listOrganizations(),
      service.listActiveAssignments(),
    ]);
    const requestedId = segments[2] ?? url.searchParams.get("org") ?? "";
    const selectedId =
      requestedId && organizations.some((organization) => organization.id === requestedId)
        ? requestedId
        : segments.length > 2
          ? null
          : (organizations[0]?.id ?? null);
    if (segments.length > 2 && !selectedId) {
      sendErrorPage(response, 404, "组织不存在", "请返回组织列表重新选择。");
      return;
    }
    const [organization, userData] = selectedId
      ? await Promise.all([
          service.getOrganizationDetail(selectedId),
          service.listUsers({ limit: 200 }),
        ])
      : [null, { items: [] }];
    sendHtml(
      response,
      200,
      renderOrganizationsPage({
        ...pageOptions,
        organizations,
        assignments,
        organization,
        users: userData.items,
        canWrite: hasPermission(auth.access, "organization.write"),
        canManageQuota: hasPermission(auth.access, "gateway.manage"),
      }),
    );
    return;
  }

  if (segments[1] === "model-configs") {
    if (!requirePage(response, auth, "model_config.read")) return;
    const resolvePermissions = () => ({
      canWrite: hasPermission(auth.access, "model_config.write"),
      canPublish: hasPermission(auth.access, "model_config.publish"),
      canManageSecret: hasPermission(auth.access, "model_secret.write"),
    });
    const loadDetailContext = async (configId) => {
      const detail = await service.getModelConfigDetail(configId);
      if (!detail) {
        sendErrorPage(response, 404, "模型配置不存在", "请返回配置列表重新选择。");
        return null;
      }
      const [userData, roleData, organizations] = await Promise.all([
        service.listUsers({ limit: 200 }),
        service.listRoles(),
        service.listOrganizations(),
      ]);
      return {
        detail,
        users: userData.items,
        roles: roleData.roles,
        organizations,
      };
    };
    // 抽屉片段：与用户抽屉同为 GET fragment，携带 CSRF 与既有权限检查结果。
    if (segments.length === 4 && segments[3] === "drawer") {
      const context = await loadDetailContext(segments[2]);
      if (!context) return;
      sendHtml(
        response,
        200,
        renderModelConfigDrawer({
          csrfToken: pageOptions.csrfToken,
          ...context,
          ...resolvePermissions(),
        }),
      );
      return;
    }
    // 独立详情页：无脚本回退，也承接 dashboard/详情页里的直达链接。
    if (segments.length === 3) {
      const context = await loadDetailContext(segments[2]);
      if (!context) return;
      sendHtml(
        response,
        200,
        renderModelConfigDetailPage({ ...pageOptions, ...context, ...resolvePermissions() }),
      );
      return;
    }
    // 列表页：只取配置列表；详情由前端按 ?config= 或行点击异步拉取抽屉片段。
    const configs = await service.listModelConfigs();
    sendHtml(
      response,
      200,
      renderModelConfigsPage({
        ...pageOptions,
        configs,
        ...resolvePermissions(),
      }),
    );
    return;
  }

  if (segments[1] === "usage") {
    if (segments.length === 3 && segments[2] === "export") {
      if (!requirePage(response, auth, "usage.read_all")) return;
      const rows = await service.exportUsage({
        from: url.searchParams.get("from"),
        to: url.searchParams.get("to"),
        accountId: url.searchParams.get("account_id"),
        source: url.searchParams.get("source"),
      });
      sendHtml(response, 200, usageToCsv(rows), {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="zcode-usage-${Date.now()}.csv"`,
      });
      return;
    }
    if (!requirePage(response, auth, "usage.read_all")) return;
    const page = Math.max(Number(url.searchParams.get("page")) || 1, 1);
    const [report, userData] = await Promise.all([
      service.getUsageReport(
        {
          from: url.searchParams.get("from"),
          to: url.searchParams.get("to"),
          accountId: url.searchParams.get("account_id"),
          source: url.searchParams.get("source"),
        },
        { page, pageSize: 20 },
      ),
      service.listUsers({ limit: 200 }),
    ]);
    sendHtml(
      response,
      200,
      renderUsagePage({
        ...pageOptions,
        query: new URLSearchParams(url.searchParams),
        report,
        accounts: userData.items,
      }),
    );
    return;
  }

  if (segments[1] === "clients") {
    if (!requirePage(response, auth, "client.read")) return;
    const page = Math.max(Number(url.searchParams.get("page")) || 1, 1);
    const [clients, userData] = await Promise.all([
      service.getClients({
        status: url.searchParams.get("status") ?? "",
        accountId: url.searchParams.get("account_id") ?? "",
        search: url.searchParams.get("search") ?? "",
        page,
        pageSize: 20,
      }),
      service.listUsers({ limit: 200 }),
    ]);
    sendHtml(
      response,
      200,
      renderClientsPage({
        ...pageOptions,
        clients,
        accounts: userData.items,
        filters: {
          status: url.searchParams.get("status") ?? "",
          accountId: url.searchParams.get("account_id") ?? "",
          search: url.searchParams.get("search") ?? "",
        },
        canManage: hasPermission(auth.access, "client.manage"),
      }),
    );
    return;
  }

  if (segments[1] === "feedback") {
    if (!requirePage(response, auth, "feedback.read")) return;
    if (segments.length === 3) {
      let item = null;
      try {
        item = await service.getFeedbackDetail(segments[2]);
      } catch {
        item = null;
      }
      if (!item) {
        sendErrorPage(response, 404, "反馈不存在", "请返回反馈列表重新选择。");
        return;
      }
      sendHtml(
        response,
        200,
        renderFeedbackDetailPage({
          ...pageOptions,
          item,
          canManage: hasPermission(auth.access, "feedback.manage"),
        }),
      );
      return;
    }
    if (segments.length > 3) {
      sendErrorPage(response, 404, "页面不存在", "请返回反馈列表重新选择。");
      return;
    }
    const data = await service.listFeedback({
      status: url.searchParams.get("status") ?? "",
      kind: url.searchParams.get("kind") ?? "",
      search: url.searchParams.get("search") ?? "",
      page: url.searchParams.get("page"),
      pageSize: url.searchParams.get("page_size"),
    });
    sendHtml(
      response,
      200,
      renderFeedbackPage({
        ...pageOptions,
        data,
      }),
    );
    return;
  }

  if (segments[1] === "plugin-marketplace") {
    if (!requirePage(response, auth, "plugin_marketplace.read")) return;
    const origin = typeof context.publicOrigin === "function" ? context.publicOrigin() : "";
    const [overview, packageRecords] = await Promise.all([
      service.getPluginMarketplaceOverview(),
      service.listPluginPackages(),
    ]);
    const packages = packageRecords.map((item) => ({
      ...item,
      url: buildPluginPackageUrl(origin, item.objectKey),
    }));
    sendHtml(
      response,
      200,
      renderPluginMarketplacePage({
        ...pageOptions,
        overview,
        packages,
        origin,
        canManage: hasPermission(auth.access, "plugin_marketplace.manage"),
      }),
    );
    return;
  }

  if (segments[1] === "audit") {
    if (!requirePage(response, auth, "audit.read")) return;
    const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
    const [logs, total] = await Promise.all([
      service.listAudit({ limit: PAGE_LIMIT, offset }),
      service.countAudit(),
    ]);
    sendHtml(
      response,
      200,
      renderAuditPage({ ...pageOptions, logs, limit: PAGE_LIMIT, offset, total }),
    );
    return;
  }

  if (segments[1] === "client-packages") {
    if (!requirePage(response, auth, "client_packages.read")) return;
    const origin = typeof context.publicOrigin === "function" ? context.publicOrigin() : "";
    let packages = [];
    let packageError = "";
    try {
      packages = (await service.listClientPackages()).map((item) => ({
        ...item,
        url: buildClientPackageUrl(origin, item.objectKey),
      }));
    } catch (error) {
      packageError = error instanceof Error ? error.message : String(error);
    }
    let clientUpdate = {};
    try {
      clientUpdate = (await service.getClientUpdateConfig()) ?? {};
    } catch {
      clientUpdate = {};
    }
    const updateEnvEntries = Object.entries(context.env ?? {})
      .filter(
        ([name]) =>
          name === "LOCAL_ACCOUNT_CLIENT_LATEST_VERSION" ||
          name === "LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY" ||
          name === "LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL" ||
          name.startsWith("LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_") ||
          name.startsWith("LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_"),
      )
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => ({ name, value: typeof value === "string" ? value : "" }));
    sendHtml(
      response,
      200,
      renderClientPackagesPage({
        ...pageOptions,
        origin,
        packages,
        packageError,
        storageConfigured: Boolean(context.objectStorage),
        canManage: hasPermission(auth.access, "client_packages.manage"),
        latestVersion: resolveClientUpdateLatestVersion({
          env: context.env,
          overrides: clientUpdate,
        }),
        envEntries: updateEnvEntries,
        clientUpdate,
        packageMaxBytes: CLIENT_PACKAGE_MAX_BYTES,
      }),
    );
    return;
  }

  if (segments[1] === "settings") {
    if (!requirePage(response, auth, "admin.dashboard.read")) return;
    const [retention, clientPresence, deploymentLinks, feedbackNotification] = await Promise.all([
      service.getRetention(),
      service.getClientPresence(),
      service.getDeploymentLinks(),
      service.getFeedbackNotification(),
    ]);
    // 展示当前真实生效地址：未配置时由本服务内置页面兜底，客户端无需额外配置。
    const effectiveLinks = resolveDeploymentLinks({
      origin: typeof context.publicOrigin === "function" ? context.publicOrigin() : "",
      env: context.env,
      overrides: deploymentLinks,
    });
    sendHtml(
      response,
      200,
      renderSettingsPage({
        ...pageOptions,
        retention,
        clientPresence,
        deploymentLinks,
        effectiveLinks,
        feedbackNotification,
        canWrite: hasPermission(auth.access, "gateway.manage"),
      }),
    );
    return;
  }

  sendErrorPage(response, 404, "页面不存在", "请从左侧导航进入管理功能。");
}
