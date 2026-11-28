/** 管理端「客户端」页：设备在线状态、来源 IP 与设备封禁操作。 */
import {
  badge,
  emptyState,
  escapeAttr,
  escapeHtml,
  formatDateTime,
  formatNumber,
  icon,
  miniStats,
  pageHead,
  pagination,
  renderCsrfField,
  timeAgo,
} from "./admin-ui/components.mjs";
import { renderAdminLayout } from "./admin-layout.mjs";

const STATUS_LABELS = {
  active: "活跃",
  idle: "空闲",
  offline: "离线",
  blocked: "已禁用",
};

function layout(options, content) {
  return renderAdminLayout({ ...options, content });
}

function statusBadge(status) {
  if (status === "active") return badge("活跃", "success", true);
  if (status === "idle") return badge("空闲", "warning");
  if (status === "blocked") return badge("已禁用", "danger");
  return badge("离线", "outline");
}

function shortDeviceId(deviceId) {
  const text = String(deviceId ?? "");
  return text.length > 14 ? `${text.slice(0, 12)}…` : text;
}

const OS_FAMILY_LABELS = { darwin: "macOS", win32: "Windows", linux: "Linux" };

/** 内核/系统版本头是长文本：macOS 提取 Darwin 内核版本，Windows/Linux 截掉构建信息。 */
function extractOsVersion(family, osVersion) {
  const raw = typeof osVersion === "string" ? osVersion.trim() : "";
  if (!raw) return "";
  if (family === "darwin") {
    const match = raw.match(/Darwin Kernel Version\s+([\d.]+)/u);
    return match ? `(Darwin ${match[1]})` : "";
  }
  return raw.split(/[;:]/u)[0].trim();
}

/**
 * 把 `X-Platform` + `X-Os-Version` 归一成可读的系统标识。
 * 客户端已在上报请求头里携带这两项，这里只做展示格式化。
 */
export function formatClientOs(platform, osVersion) {
  const rawPlatform = typeof platform === "string" ? platform.trim() : "";
  const [family = "", arch = ""] = rawPlatform.split("-");
  const label = OS_FAMILY_LABELS[family] ?? "";
  const version = extractOsVersion(family, osVersion);
  return {
    label: [label, version].filter(Boolean).join(" ") || rawPlatform || "未知系统",
    arch,
  };
}

function renderDeviceRow(device, { csrfToken, canManage }) {
  const blocked = device.status === "blocked";
  const deviceParam = encodeURIComponent(device.deviceId);
  const actions = canManage
    ? `<div class="row-actions">
        ${
          blocked
            ? `<form class="inline-form" method="post" action="/admin/clients/${deviceParam}/unblock" data-confirm-title="解禁设备" data-confirm-description="${escapeAttr(`${device.displayName || device.username} 的该设备将恢复客户端请求。`)}" data-confirm-label="解禁" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<button class="btn sm" type="submit">解禁</button></form>`
            : `<form class="inline-form" method="post" action="/admin/clients/${deviceParam}/block" data-confirm-title="禁用设备" data-confirm-description="该设备的客户端 API 与网关键换将返回 403；已签发的 gateway token 也会被拒绝。" data-confirm-label="禁用设备" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<button class="btn danger sm" type="submit">禁用</button></form>`
        }
        <form class="inline-form" method="post" action="/admin/clients/${deviceParam}/remove" data-confirm-title="移除设备记录" data-confirm-description="仅删除在线记录；设备下次轮询会重新出现，不会解除禁用。" data-confirm-label="移除" data-confirm-tone="danger">${renderCsrfField(csrfToken)}<input type="hidden" name="account_id" value="${escapeAttr(device.accountId)}"><button class="btn sm" type="submit">移除</button></form>
      </div>`
    : "";
  const versionTitle = [device.appVersion, device.osVersion].filter(Boolean).join(" · ");
  const os = formatClientOs(device.platform, device.osVersion);
  const osTitle = [device.platform, device.osVersion].filter(Boolean).join(" · ");
  return `<tr>
    <td>${statusBadge(device.status)}</td>
    <td><div class="cell-main"><span class="mono device-id" title="${escapeAttr(device.deviceId)}">${escapeHtml(shortDeviceId(device.deviceId))}</span></div><span class="cell-muted nowrap" title="${escapeAttr(osTitle)}">${escapeHtml(os.label)}</span></td>
    <td><div class="cell-main">${escapeHtml(device.displayName || device.username)}</div><div class="cell-muted mono">${escapeHtml(device.username)}</div></td>
    <td class="mono nowrap">${escapeHtml(device.ip || "-")}</td>
    <td class="cell-muted hide-sm nowrap" title="${escapeAttr(versionTitle)}">${escapeHtml(device.appVersion || "-")}</td>
    <td class="nowrap" title="${escapeAttr(formatDateTime(device.lastSeenAt))}">${escapeHtml(timeAgo(device.lastSeenAt))}</td>
    <td class="cell-muted hide-md nowrap" title="${escapeAttr(formatDateTime(device.firstSeenAt))}">${escapeHtml(formatDateTime(device.firstSeenAt).slice(0, 16))}</td>
    <td class="cell-muted hide-md nowrap">${device.lastUsageReportedAt ? escapeHtml(timeAgo(device.lastUsageReportedAt)) : "-"}</td>
    <td>${actions}</td>
  </tr>`;
}

