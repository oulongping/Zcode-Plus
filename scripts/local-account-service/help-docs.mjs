/**
 * 官方文档快照的渲染与静态媒体路由。
 * 快照由 scripts/sync-official-help-docs.mjs 生成，运行时不访问官方站点。
 */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { sendJson } from "./http-utils.mjs";
import { escapeHtml } from "./pages.mjs";

const DOCS_ROOT = fileURLToPath(new URL("./help-docs/", import.meta.url));
const PAGES_DIR = join(DOCS_ROOT, "pages");
const ASSETS_DIR = join(DOCS_ROOT, "assets");
const INDEX_FILE = join(DOCS_ROOT, "index.json");
const DOCS_PATH = "/help/docs";
const DOCS_PAGE_PREFIX = `${DOCS_PATH}/`;
const DOCS_ASSET_PREFIX = `${DOCS_PATH}/assets/`;

const MIME_TYPES = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webm": "video/webm",
  ".webp": "image/webp",
};

function readIndex() {
  try {
    const parsed = JSON.parse(readFileSync(INDEX_FILE, "utf8"));
    if (!parsed || !Array.isArray(parsed.groups)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function flattenPages(index) {
  const pages = [];
  for (const group of index.groups) {
    if (!group || !Array.isArray(group.pages)) continue;
    for (const page of group.pages) {
      if (!page || typeof page.slug !== "string" || typeof page.title !== "string") continue;
      pages.push({ slug: page.slug, title: page.title, group: group.title ?? "" });
    }
  }
  return pages;
}

function readPageHtml(slug) {
  try {
    return readFileSync(join(PAGES_DIR, `${slug}.html`), "utf8");
  } catch {
    return null;
  }
}

function renderSidebar(index, activeSlug) {
  return index.groups
    .map((group) => {
      const items = (group.pages ?? [])
        .map((page) => {
          const active = page.slug === activeSlug;
          return `<li><a href="${DOCS_PATH}/${encodeURIComponent(page.slug)}"${
            active ? ' class="active" aria-current="page"' : ""
          }>${escapeHtml(page.title)}</a></li>`;
        })
        .join("");
      return `<section><h2>${escapeHtml(group.title ?? "")}</h2><ul>${items}</ul></section>`;
    })
    .join("");
}

function renderPager(previous, next) {
  if (!previous && !next) return "";
  const left = previous
    ? `<a class="pager-link" href="${DOCS_PATH}/${encodeURIComponent(previous.slug)}"><span>上一篇</span><strong>${escapeHtml(previous.title)}</strong></a>`
    : "<span></span>";
  const right = next
    ? `<a class="pager-link next" href="${DOCS_PATH}/${encodeURIComponent(next.slug)}"><span>下一篇</span><strong>${escapeHtml(next.title)}</strong></a>`
    : "<span></span>";
  return `<nav class="docs-pager" aria-label="文档翻页">${left}${right}</nav>`;
}

function formatSyncedAt(value) {
  if (typeof value !== "string") return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function renderDocsShell({ page, index, article, previous, next }) {
  const syncedAt = formatSyncedAt(index.syncedAt);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)} · ZCode 文档</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --fg: #1f2328;
    --muted: #59636e;
    --border: #d8dee4;
    --accent: #1f6feb;
    --code-bg: #f6f8fa;
    --sidebar-bg: #f6f8fa;
    --mark-bg: #fff8c5;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0d1117;
      --fg: #e6edf3;
      --muted: #8b949e;
      --border: #30363d;
      --accent: #58a6ff;
      --code-bg: #161b22;
      --sidebar-bg: #0f141b;
      --mark-bg: #3b2300;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  .docs-shell { display: grid; grid-template-columns: 270px minmax(0, 1fr); max-width: 1240px; margin: 0 auto; }
  .docs-sidebar { position: sticky; top: 0; align-self: start; height: 100dvh; overflow: auto; padding: 24px 18px 32px; border-right: 1px solid var(--border); background: var(--sidebar-bg); }
  .docs-brand { display: block; margin-bottom: 18px; color: var(--fg); font-size: 16px; font-weight: 700; }
  .docs-sidebar h2 { margin: 18px 0 6px; color: var(--muted); font-size: 12px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; }
  .docs-sidebar ul { margin: 0; padding: 0; list-style: none; }
  .docs-sidebar li a { display: block; padding: 4px 8px; border-radius: 6px; color: var(--fg); font-size: 14px; }
  .docs-sidebar li a:hover { background: rgba(31, 111, 235, .1); text-decoration: none; }
  .docs-sidebar li a.active { background: rgba(31, 111, 235, .14); color: var(--accent); font-weight: 600; }
  .docs-meta { margin-top: 24px; color: var(--muted); font-size: 12px; }
  .docs-nav-toggle { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
  .docs-nav-button { display: none; }
  .docs-main { min-width: 0; padding: 40px 40px 80px; }
  .docs-article { max-width: 860px; margin: 0 auto; overflow-wrap: break-word; }
  .docs-article h1 { margin: 0 0 24px; font-size: 32px; line-height: 1.25; }
  .docs-article h2 { margin: 36px 0 14px; padding-bottom: 6px; border-bottom: 1px solid var(--border); font-size: 23px; }
  .docs-article h3 { margin: 28px 0 10px; font-size: 18px; }
  .docs-article h4 { margin: 22px 0 8px; font-size: 16px; }
  .docs-article h5, .docs-article h6 { margin: 18px 0 8px; font-size: 14px; }
  .docs-article p, .docs-article ul, .docs-article ol { margin: 12px 0; }
  .docs-article ul, .docs-article ol { padding-left: 24px; }
  .docs-article li { margin: 4px 0; }
  .docs-article hr { margin: 28px 0; border: 0; border-top: 1px solid var(--border); }
  .docs-article blockquote { margin: 16px 0; padding: 8px 16px; border-left: 3px solid var(--accent); background: var(--code-bg); color: var(--muted); }
  .docs-article code { padding: 1px 5px; border: 1px solid var(--border); border-radius: 4px; background: var(--code-bg); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .9em; }
  .docs-article pre { margin: 16px 0; padding: 14px 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--code-bg); overflow: auto; }
  .docs-article pre code { padding: 0; border: 0; background: none; font-size: 13px; line-height: 1.55; }
  .docs-article img, .docs-article video { max-width: 100%; height: auto; border-radius: 8px; }
  .docs-article table { display: block; width: 100%; margin: 16px 0; border-collapse: collapse; overflow-x: auto; }
  .docs-article th, .docs-article td { padding: 8px 10px; border: 1px solid var(--border); text-align: left; vertical-align: top; }
  .docs-article th { background: var(--code-bg); font-weight: 600; }
  .docs-article details { margin: 16px 0; padding: 10px 14px; border: 1px solid var(--border); border-radius: 8px; }
  .docs-article summary { cursor: pointer; font-weight: 600; }
  .docs-article mark { background: var(--mark-bg); color: inherit; }
  .docs-pager { display: flex; justify-content: space-between; gap: 16px; max-width: 860px; margin: 48px auto 0; padding-top: 20px; border-top: 1px solid var(--border); }
  .pager-link { display: flex; flex-direction: column; gap: 2px; max-width: 48%; }
  .pager-link span { color: var(--muted); font-size: 12px; }
  .pager-link strong { font-size: 14px; }
  .pager-link.next { margin-left: auto; text-align: right; }
  @media (max-width: 900px) {
    .docs-shell { display: block; }
    .docs-nav-button { display: block; margin: 16px 18px 0; padding: 9px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--sidebar-bg); font-size: 14px; cursor: pointer; }
    .docs-sidebar { display: none; position: static; height: auto; padding: 16px 18px 24px; border-right: 0; border-bottom: 1px solid var(--border); }
    .docs-nav-toggle:checked ~ .docs-sidebar { display: block; }
    .docs-main { padding: 28px 18px 60px; }
    .docs-article h1 { font-size: 27px; }
    .docs-article h2 { font-size: 21px; }
  }
</style>
</head>
<body>
<div class="docs-shell">
  <label class="docs-nav-button" for="docs-nav-toggle">文档目录</label>
  <input class="docs-nav-toggle" id="docs-nav-toggle" type="checkbox">
  <aside class="docs-sidebar" aria-label="文档目录">
    <a class="docs-brand" href="${DOCS_PATH}">ZCode 文档</a>
    ${renderSidebar(index, page.slug)}
    <p class="docs-meta">内容同步自 ZCode 官方文档${syncedAt ? ` · ${escapeHtml(syncedAt)}` : ""}</p>
  </aside>
  <main class="docs-main">
    <article class="docs-article">${article}</article>
    ${renderPager(previous, next)}
  </main>
</div>
</body>
</html>`;
}

export function isHelpDocsPath(pathname) {
  return pathname === DOCS_PATH || pathname.startsWith(DOCS_PAGE_PREFIX);
}

export function isHelpDocsAssetPath(pathname) {
  return pathname.startsWith(DOCS_ASSET_PREFIX);
}

/** 渲染单篇文档；快照缺失或未知 slug 返回 null，由调用方决定回退或 404。 */
export function renderHelpDocsPage(pathname) {
  const index = readIndex();
  if (!index) return null;
  const pages = flattenPages(index);
  if (pages.length === 0) return null;

  let slug = "welcome";
  const isDocsRoot = pathname === DOCS_PATH || pathname === `${DOCS_PATH}/`;
  if (!isDocsRoot) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname.slice(DOCS_PAGE_PREFIX.length));
    } catch {
      return null;
    }
    if (!decoded || decoded.includes("/") || decoded.includes("\\") || decoded.includes("\0")) {
      return null;
    }
    slug = decoded;
  }
  const pageIndex = pages.findIndex((page) => page.slug === slug);
  const page = pageIndex >= 0 ? pages[pageIndex] : pages.find((item) => item.slug === "welcome");
  if (!page) return null;
  if (pathname !== DOCS_PATH && page.slug !== slug) return null;
  const article = readPageHtml(page.slug);
  if (!article) return null;
  return renderDocsShell({
    page,
    index,
    article,
    previous: pageIndex > 0 ? pages[pageIndex - 1] : undefined,
    next: pageIndex >= 0 && pageIndex < pages.length - 1 ? pages[pageIndex + 1] : undefined,
  });
}

/** 文档媒体只允许读 assets 下真实文件；返回文件路径、大小与 MIME。 */
export async function resolveHelpDocsAsset(relativePath) {
  if (!relativePath || relativePath.includes("\0") || relativePath.includes("\\")) return null;
  const segments = relativePath.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return null;
  const candidate = resolve(ASSETS_DIR, relativePath);
  if (candidate !== ASSETS_DIR && !candidate.startsWith(`${ASSETS_DIR}${sep}`)) return null;
  try {
    const [realRoot, realCandidate] = await Promise.all([
      realpath(ASSETS_DIR),
      realpath(candidate),
    ]);
    if (realCandidate !== realRoot && !realCandidate.startsWith(`${realRoot}${sep}`)) return null;
    const info = await stat(realCandidate);
    if (!info.isFile()) return null;
    return {
      path: realCandidate,
      size: info.size,
      contentType: MIME_TYPES[extname(realCandidate).toLowerCase()] ?? "application/octet-stream",
    };
  } catch {
    return null;
  }
}

/** 返回 true 表示已处理；非 /help/docs/assets/* 路径返回 false。 */
export async function handleHelpDocsAssetRequest({ response, url, method }) {
  if (!isHelpDocsAssetPath(url.pathname)) return false;
  if (method !== "GET" && method !== "HEAD") {
    sendJson(response, 405, { code: 405, msg: "method not allowed" });
    return true;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(url.pathname.slice(DOCS_ASSET_PREFIX.length));
  } catch {
    sendJson(response, 404, { code: 404, msg: "not found" });
    return true;
  }
  const file = await resolveHelpDocsAsset(decoded);
  if (!file) {
    sendJson(response, 404, { code: 404, msg: "not found" });
    return true;
  }
  response.writeHead(200, {
    "content-type": file.contentType,
    "content-length": file.size,
    "cache-control": "public, max-age=86400",
    "x-content-type-options": "nosniff",
    ...(file.contentType === "image/svg+xml"
      ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }
      : {}),
  });
  if (method === "HEAD") {
    response.end();
    return true;
  }
  const stream = createReadStream(file.path);
  stream.on("error", () => {
    response.destroy();
  });
  stream.pipe(response);
  return true;
}

// 供测试与运维诊断确认快照确实存在。
export function hasHelpDocsSnapshot() {
  return existsSync(INDEX_FILE) && existsSync(PAGES_DIR) && statSync(PAGES_DIR).isDirectory();
}
