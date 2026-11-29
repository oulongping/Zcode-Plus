/**
 * 同步 ZCode 官方中文文档到本地帮助页快照。
 *
 * 只抽取每页 <article data-app-content-body> 正文，去掉复制按钮、事件属性与样式类；
 * 文档内图片/视频下载到 help-docs/assets，正文链接改写为本地 /help/docs/<slug>。
 * 运行环境不访问官方站点；快照由 scripts/local-account-service/help-docs 提供。
 */
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const OUTPUT_ROOT = join(SCRIPT_DIR, "local-account-service", "help-docs");
const PAGES_DIR = join(OUTPUT_ROOT, "pages");
const ASSETS_DIR = join(OUTPUT_ROOT, "assets");
const DOCS_ORIGIN = "https://zcode.z.ai";
const DOCS_PREFIX = "/cn/docs";
const INDEX_URL = `${DOCS_ORIGIN}${DOCS_PREFIX}/welcome`;
const USER_AGENT = "ZCode-HelpDocs-Sync/1.0";
const FETCH_DELAY_MS = 150;
const DOWNLOAD_CONCURRENCY = 6;
// 私有化文档不迁移官方欢迎页（ZCode for GLM-5.4）：该页介绍官方模型与套餐，
// 与私有化部署使用自建账号和模型网关的场景不符，导航直接从「安装」开始。
const EXCLUDED_SLUGS = new Set(["welcome"]);

const REMOVED_TAGS = ["script", "style", "noscript", "iframe", "template"];
const REMOVED_ATTRIBUTES =
  /\s(?:class|style|tabindex|role|draggable|contenteditable|spellcheck|srcset|sizes|fetchpriority|data-[\w-]+|on[a-z]+|aria-[\w-]+)="[^"]*"/giu;
const COPY_BUTTON =
  /<button\b[^>]*(?:aria-label="(?:复制全文|Copy link)"|title="(?:复制全文|Copy link)")[^>]*>[\s\S]*?<\/button>/giu;
const ANY_BUTTON = /<button\b[^>]*>([\s\S]*?)<\/button>/giu;

const warnings = [];
const downloadedAssets = new Map();

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT },
    redirect: "follow",
  });
  if (!response.ok) {
    throw new Error(`GET ${url} -> ${response.status}`);
  }
  return await response.text();
}

function decodeEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/giu, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gu, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&amp;/gu, "&");
}

function stripTags(value) {
  return decodeEntities(String(value).replace(/<[^>]+>/gu, "")).trim();
}

function stripElement(html, tag) {
  const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "giu");
  const selfClosing = new RegExp(`<${tag}\\b[^>]*\\/?>`, "giu");
  return html.replace(paired, "").replace(selfClosing, "");
}

function extractGroups(indexHtml) {
  const mainIndex = indexHtml.indexOf("<main");
  const sidebar = mainIndex > 0 ? indexHtml.slice(0, mainIndex) : indexHtml;
  const groups = [];
  const groupPattern = /<h5[^>]*>([\s\S]*?)<\/h5>\s*<ul[^>]*>([\s\S]*?)<\/ul>/giu;
  let groupMatch;
  while ((groupMatch = groupPattern.exec(sidebar))) {
    const title = stripTags(groupMatch[1]);
    const pages = [];
    const linkPattern = /<a[^>]+href="\/cn\/docs\/([^"#?]+)"[^>]*>([\s\S]*?)<\/a>/giu;
    let linkMatch;
    while ((linkMatch = linkPattern.exec(groupMatch[2]))) {
      const slug = linkMatch[1];
      if (pages.some((page) => page.slug === slug)) continue;
      pages.push({ slug, title: stripTags(linkMatch[2]) || slug });
    }
    if (pages.length > 0) groups.push({ title, pages });
  }
  if (groups.length === 0) {
    throw new Error("未能从官方文档侧边栏解析出页面列表");
  }
  return groups;
}

function extractArticle(pageHtml, slug) {
  const match = pageHtml.match(
    /<article[^>]*data-app-content-body="true"[^>]*>([\s\S]*?)<\/article>/iu,
  );
  if (!match) {
    throw new Error(`页面缺少正文 article：${DOCS_ORIGIN}${DOCS_PREFIX}/${slug}`);
  }
  return match[1];
}

