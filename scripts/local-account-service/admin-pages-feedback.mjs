/** 管理端反馈列表与详情页。 */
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
} from "./admin-ui/components.mjs";
import { renderAdminLayout } from "./admin-layout.mjs";

const STATUS_LABELS = {
  open: "待处理",
  in_progress: "处理中",
  closed: "已关闭",
};

const KIND_LABELS = {
  bug: "问题反馈",
  feature: "产品建议",
  other: "其他",
};

function layout(options, content) {
  return renderAdminLayout({ ...options, content });
}

function feedbackStatusBadge(status) {
  if (status === "open") return badge("待处理", "warning", true);
  if (status === "in_progress") return badge("处理中", "info", true);
  if (status === "closed") return badge("已关闭", "success", true);
  return badge(String(status ?? "-"));
}

function kindBadge(kind) {
  if (kind === "bug") return badge("问题反馈", "danger");
  if (kind === "feature") return badge("产品建议", "info");
  return badge("其他");
}

export function renderFeedbackPage({ csrfToken, adminName, query, navCounts, data }) {
  const { items, total, page, pageSize, counts, filters } = data;
  const statusOptions = Object.entries(STATUS_LABELS)
    .map(
      ([value, label]) =>
        `<option value="${value}"${filters.status === value ? " selected" : ""}>${label}</option>`,
    )
    .join("");
  const kindOptions = Object.entries(KIND_LABELS)
    .map(
      ([value, label]) =>
        `<option value="${value}"${filters.kind === value ? " selected" : ""}>${label}</option>`,
    )
    .join("");
  const rows = items
    .map((item) => {
      const title = item.title || `${KIND_LABELS[item.kind] ?? "反馈"} #${item.id}`;
      return `<tr>
        <td class="cell-muted nowrap">${escapeHtml(formatDateTime(item.createdAt))}</td>
        <td>${kindBadge(item.kind)}</td>
        <td><a class="table-link" href="/admin/feedback/${escapeAttr(item.id)}">${escapeHtml(title)}</a><div class="cell-muted">${escapeHtml(item.content.slice(0, 80))}${item.content.length > 80 ? "…" : ""}</div></td>
        <td>${feedbackStatusBadge(item.status)}</td>
        <td class="cell-muted hide-sm">${escapeHtml(item.contact || "-")}</td>
        <td class="cell-muted hide-md mono">${escapeHtml(item.ip || "-")}</td>
        <td class="table-actions"><a class="btn ghost sm" href="/admin/feedback/${escapeAttr(item.id)}">查看</a></td>
      </tr>`;
    })
    .join("");
  const pageFooter =
    pagination({
      total,
      limit: pageSize,
      offset: (page - 1) * pageSize,
      basePath: "/admin/feedback",
      search: filters.search,
      extraParams: { status: filters.status, kind: filters.kind },
    }) ||
    `<div class="table-footer"><span class="total">共 ${formatNumber(total)} 条 · 第 1 / 1 页</span></div>`;
  return layout(
    { title: "反馈", active: "feedback", adminName, csrfToken, query, navCounts },
    `${pageHead({
      eyebrow: "运营 / 反馈",
      title: "反馈",
      description: "查看客户端提交的问题与建议，并更新处理状态。",
      actions: `<a class="btn" href="/admin/feedback">${icon("refresh", 14)}刷新</a>`,
    })}
    ${miniStats([
      { iconName: "message", tone: "warn", value: formatNumber(counts.open), label: "待处理" },
      { iconName: "activity", value: formatNumber(counts.inProgress), label: "处理中" },
      { iconName: "check", tone: "ok", value: formatNumber(counts.closed), label: "已关闭" },
      { iconName: "layers", value: formatNumber(counts.total), label: "总数" },
    ])}
    <div class="card filter-card"><form method="get" action="/admin/feedback" class="toolbar" style="flex:1">
      <div class="select-wrap"><select class="select" name="status" aria-label="状态" style="width:120px"><option value="">全部状态</option>${statusOptions}</select>${icon("chevronDown", 13)}</div>
      <div class="select-wrap"><select class="select" name="kind" aria-label="类型" style="width:120px"><option value="">全部类型</option>${kindOptions}</select>${icon("chevronDown", 13)}</div>
      <input class="input" name="search" type="search" aria-label="搜索反馈" placeholder="标题 / 内容 / 联系方式" value="${escapeAttr(filters.search)}" style="width:240px">
      <button class="btn primary" type="submit">筛选</button>
      <a class="btn" href="/admin/feedback">重置</a>
    </form></div>
    <section class="card"><div class="card-head"><div><h2 class="card-title">反馈列表</h2><p class="card-desc">共 ${formatNumber(total)} 条</p></div>${badge("按提交时间倒序")}</div><div class="table-wrap"><table><thead><tr><th>时间</th><th>类型</th><th>标题 / 内容</th><th>状态</th><th class="hide-sm">联系方式</th><th class="hide-md">来源 IP</th><th>操作</th></tr></thead><tbody>${rows || `<tr><td colspan="7">${emptyState("暂无反馈", "客户端提交反馈后会出现在这里。")}</td></tr>`}</tbody></table></div>${pageFooter}</section>`,
  );
}

