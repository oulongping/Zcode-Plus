/** 管理端共享 UI 组件与 HTML 工具函数。 */

export function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character],
  );
}

export function escapeAttr(value) {
  return escapeHtml(value).replaceAll("\n", "&#10;");
}

export function formatDateTime(value) {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function formatNumber(value) {
  return Number(value ?? 0).toLocaleString("zh-CN");
}

export function formatCompact(value) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) {
    return "0";
  }
  if (number >= 1e9) return `${(number / 1e9).toFixed(1).replace(/\.0$/u, "")}B`;
  if (number >= 1e6) return `${(number / 1e6).toFixed(1).replace(/\.0$/u, "")}M`;
  if (number >= 1e3) return `${(number / 1e3).toFixed(1).replace(/\.0$/u, "")}K`;
  return String(number);
}

const ICONS = {
  dashboard:
    '<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>',
  users:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  building:
    '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01M16 6h.01M12 6h.01M8 10h.01M16 10h.01M12 10h.01M8 14h.01M16 14h.01M12 14h.01"/>',
  sliders:
    '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M2 14h4M10 8h4M18 16h4"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 16v-5M12 16V8M17 16v-3"/>',
  audit:
    '<path d="M8 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M9 7h6M9 11h6M9 15h4"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.35.38.64.68.86.3.22.66.34 1.03.34H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  apple:
    '<path fill="currentColor" stroke="none" d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"/>',
  windows:
    '<path fill="currentColor" stroke="none" d="M3 5.55 10.4 4.5v7H3v-5.95zm8.6-1.22L21 3v8.5h-9.4V4.33zM3 12.7h7.4v7L3 18.65V12.7zm8.6 0H21V21l-9.4-1.32V12.7z"/>',
  linux:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3"/><path d="M13 15h4"/>',
  alert:
    '<path d="M12 9v4M12 17h.01"/><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>',
  trash:
    '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  external:
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14 21 3"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/>',
  filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z"/>',
  filterX: '<path d="M13.013 3H2l8 9.46V19l4 2v-8.54l.9-1.055"/><path d="m22 3-5 5M17 3l5 5"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  server:
    '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01M6 18h.01"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  globe:
    '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 0 20 15.3 15.3 0 0 1 0-20z"/>',
  layers: '<path d="m12 2 9 5-9 5-9-5 9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  package:
    '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  upload:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
  terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  logout:
    '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff:
    '<path d="m2 2 20 20"/><path d="M6.71 6.71C4.27 8.39 2 12 2 12s3.5 7 10 7c2.1 0 3.93-.76 5.4-1.81"/><path d="M21.9 12.6C21.1 10.9 18.4 5 12 5c-.7 0-1.36.08-1.98.23"/>',
  arrowUpRight: '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
  play: '<path d="m6 3 14 9-14 9V3z"/>',
};