export function renderClientsPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  clients,
  accounts,
  filters,
  canManage,
}) {
  const { devices, total, page, pageSize, summary } = clients;
  const activeMinutes = Number(clients.activeMinutes ?? 5);
  const idleMinutes = Number(clients.idleMinutes ?? 30);
  // 在线/空闲/离线按设置中的 presence 窗口从 summary 计算；
  // 「关联用户数」没有按页去重查询，这里用已禁用台数替代（见设计文档 7.10）。
  const stats = miniStats([
    { iconName: "server", value: formatNumber(summary.total ?? total), label: "客户端数" },
    { iconName: "activity", tone: "ok", value: formatNumber(summary.active), label: "在线" },
    { iconName: "clock", value: formatNumber(summary.idle), label: "空闲" },
    { iconName: "eyeOff", tone: "bad", value: formatNumber(summary.offline), label: "离线" },
    { iconName: "lock", value: formatNumber(summary.blocked), label: "已禁用" },
  ]);
  const accountOptions = accounts
    .map(
      (account) =>
        `<option value="${escapeAttr(account.id)}"${filters.accountId === account.id ? " selected" : ""}>${escapeHtml(account.displayName || account.username)}</option>`,
    )
    .join("");
  const statusOptions = Object.entries(STATUS_LABELS)
    .map(
      ([value, label]) =>
        `<option value="${value}"${filters.status === value ? " selected" : ""}>${label}</option>`,
    )
    .join("");
  const rows = devices.map((device) => renderDeviceRow(device, { csrfToken, canManage })).join("");
  const pageOffset = (page - 1) * pageSize;
  const pageFooter =
    pagination({
      total,
      limit: pageSize,
      offset: pageOffset,
      basePath: "/admin/clients",
      search: filters.search,
      extraParams: { status: filters.status, account_id: filters.accountId },
    }) ||
    `<div class="table-footer"><span class="total">共 ${formatNumber(total)} 台 · 第 1 / 1 页</span></div>`;
  return layout(
    { title: "客户端", active: "clients", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "访问控制 / 客户端",
      title: "客户端",
      description: `按请求自动记录设备在线状态：${activeMinutes} 分钟内为活跃，${idleMinutes} 分钟内为空闲；设备身份来自客户端自报的 X-Device-Mid。`,
    })}
    ${stats}
    <div class="card filter-card"><form method="get" action="/admin/clients" class="toolbar" style="flex:1">
      <div class="select-wrap"><select class="select" name="status" aria-label="状态" style="width:120px"><option value="">全部状态</option>${statusOptions}</select>${icon("chevronDown", 13)}</div>
      <div class="select-wrap"><select class="select" name="account_id" aria-label="账号" style="width:150px"><option value="">全部账号</option>${accountOptions}</select>${icon("chevronDown", 13)}</div>
      <input class="input" name="search" type="search" aria-label="搜索设备、IP 或账号" placeholder="设备 ID / IP / 账号" value="${escapeAttr(filters.search)}" style="width:220px">
      <button class="btn primary" type="submit">筛选</button>
      <a class="btn" href="/admin/clients">重置</a>
      <span class="spacer"></span><span class="muted" style="font-size:11.5px">状态按最近一次认证请求计算</span>
    </form></div>
    <section class="card"><div class="card-head"><div><h2 class="card-title">设备列表</h2><p class="card-desc">一行对应「设备 + 账号」；同机切换账号会分别展示。</p></div>${badge("UTC")}</div><div class="table-wrap"><table class="lt-table"><thead><tr><th>状态</th><th>设备</th><th>账号</th><th>IP</th><th class="hide-sm">版本</th><th>最近活跃</th><th class="hide-md">首次出现</th><th class="hide-md">用量上报</th><th>操作</th></tr></thead><tbody>${rows || `<tr><td colspan="9">${emptyState("暂无客户端", "客户端登录并轮询配置后会出现在这里。")}</td></tr>`}</tbody></table></div>${pageFooter}</section>`,
  );
}