function extractTitle(article, fallback) {
  const match = article.match(/<h1[^>]*>([\s\S]*?)<\/h1>/iu);
  return match ? stripTags(match[1]) || fallback : fallback;
}

function sanitizeArticle(article) {
  let html = article;
  for (const tag of REMOVED_TAGS) {
    html = stripElement(html, tag);
  }
  html = html.replace(COPY_BUTTON, "");
  // 非复制按钮（例如配置页的接口地址按钮）保留内部文本与代码块。
  html = html.replace(ANY_BUTTON, "$1");
  html = html.replace(REMOVED_ATTRIBUTES, "");
  // 去掉属性后可能残留的自闭合标签属性引号外的空格，不影响渲染。
  return html.trim();
}

function rewriteLinks(article) {
  return article.replace(/href="([^"]+)"/giu, (full, rawHref) => {
    const href = rawHref.trim();
    if (!href || href.startsWith("#")) return full;
    if (href.startsWith(`${DOCS_PREFIX}/`)) {
      return `href="/help/docs/${href.slice(DOCS_PREFIX.length + 1)}"`;
    }
    if (href === DOCS_PREFIX || href === `${DOCS_PREFIX}/`) {
      return 'href="/help/docs"';
    }
    if (href.startsWith(`${DOCS_ORIGIN}${DOCS_PREFIX}/`)) {
      return `href="/help/docs/${href.slice(`${DOCS_ORIGIN}${DOCS_PREFIX}/`.length)}"`;
    }
    if (href === `${DOCS_ORIGIN}${DOCS_PREFIX}`) {
      return 'href="/help/docs"';
    }
    if (href.startsWith("/")) {
      return `href="${DOCS_ORIGIN}${href}"`;
    }
    return full;
  });
}

function assetRelativePath(url) {
  const segments = url.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  if (
    url.origin === DOCS_ORIGIN &&
    segments[0] === "content" &&
    segments[1] === "docs" &&
    segments.every((segment) => segment !== "." && segment !== ".." && !segment.includes("\0"))
  ) {
    return segments.join("/");
  }
  const hash = createHash("sha1").update(url.href).digest("hex").slice(0, 16);
  const extension = extname(url.pathname).toLowerCase();
  return `external/${hash}${/^\.[a-z0-9]{1,8}$/u.test(extension) ? extension : ".bin"}`;
}