export function icon(name, size = 16, className = "") {
  return `<svg${className ? ` class="${className}"` : ""} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;
}

const AVATAR_TONES = [
  ["#dbeafe", "#1d4ed8"],
  ["#dcfce7", "#15803d"],
  ["#fef3c7", "#a16207"],
  ["#fce7f3", "#be185d"],
  ["#e0e7ff", "#4338ca"],
  ["#ccfbf1", "#0f766e"],
  ["#fee2e2", "#b91c1c"],
  ["#ede9fe", "#6d28d9"],
];

export function avatar(name, size = 28) {
  const text = String(name ?? "").trim() || "?";
  const initials = /[\u4e00-\u9fa5]/u.test(text) ? text.slice(-2) : text.slice(0, 2).toUpperCase();
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  const [background, color] = AVATAR_TONES[hash % AVATAR_TONES.length];
  const fontSize = Math.max(9, Math.round(size * 0.38));
  return `<span class="avatar" style="width:${size}px;height:${size}px;background:${background};color:${color};font-size:${fontSize}px">${escapeHtml(initials)}</span>`;
}

export function badge(text, tone = "", dot = false) {
  return `<span class="badge ${tone}">${dot ? '<span class="dot"></span>' : ""}${escapeHtml(text)}</span>`;
}

export function monoBadge(text) {
  return `<span class="badge mono">${escapeHtml(text)}</span>`;
}

export function statusBadge(status) {
  if (status === "published") return badge("已发布", "success", true);
  if (status === "draft") return badge("草稿", "warning", true);
  if (status === "archived") return badge("已归档", "", true);
  return badge(String(status ?? "-"));
}

export function renderCsrfField(csrfToken) {
  return `<input type="hidden" name="_csrf" value="${escapeAttr(csrfToken)}">`;
}

export function emptyState(title, description, action = "") {
  return `<div class="empty"><div class="empty-icon">${icon("layers", 16)}</div><div class="empty-title">${escapeHtml(title)}</div><div class="empty-desc">${escapeHtml(description)}</div>${action}</div>`;
}

export function pageHead({ eyebrow, title, description, actions = "" }) {
  return `<div class="page-head"><div>${eyebrow ? `<div class="eyebrow">${escapeHtml(eyebrow)}</div>` : ""}<h1 class="page-title">${escapeHtml(title)}</h1>${description ? `<p class="page-desc">${escapeHtml(description)}</p>` : ""}</div>${actions ? `<div class="page-actions">${actions}</div>` : ""}</div>`;
}

export function inputField({
  label,
  name,
  value = "",
  type = "text",
  placeholder = "",
  hint = "",
  required = false,
  minLength,
  maxLength,
  disabled = false,
  className = "",
  attributes = "",
}) {
  return `<div class="field ${className}"><label for="field-${escapeAttr(name)}">${escapeHtml(label)}</label><input class="input" id="field-${escapeAttr(name)}" name="${escapeAttr(name)}" type="${escapeAttr(type)}" value="${escapeAttr(value)}" placeholder="${escapeAttr(placeholder)}"${required ? " required" : ""}${minLength ? ` minlength="${minLength}"` : ""}${maxLength ? ` maxlength="${maxLength}"` : ""}${disabled ? " disabled" : ""} ${attributes}>${hint ? `<span class="hint">${escapeHtml(hint)}</span>` : ""}</div>`;
}

export function selectField({
  label,
  name,
  options,
  value = "",
  hint = "",
  className = "",
  attributes = "",
}) {
  return `<div class="field ${className}"><label for="field-${escapeAttr(name)}">${escapeHtml(label)}</label><div class="select-wrap"><select class="select" id="field-${escapeAttr(name)}" name="${escapeAttr(name)}" ${attributes}>${options.map((option) => `<option value="${escapeAttr(option.value)}"${String(option.value) === String(value) ? " selected" : ""}>${escapeHtml(option.label)}</option>`).join("")}</select>${icon("chevronDown", 13)}</div>${hint ? `<span class="hint">${escapeHtml(hint)}</span>` : ""}</div>`;
}

export function textareaField({
  label,
  name,
  value = "",
  hint = "",
  required = false,
  rows = 10,
  className = "",
}) {
  return `<div class="field ${className}"><label for="field-${escapeAttr(name)}">${escapeHtml(label)}</label><textarea class="textarea" id="field-${escapeAttr(name)}" name="${escapeAttr(name)}" rows="${rows}"${required ? " required" : ""}>${escapeHtml(value)}</textarea>${hint ? `<span class="hint">${escapeHtml(hint)}</span>` : ""}</div>`;
}

export function card({
  title,
  description,
  actions = "",
  body = "",
  footer = "",
  className = "",
  flush = false,
}) {
  return `<section class="card ${className}">${title || description || actions ? `<div class="card-head"><div>${title ? `<h2 class="card-title">${escapeHtml(title)}</h2>` : ""}${description ? `<p class="card-desc">${escapeHtml(description)}</p>` : ""}</div>${actions}</div>` : ""}<div class="card-body ${flush ? "flush" : ""}">${body}</div>${footer ? `<div class="card-foot">${footer}</div>` : ""}</section>`;
}

export function pagination({ total, limit, offset, basePath, search = "", extraParams = {} }) {
  if (total <= limit) {
    return "";
  }
  const pages = Math.max(1, Math.ceil(total / limit));
  const current = Math.floor(offset / limit) + 1;
  const buildHref = (nextOffset) => {
    const params = new URLSearchParams();
    if (search) {
      params.set("search", search);
    }
    for (const [key, value] of Object.entries(extraParams)) {
      if (value !== undefined && value !== null && String(value).trim()) {
        params.set(key, String(value));
      }
    }
    params.set("offset", String(Math.max(nextOffset, 0)));
    return `${basePath}?${params.toString()}`;
  };
  const pageButtons = [];
  const start = Math.max(1, current - 2);
  const end = Math.min(pages, start + 4);
  for (let page = start; page <= end; page += 1) {
    pageButtons.push(
      `<a class="page-btn${page === current ? " active" : ""}" href="${escapeAttr(buildHref((page - 1) * limit))}" aria-current="${page === current ? "page" : "false"}">${page}</a>`,
    );
  }
  return `<div class="table-footer"><span class="total">共 ${formatNumber(total)} 条 · 第 ${current} / ${pages} 页</span><span class="spacer"></span><div class="pages">${offset > 0 ? `<a class="page-btn" href="${escapeAttr(buildHref(offset - limit))}">上一页</a>` : ""}${pageButtons.join("")}${offset + limit < total ? `<a class="page-btn" href="${escapeAttr(buildHref(offset + limit))}">下一页</a>` : ""}</div></div>`;
}

export function renderFlash(query) {
  const ok = query?.get?.("ok");
  const error = query?.get?.("error");
  if (!ok && !error) {
    return "";
  }
  if (error) {
    return `<div class="flash error" role="alert" data-flash="error"><span class="flash-icon">${icon("alert", 14)}</span><span>${escapeHtml(error)}</span></div>`;
  }
  return `<div class="flash success" role="status" data-flash="success"><span class="flash-icon">${icon("check", 14)}</span><span>${escapeHtml(ok)}</span></div>`;
}

export function toneForAction(action) {
  if (/delete|revoke|disable|archive|failed|denied/iu.test(action)) return "danger";
  if (/create|publish/iu.test(action)) return "success";
  if (/update|assign|grant/iu.test(action)) return "info";
  return "";
}

export function timeAgo(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return formatDateTime(value);
}

/** 补齐 from..to 的连续 UTC 日期序列，缺失日期按 0 处理。 */
export function buildDailyUsageSeries(daily, from, to) {
  const start = parseUtcDateOnly(from);
  const end = parseUtcDateOnly(to);
  if (start == null || end == null || end < start) {
    return [...daily];
  }
  const rowsByDate = new Map(daily.map((row) => [String(row.date ?? ""), row]));
  const series = [];
  for (let cursor = start; cursor <= end; cursor += 86_400_000) {
    const date = new Date(cursor).toISOString().slice(0, 10);
    series.push(
      rowsByDate.get(date) ?? {
        date,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        requests: 0,
        activeUsers: 0,
        estimatedTokens: 0,
      },
    );
  }
  return series;
}

function parseUtcDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return null;
  }
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) ? time : null;
}

export function sparkline(values, color = "var(--chart-1)", width = 92, height = 26) {
  const numbers = values.length ? values : [0, 0];
  const max = Math.max(...numbers);
  const min = Math.min(...numbers);
  const span = max - min || 1;
  const points = numbers.map((value, index) => {
    const x = (index / (numbers.length - 1 || 1)) * (width - 2) + 1;
    const y = height - 2 - ((value - min) / span) * (height - 5);
    return [x, y];
  });
  const line = points
    .map(
      (point, index) => `${index === 0 ? "M" : "L"}${point[0].toFixed(1)} ${point[1].toFixed(1)}`,
    )
    .join(" ");
  const area = `${line} L ${width - 1} ${height} L 1 ${height} Z`;
  const gradient = `spark-${Math.random().toString(36).slice(2, 8)}`;
  return `<svg class="stat-spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true"><defs><linearGradient id="${gradient}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity="0.22"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><path d="${area}" fill="url(#${gradient})"/><path d="${line}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/></svg>`;
}

export function statCard({
  label,
  value,
  iconName,
  hint = "",
  delta = "",
  breakdown = "",
  spark,
  sparkColor,
}) {
  return `<section class="card stat-card"><div class="stat-top"><span class="stat-label">${escapeHtml(label)}</span><span class="stat-icon">${icon(iconName, 14)}</span></div><div class="stat-value">${escapeHtml(value)}</div>${breakdown ? `<div class="stat-breakdown">${breakdown}</div>` : ""}<div class="stat-bottom">${delta || statDelta(hint)}${spark ? sparkline(spark, sparkColor) : ""}</div></section>`;
}

/** 统计卡片的变化值；direction 为 up/down 时展示箭头与涨跌色。 */
export function statDelta(text, direction = "") {
  const tone = direction === "up" || direction === "down" ? ` ${direction}` : "";
  const arrow =
    direction === "up"
      ? icon("arrowUpRight", 11)
      : direction === "down"
        ? icon("chevronDown", 11)
        : "";
  return `<span class="stat-delta${tone}">${arrow}${escapeHtml(text)}</span>`;
}

/**
 * 迷你统计条（列表页统一规范，见 local-account-admin-ui-design.md 7.10）。
 * items 为 { iconName, value, label, tone } 数组；tone 仅接受 ok/warn/bad，其余值忽略，
 * 数值与标签全部经过 escapeHtml，避免把查询结果直接拼进 HTML。
 */
export function miniStats(items) {
  const markup = items
    .map((item) => {
      const tone =
        item.tone === "ok" || item.tone === "warn" || item.tone === "bad" ? ` ${item.tone}` : "";
      return `<div class="ms${tone}"><span class="ms-ico">${icon(item.iconName, 15)}</span><div class="ms-main"><div class="ms-v">${escapeHtml(item.value)}</div><div class="ms-k">${escapeHtml(item.label)}</div></div></div>`;
    })
    .join("");
  return `<div class="mini-stats">${markup}</div>`;
}

/** 与上一个周期比较的相对变化；两期都为 0 时返回 null。 */
export function formatChange(current, previous) {
  const now = Number(current ?? 0);
  const before = Number(previous ?? 0);
  if (!Number.isFinite(now) || !Number.isFinite(before)) {
    return null;
  }
  if (before === 0) {
    return now > 0 ? { text: "新增", direction: "up" } : null;
  }
  const percent = ((now - before) / before) * 100;
  const rounded = Math.abs(percent) >= 100 ? Math.round(percent) : Math.round(percent * 10) / 10;
  return { text: `${rounded > 0 ? "+" : ""}${rounded}%`, direction: percent >= 0 ? "up" : "down" };
}
