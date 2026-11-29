import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  hasHelpDocsSnapshot,
  isHelpDocsAssetPath,
  renderHelpDocsPage,
  resolveHelpDocsAsset,
} from "../local-account-service/help-docs.mjs";
import { renderHelpPage } from "../local-account-service/help-pages.mjs";

const INDEX_URL = new URL("../local-account-service/help-docs/index.json", import.meta.url);
const PAGES_URL = new URL("../local-account-service/help-docs/pages/", import.meta.url);

function readIndex() {
  return JSON.parse(readFileSync(INDEX_URL, "utf8"));
}

test("help docs snapshot contains every official sidebar page except welcome", () => {
  assert.equal(hasHelpDocsSnapshot(), true);
  const index = readIndex();
  const pages = index.groups.flatMap((group) => group.pages);
  assert.equal(pages.length, 28);
  assert.equal(new Set(pages.map((page) => page.slug)).size, pages.length);
  assert.equal(
    pages.some((page) => page.slug === "welcome"),
    false,
  );
  assert.ok(pages.some((page) => page.slug === "linux-wsl"));
  for (const page of pages) {
    assert.equal(
      existsSync(new URL(`${page.slug}.html`, PAGES_URL)),
      true,
      `缺少页面快照：${page.slug}`,
    );
  }
});

test("help docs renders sidebar, article and local media", () => {
  const indexHtml = renderHelpDocsPage("/help/docs");
  assert.ok(indexHtml);
  assert.match(indexHtml, /ZCode 文档/u);
  assert.match(indexHtml, /ZCode 提供 macOS、Windows 和 Linux 桌面应用/u);
  assert.match(indexHtml, /href="\/help\/docs\/plugin"/u);
  assert.match(indexHtml, /class="active"/u);
  assert.match(indexHtml, /\/help\/docs\/assets\/content\/docs\//u);
  assert.equal(renderHelpDocsPage("/help/docs/welcome"), null);

  const pluginHtml = renderHelpDocsPage("/help/docs/plugin");
  assert.ok(pluginHtml);
  assert.match(pluginHtml, /Plugin/u);

  const linkedOnlyHtml = renderHelpDocsPage("/help/docs/linux-wsl");
  assert.ok(linkedOnlyHtml);
  assert.match(linkedOnlyHtml, /Linux/u);

  assert.equal(renderHelpDocsPage("/help/docs/not-a-page"), null);
});

test("help docs keeps other static help pages and falls back safely", () => {
  const community = renderHelpPage("/help/community");
  assert.ok(community);
  assert.match(community, /内部社区/u);
  assert.equal(renderHelpPage("/help/docs/not-a-page"), null);
});

test("help docs assets reject traversal and resolve media types", async () => {
  const svg = await resolveHelpDocsAsset("content/docs/community/feishu-group-20261019.svg");
  assert.ok(svg);
  assert.equal(svg.contentType, "image/svg+xml");

  assert.equal(await resolveHelpDocsAsset("../index.json"), null);
  assert.equal(await resolveHelpDocsAsset("content/docs/../../index.json"), null);
  assert.equal(
    isHelpDocsAssetPath("/help/docs/assets/content/docs/community/feishu-group-20261019.svg"),
    true,
  );
  assert.equal(isHelpDocsAssetPath("/help/docs/plugin"), false);
});