function toPublicAssetUrl(relativePath) {
  return `/help/docs/assets/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
}

async function downloadAsset(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl, DOCS_ORIGIN);
  } catch {
    return rawUrl;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return rawUrl;
  if (downloadedAssets.has(url.href)) return downloadedAssets.get(url.href);

  const relativePath = assetRelativePath(url);
  const target = join(ASSETS_DIR, relativePath);
  if (!resolve(target).startsWith(`${ASSETS_DIR}/`)) {
    warnings.push(`跳过越界资源：${url.href}`);
    return rawUrl;
  }
  try {
    const response = await fetch(url, {
      headers: { "user-agent": USER_AGENT },
      redirect: "follow",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buffer);
    const publicUrl = toPublicAssetUrl(relativePath);
    downloadedAssets.set(url.href, publicUrl);
    return publicUrl;
  } catch (error) {
    warnings.push(`下载失败，保留原地址：${url.href}（${error.message}）`);
    downloadedAssets.set(url.href, url.href);
    return url.href;
  }
}

async function downloadMedia(article) {
  const urls = new Set();
  for (const match of article.matchAll(/\s(?:src|poster|href)="([^"]+)"/giu)) {
    const value = match[1].trim();
    if (
      !value ||
      value.startsWith("#") ||
      value.startsWith("data:") ||
      value.startsWith("/help/docs/assets/")
    ) {
      continue;
    }
    if (
      value.startsWith("/content/docs/") ||
      value.startsWith(`${DOCS_ORIGIN}/content/docs/`) ||
      /\.(?:avif|gif|jpe?g|mp4|png|svg|webm|webp)(?:\?|$)/iu.test(value)
    ) {
      urls.add(value);
    }
  }
  if (urls.size === 0) return article;

  const queue = [...urls];
  const replacements = new Map();
  let cursor = 0;
  const workers = Array.from({ length: DOWNLOAD_CONCURRENCY }, async () => {
    while (cursor < queue.length) {
      const value = queue[cursor];
      cursor += 1;
      replacements.set(value, await downloadAsset(value));
    }
  });
  await Promise.all(workers);

  return article.replace(/\s(?:src|poster|href)="([^"]+)"/giu, (full, value) => {
    const replacement = replacements.get(value);
    if (!replacement) return full;
    return full.replace(value, () => replacement);
  });
}

async function main() {
  const indexHtml = await fetchText(INDEX_URL);
  const groups = extractGroups(indexHtml)
    .map((group) => ({
      ...group,
      pages: group.pages.filter((page) => !EXCLUDED_SLUGS.has(page.slug)),
    }))
    .filter((group) => group.pages.length > 0);
  const sidebarPages = groups.flatMap((group) => group.pages);
  const known = new Set();
  for (const page of sidebarPages) {
    if (known.has(page.slug)) {
      throw new Error(`官方侧边栏出现重复页面：${page.slug}`);
    }
    known.add(page.slug);
  }

  const pageHtmlBySlug = new Map();
  const fetchPage = async (slug) => {
    const pageHtml = await fetchText(`${DOCS_ORIGIN}${DOCS_PREFIX}/${slug}`);
    pageHtmlBySlug.set(slug, pageHtml);
    return pageHtml;
  };

  for (const [index, page] of sidebarPages.entries()) {
    await fetchPage(page.slug);
    process.stdout.write(
      `[目录 ${index + 1}/${sidebarPages.length}] ${page.slug} · ${page.title}\n`,
    );
    if (index < sidebarPages.length - 1) await sleep(FETCH_DELAY_MS);
  }

  // 正文里可能链接到侧边栏未列出的补充页（例如 linux-wsl），一并同步，避免本地链接 404。
  const extraPages = [];
  const queue = [];
  const discover = (slug, pageHtml) => {
    const article = extractArticle(pageHtml, slug);
    for (const match of article.matchAll(/href="\/cn\/docs\/([^"#?]+)"/gu)) {
      const linked = match[1];
      if (known.has(linked) || EXCLUDED_SLUGS.has(linked)) continue;
      known.add(linked);
      const extra = { slug: linked, title: linked };
      extraPages.push(extra);
      queue.push(extra);
    }
  };
  for (const page of sidebarPages) discover(page.slug, pageHtmlBySlug.get(page.slug));
  while (queue.length > 0) {
    const page = queue.shift();
    const pageHtml = await fetchPage(page.slug);
    const article = extractArticle(pageHtml, page.slug);
    page.title = extractTitle(article, page.slug);
    discover(page.slug, pageHtml);
    process.stdout.write(`[补充] ${page.slug} · ${page.title}\n`);
    await sleep(FETCH_DELAY_MS);
  }

  const allGroups =
    extraPages.length > 0 ? [...groups, { title: "补充", pages: extraPages }] : groups;
  const pages = [...sidebarPages, ...extraPages];

  await rm(PAGES_DIR, { recursive: true, force: true });
  await rm(ASSETS_DIR, { recursive: true, force: true });
  await mkdir(PAGES_DIR, { recursive: true });
  await mkdir(ASSETS_DIR, { recursive: true });

  for (const [index, page] of pages.entries()) {
    const pageHtml = pageHtmlBySlug.get(page.slug);
    if (!pageHtml) throw new Error(`缺少页面内容：${page.slug}`);
    const article = sanitizeArticle(extractArticle(pageHtml, page.slug));
    const withLinks = rewriteLinks(article);
    const withMedia = await downloadMedia(withLinks);
    await writeFile(join(PAGES_DIR, `${page.slug}.html`), `${withMedia}\n`, "utf8");
    process.stdout.write(`[写入 ${index + 1}/${pages.length}] ${page.slug}\n`);
  }

  const manifest = {
    source: `${DOCS_ORIGIN}${DOCS_PREFIX}`,
    syncedAt: new Date().toISOString(),
    groups: allGroups,
  };
  await writeFile(
    join(OUTPUT_ROOT, "index.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  console.log(`已同步 ${pages.length} 篇文档，${downloadedAssets.size} 个媒体资源。`);
  if (warnings.length > 0) {
    console.warn(`\n${warnings.length} 条资源警告：`);
    for (const warning of warnings) console.warn(`- ${warning}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