export function renderFeedbackDetailPage({
  csrfToken,
  adminName,
  query,
  navCounts,
  item,
  canManage,
}) {
  const title = item.title || `${KIND_LABELS[item.kind] ?? "反馈"} #${item.id}`;
  const statusOptions = Object.entries(STATUS_LABELS)
    .map(
      ([value, label]) =>
        `<option value="${value}"${item.status === value ? " selected" : ""}>${label}</option>`,
    )
    .join("");
  return layout(
    { title: "反馈详情", active: "feedback", adminName, csrfToken, query, navCounts },
    `<div class="page-head"><div><div class="eyebrow"><a class="table-link" href="/admin/feedback">反馈</a> / 详情</div><h1 class="page-title">${escapeHtml(title)}</h1><p class="page-desc">#${escapeHtml(item.id)} · ${escapeHtml(formatDateTime(item.createdAt))}</p></div><div class="page-actions"><a class="btn" href="/admin/feedback">${icon("arrowLeft", 14)}返回列表</a></div></div>
    <div class="settings-grid">
      <section class="card"><div class="card-head"><div><h2 class="card-title">处理状态</h2><p class="card-desc">更新后立即生效，并写入审计日志。</p></div>${feedbackStatusBadge(item.status)}</div><div class="card-body">${
        canManage
          ? `<form method="post" action="/admin/feedback/${escapeAttr(item.id)}/status"><div class="field"><label for="feedback-status">状态</label><div class="select-wrap"><select class="select" id="feedback-status" name="status">${statusOptions}</select>${icon("chevronDown", 13)}</div></div><div class="form-actions"><span class="spacer"></span><button class="btn primary sm" type="submit">保存状态</button></div>${renderCsrfField(csrfToken)}</form>`
          : `<p class="muted">当前账号没有处理反馈的权限。</p>`
      }</div></section>
      <section class="card"><div class="card-head"><div><h2 class="card-title">提交信息</h2><p class="card-desc">客户端上报的上下文。</p></div></div><div class="card-body"><div class="kv-grid">
        <div class="kv"><div class="k">类型</div><div class="v">${kindBadge(item.kind)}</div></div>
        <div class="kv"><div class="k">语言</div><div class="v mono">${escapeHtml(item.locale || "-")}</div></div>
        <div class="kv"><div class="k">联系方式</div><div class="v">${escapeHtml(item.contact || "-")}</div></div>
        <div class="kv"><div class="k">来源 IP</div><div class="v mono">${escapeHtml(item.ip || "-")}</div></div>
        <div class="kv"><div class="k">页面</div><div class="v">${escapeHtml(item.pageUrl || "-")}</div></div>
        <div class="kv"><div class="k">客户端版本</div><div class="v mono">${escapeHtml(item.appVersion || "-")}</div></div>
        <div class="kv"><div class="k">平台</div><div class="v mono">${escapeHtml(item.platform || "-")}</div></div>
        <div class="kv"><div class="k">更新时间</div><div class="v">${escapeHtml(formatDateTime(item.updatedAt))}</div></div>
      </div></div></section>
    </div>
    <section class="card" style="margin-top:14px"><div class="card-head"><div><h2 class="card-title">反馈内容</h2><p class="card-desc">按原文本展示，不渲染 HTML。</p></div></div><div class="card-body"><div style="white-space:pre-wrap;line-height:1.75">${escapeHtml(item.content)}</div></div></section>
    <section class="card" style="margin-top:14px"><div class="card-head"><div><h2 class="card-title">附件</h2><p class="card-desc">截图、日志或 zip，文件保存在对象存储。</p></div>${badge(`${item.attachments?.length ?? 0} 个`)}</div><div class="table-wrap"><table><thead><tr><th>文件名</th><th>类型</th><th>大小</th><th>上传时间</th><th>操作</th></tr></thead><tbody>${
      item.attachments?.length
        ? item.attachments
            .map(
              (attachment) =>
                `<tr><td class="mono">${escapeHtml(attachment.fileName)}</td><td class="cell-muted">${escapeHtml(attachment.contentType || "-")}</td><td class="nowrap">${escapeHtml(formatBytes(attachment.size))}</td><td class="cell-muted nowrap">${escapeHtml(formatDateTime(attachment.createdAt))}</td><td class="table-actions"><a class="btn ghost sm" href="/admin/feedback/attachments/${escapeAttr(attachment.id)}/download">下载</a></td></tr>`,
            )
            .join("")
        : `<tr><td colspan="5">${emptyState("无附件", "提交反馈时没有上传截图或日志。")}</td></tr>`
    }</tbody></table></div></section>`,
  );
}

function formatBytes(value) {
  const size = Number(value ?? 0);
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${size} B`;
}
