/* eslint-disable max-lines -- 反馈与插件市场回归用例集中在一个文件，便于按服务边界查找。 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crc32 } from "node:zlib";
import { createMemoryFeedbackStore } from "../local-account-service/feedback.mjs";
import { createAdminFeedbackOperations } from "../local-account-service/admin-feedback-service.mjs";
import { createAdminPluginMarketplaceOperations } from "../local-account-service/admin-plugin-marketplace-service.mjs";
import { createMemoryPluginPackageStore } from "../local-account-service/plugin-package-store.mjs";
import { validatePluginPackageBuffer } from "../local-account-service/plugin-package-validation.mjs";
import { createAdminDeploymentLinkOperations } from "../local-account-service/admin-deployment-links-service.mjs";
import { resolveDeploymentLinks } from "../local-account-service/deployment-links.mjs";
import {
  renderFeedbackDetailPage,
  renderFeedbackPage,
} from "../local-account-service/admin-pages-feedback.mjs";
import { renderPluginMarketplacePage } from "../local-account-service/admin-pages-plugin-marketplace.mjs";
import { handleAdminPage } from "../local-account-service/admin-page-routes.mjs";
import { handleClientApiRequest } from "../local-account-service/client-api.mjs";
import { createObjectStorage } from "../local-account-service/object-storage.mjs";
import { notifyFeedback } from "../local-account-service/feedback-notifications.mjs";
import {
  buildPluginPackageUrl,
  handlePluginPackageRequest,
} from "../local-account-service/plugin-packages.mjs";
import {
  buildClientPackageUrl,
  handleClientPackageRequest,
  normalizeClientPackageObjectKey,
} from "../local-account-service/client-packages.mjs";
import { handleAdminFeedbackAttachmentDownload } from "../local-account-service/admin-feedback-download.mjs";
import { createLocalAccountToken } from "../local-account-service/tokens.mjs";

const minioEndpoint = process.env.MINIO_TEST_ENDPOINT;
const minioTest = minioEndpoint ? test : test.skip;

function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.text ?? "");
    const crc = crc32(data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    localParts.push(local, data);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centralParts.push(central);
    offset += local.length + data.length;
  }
  const centralOffset = offset;
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function createDemoPluginZip() {
  return createStoredZip([
    {
      name: ".zcode-plugin/plugin.json",
      text: JSON.stringify({
        name: "demo",
        version: "1.0.0",
        description: "Admin upload fixture",
      }),
    },
    { name: "README.md", text: "# Demo\n" },
  ]);
}

function createMockResponse() {
  return {
    status: 0,
    headers: {},
    body: "",
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers ?? {};
    },
    end(body) {
      this.body = String(body ?? "");
    },
  };
}

const ADMIN_AUTH = {
  session: { csrfToken: "csrf", account: { displayName: "Admin" } },
  access: { isAdmin: true, permissions: [] },
};

test("admin feedback operations filter, paginate and update status", async () => {
  const feedbackStore = createMemoryFeedbackStore({
    now: () => Date.parse("2026-11-29T00:00:00Z"),
  });
  const bug = await feedbackStore.insertSubmission({
    kind: "bug",
    title: "登录失败",
    content: "点击登录没有反应",
    contact: "alice@example.com",
    locale: "zh-CN",
  });
  await feedbackStore.insertSubmission({
    kind: "feature",
    title: "内部镜像",
    content: "希望支持内部插件镜像",
    contact: "",
    locale: "en-US",
  });
  const audits = [];
  const operations = createAdminFeedbackOperations({
    feedbackStore,
    audit: async (...args) => audits.push(args),
  });

  const list = await operations.listFeedback({ kind: "bug", page: 1, pageSize: 10 });
  assert.equal(list.total, 1);
  assert.equal(list.items[0].id, bug.id);
  assert.equal(list.counts.open, 2);
  assert.equal(list.counts.inProgress, 0);

  const updated = await operations.updateFeedbackStatus(
    bug.id,
    "in_progress",
    { id: "admin-1" },
    "127.0.0.1",
  );
  assert.equal(updated.status, "in_progress");
  assert.equal(audits[0][1], "feedback.status.update");
  await assert.rejects(
    operations.updateFeedbackStatus(bug.id, "unknown", { id: "admin-1" }),
    /反馈状态无效/u,
  );
});

test("admin feedback status updates notify linked accounts", async () => {
  const feedbackStore = createMemoryFeedbackStore();
  const linked = await feedbackStore.insertSubmission({
    kind: "feature",
    title: "希望支持导出",
    content: "希望支持导出全部会话",
    accountId: "acc-1",
  });
  const anonymous = await feedbackStore.insertSubmission({
    kind: "bug",
    title: "匿名问题",
    content: "匿名提交不应产生账号通知",
  });
  const operations = createAdminFeedbackOperations({
    feedbackStore,
    audit: async () => {},
  });

  await operations.updateFeedbackStatus(linked.id, "in_progress", { id: "admin-1" });
  await operations.updateFeedbackStatus(anonymous.id, "closed", { id: "admin-1" });

  const events = await feedbackStore.listUnreadStatusEvents("acc-1");
  assert.equal(events.length, 1);
  assert.equal(events[0].submissionId, linked.id);
  assert.equal(events[0].status, "in_progress");
  assert.equal(events[0].title, "希望支持导出");
});

test("admin plugin marketplace edits manifest and assets safely", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zcode-admin-marketplace-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const operations = createAdminPluginMarketplaceOperations({
    settings: { id: "internal-demo", name: "内部演示市场", directory },
    audit: async () => {},
  });

  const initial = await operations.getPluginMarketplaceOverview();
  assert.equal(initial.configured, true);
  assert.equal(initial.pluginCount, 0);

  const saved = await operations.savePluginMarketplaceManifest(
    JSON.stringify({
      name: "zcode-plugins-official",
      description: "内部目录",
      plugins: [{ name: "demo" }],
    }),
    { id: "admin-1" },
    "127.0.0.1",
  );
  const manifest = JSON.parse(saved.manifestText);
  assert.equal(manifest.name, "internal-demo");
  assert.equal(manifest.plugins.length, 1);

  await operations.savePluginMarketplaceAsset(
    { path: "demo/icon.png", content: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
    { id: "admin-1" },
    "127.0.0.1",
  );
  const withAsset = await operations.getPluginMarketplaceOverview();
  assert.equal(withAsset.assets.length, 1);
  assert.equal(withAsset.assets[0].path, "demo/icon.png");

  await assert.rejects(
    operations.savePluginMarketplaceAsset(
      { path: "../escape.png", content: Buffer.from([1]) },
      { id: "admin-1" },
    ),
    /资源路径/u,
  );

  await operations.deletePluginMarketplaceAsset("demo/icon.png", { id: "admin-1" });
  assert.equal((await operations.getPluginMarketplaceOverview()).assets.length, 0);
});

test("admin plugin marketplace drafts, publishes and imports validated packages", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zcode-admin-marketplace-draft-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const objects = new Map();
  const objectStorage = {
    async putObject(key, body) {
      objects.set(key, Buffer.from(body));
    },
    async deleteObject(key) {
      objects.delete(key);
    },
    async getObject(key) {
      const body = objects.get(key);
      return body ? new Response(body) : null;
    },
  };
  const pluginPackageStore = createMemoryPluginPackageStore();
  const audits = [];
  const operations = createAdminPluginMarketplaceOperations({
    settings: { id: "internal-demo", name: "内部演示市场", directory },
    objectStorage,
    pluginPackageStore,
    audit: async (...args) => audits.push(args),
  });

  const drafted = await operations.upsertPluginMarketplaceEntry(
    {
      name: "documents",
      version: "1.0.0",
      displayName: "文档处理",
      category: "文档",
      sourceUrl: "http://zcode.intranet/plugin-packages/documents/1.0.0/documents-1.0.0.zip",
      sha256: "a".repeat(64),
    },
    { id: "admin-1", displayName: "管理员" },
    "127.0.0.1",
  );
  assert.equal(drafted.draftExists, true);
  assert.equal(drafted.pendingChanges.length, 1);
  assert.equal(drafted.plugins[0].draftState, "added");
  assert.equal(existsSync(join(directory, "marketplace.draft.json")), true);

  const published = await operations.publishPluginMarketplaceDraft(
    { id: "admin-1", displayName: "管理员" },
    "127.0.0.1",
  );
  assert.equal(published.revision, 1);
  assert.equal(published.pendingChanges.length, 0);
  assert.equal(published.draftExists, false);
  assert.equal(existsSync(join(directory, "marketplace.draft.json")), false);
  const live = JSON.parse(readFileSync(join(directory, "marketplace.json"), "utf8"));
  assert.equal(live.plugins[0].name, "documents");
  assert.match(published.history[0].summary, /新增 1 个插件/u);
  assert.ok(audits.some((entry) => entry[1] === "plugin_marketplace.publish"));

  const zip = createDemoPluginZip();
  const imported = await operations.importPluginPackage(
    {
      objectKey: "demo/1.0.0/demo.zip",
      fileName: "demo.zip",
      content: zip,
      origin: "http://zcode.intranet",
    },
    { id: "admin-1", displayName: "管理员" },
    "127.0.0.1",
  );
  assert.equal(imported.entry.name, "demo");
  assert.equal(imported.package.validation.ok, true);
  assert.equal(imported.overview.pendingChanges.length, 1);
  assert.match(imported.entry.source.url, /^http:\/\/zcode\.intranet\/plugin-packages\//u);

  const packages = await operations.listPluginPackages();
  assert.equal(packages.length, 1);
  assert.equal(packages[0].validation.manifest.name, "demo");
  const checked = await operations.validatePluginPackageById(
    packages[0].id,
    { id: "admin-1" },
    "127.0.0.1",
  );
  assert.equal(checked.validation.ok, true);

  await assert.rejects(
    operations.importPluginPackage(
      {
        objectKey: "demo/1.0.0/demo-retry.zip",
        fileName: "demo-retry.zip",
        content: zip,
        origin: "http://zcode.intranet",
      },
      { id: "admin-1" },
      "127.0.0.1",
    ),
    (error) => error?.code === "PLUGIN_MARKETPLACE_CONFLICT",
  );
  assert.equal((await operations.listPluginPackages()).length, 1);

  const minimalZip = createStoredZip([
    { name: ".zcode-plugin/plugin.json", text: JSON.stringify({ name: "minimal" }) },
  ]);
  const importedMinimal = await operations.importPluginPackage(
    {
      objectKey: "minimal/0.0.0/minimal.zip",
      fileName: "minimal.zip",
      content: minimalZip,
      origin: "http://zcode.intranet",
    },
    { id: "admin-1" },
    "127.0.0.1",
  );
  assert.equal(importedMinimal.package.validation.ok, true);
  assert.equal(importedMinimal.entry.version, "0.0.0");

  const discarded = await operations.discardPluginMarketplaceDraft({ id: "admin-1" }, "127.0.0.1");
  assert.equal(discarded.draftExists, false);
  assert.equal(discarded.pendingChanges.length, 0);
});

test("plugin package validation accepts Claude manifests and rejects bare skills", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zcode-plugin-validation-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const objects = new Map();
  const operations = createAdminPluginMarketplaceOperations({
    settings: { id: "internal-demo", name: "内部演示市场", directory },
    objectStorage: {
      async putObject(key, body) {
        objects.set(key, Buffer.from(body));
      },
      async deleteObject(key) {
        objects.delete(key);
      },
    },
    pluginPackageStore: createMemoryPluginPackageStore(),
    audit: async () => {},
  });

  const claudeZip = createStoredZip([
    {
      name: ".claude-plugin/plugin.json",
      text: JSON.stringify({
        name: "claude-demo",
        version: "1.0.0",
        description: "Claude manifest fixture",
        skills: "skills",
      }),
    },
    { name: "skills/demo/SKILL.md", text: "---\nname: demo\n---\n" },
  ]);
  const claudeRecord = await operations.savePluginPackage(
    {
      objectKey: "claude-demo/1.0.0/claude-demo.zip",
      fileName: "claude-demo.zip",
      content: claudeZip,
    },
    { id: "admin-1" },
  );
  assert.equal(claudeRecord.validation.ok, true);
  assert.equal(claudeRecord.validation.manifest.name, "claude-demo");

  const skillZip = createStoredZip([
    { name: "SKILL.md", text: "---\nname: demo-skill\ndescription: bare skill\n---\n" },
  ]);
  await assert.rejects(
    operations.savePluginPackage(
      {
        objectKey: "demo-skill/1.0.0/demo-skill.zip",
        fileName: "demo-skill.zip",
        content: skillZip,
      },
      { id: "admin-1" },
    ),
    (error) =>
      error?.code === "PLUGIN_PACKAGE_INVALID" &&
      error.details.errors.some((item) => item.fix.includes("SKILL.md")),
  );
});

test("plugin package validation follows documented manifest priority and version default", async () => {
  const priorityZip = createStoredZip([
    {
      name: ".claude-plugin/plugin.json",
      text: JSON.stringify({ name: "claude-first", version: "9.9.9" }),
    },
    {
      name: ".zcode-plugin/plugin.json",
      text: JSON.stringify({ name: "zcode-wins", description: "priority fixture" }),
    },
  ]);
  const priority = await validatePluginPackageBuffer(priorityZip, { fileName: "priority.zip" });
  assert.equal(priority.ok, true);
  assert.equal(priority.manifest.name, "zcode-wins");
  assert.equal(priority.manifest.version, "0.0.0");
  assert.ok(priority.warnings.some((item) => item.code === "manifest_multiple"));
  assert.ok(priority.checks.some((item) => item.id === "version" && item.status === "pass"));

  const looseVersionZip = createStoredZip([
    {
      name: ".zcode-plugin/plugin.json",
      text: JSON.stringify({ name: "loose-version", version: "1.0" }),
    },
  ]);
  const looseVersion = await validatePluginPackageBuffer(looseVersionZip);
  assert.equal(looseVersion.ok, true);
  assert.ok(looseVersion.warnings.some((item) => item.code === "version_not_semver"));
});

test("plugin package validation strips a single top-level directory", async () => {
  const entries = [
    {
      name: "demo/.zcode-plugin/plugin.json",
      text: JSON.stringify({ name: "demo", version: "1.0.0" }),
    },
    {
      name: "demo/skills/hello/SKILL.md",
      text: "---\nname: hello\ndescription: Greets the user\n---\nBody\n",
    },
  ];
  const nested = await validatePluginPackageBuffer(createStoredZip(entries));
  assert.equal(nested.ok, true);
  assert.equal(nested.manifestPath, "demo/.zcode-plugin/plugin.json");
  assert.ok(nested.entries.some((item) => item.name === "skills/hello/SKILL.md"));

  const extraRootFile = await validatePluginPackageBuffer(
    createStoredZip([...entries, { name: "README.md", text: "# Demo\n" }]),
  );
  assert.equal(extraRootFile.ok, false);
  assert.ok(extraRootFile.errors.some((item) => item.code === "manifest_nested"));
});

test("plugin package validation reports component issues without blocking", async () => {
  const zip = createStoredZip([
    {
      name: ".zcode-plugin/plugin.json",
      text: JSON.stringify({
        name: "components",
        version: "1.0.0",
        description: "component fixture",
        author: "tester",
        skills: "missing-skills",
        dependencies: ["bad dep"],
        settings: {},
      }),
    },
    { name: "commands/Bad Name.md", text: "no frontmatter" },
  ]);
  const result = await validatePluginPackageBuffer(zip);
  assert.equal(result.ok, true);
  const codes = new Set(result.warnings.map((item) => item.code));
  assert.ok(codes.has("component_path_missing"));
  assert.ok(codes.has("command_name_invalid"));
  assert.ok(codes.has("dependencies_invalid"));
  assert.ok(codes.has("manifest_field_unsupported"));
  assert.ok(result.checks.some((item) => item.id === "components" && item.status === "warn"));
});

test("plugin package validation rejects broken userConfig and component JSON", async () => {
  const userConfig = await validatePluginPackageBuffer(
    createStoredZip([
      {
        name: ".zcode-plugin/plugin.json",
        text: JSON.stringify({
          name: "bad-config",
          version: "1.0.0",
          userConfig: { token: { type: "secret" } },
        }),
      },
    ]),
  );
  assert.equal(userConfig.ok, false);
  assert.ok(userConfig.errors.some((item) => item.code === "user_config_invalid"));

  const hooks = await validatePluginPackageBuffer(
    createStoredZip([
      {
        name: ".zcode-plugin/plugin.json",
        text: JSON.stringify({ name: "bad-hooks", version: "1.0.0" }),
      },
      { name: "hooks/hooks.json", text: "{" },
    ]),
  );
  assert.equal(hooks.ok, false);
  assert.ok(hooks.errors.some((item) => item.code === "hook_invalid"));

  const mcp = await validatePluginPackageBuffer(
    createStoredZip([
      {
        name: ".zcode-plugin/plugin.json",
        text: JSON.stringify({ name: "bad-mcp", version: "1.0.0" }),
      },
      { name: ".mcp.json", text: "[]" },
    ]),
  );
  assert.equal(mcp.ok, false);
  assert.ok(mcp.errors.some((item) => item.code === "mcp_invalid"));
});

test("admin deployment links validate URLs and resolve with precedence", async () => {
  let stored = {};
  const adminStore = {
    async getSettings() {
      return { deployment_links: stored };
    },
    async setSetting(key, value) {
      stored = value;
      return value;
    },
  };
  const audits = [];
  const operations = createAdminDeploymentLinkOperations({
    adminStore,
    audit: async (...args) => audits.push(args),
  });

  assert.deepEqual(await operations.getDeploymentLinks(), {
    docsUrl: "",
    communityUrl: "",
    feedbackUrl: "",
    termsUrl: "",
    privacyUrl: "",
  });
  await operations.setDeploymentLinks(
    {
      docsUrl: " https://docs.internal/zcode ",
      feedbackUrl: "https://tickets.internal/feedback",
    },
    { id: "admin-1" },
    "127.0.0.1",
  );
  assert.equal(stored.docsUrl, "https://docs.internal/zcode");
  assert.equal(audits[0][1], "settings.deployment_links.update");
  await assert.rejects(
    operations.setDeploymentLinks({ docsUrl: "javascript:alert(1)" }, { id: "admin-1" }),
    /HTTP\(S\)/u,
  );

  const links = resolveDeploymentLinks({
    origin: "http://zcode.intranet",
    env: { LOCAL_ACCOUNT_HELP_DOCS_URL: "https://env.internal/docs" },
    overrides: { docsUrl: "https://admin.internal/docs" },
  });
  assert.equal(links.docsUrl, "https://admin.internal/docs");
  assert.equal(links.feedbackUrl, "http://zcode.intranet/feedback");
});

test("feedback admin pages escape submitted content", () => {
  const item = {
    id: "1",
    kind: "bug",
    title: "<script>alert(1)</script>",
    content: "<img src=x onerror=alert(1)>",
    contact: "<b>alice</b>",
    locale: "zh-CN",
    pageUrl: "/settings",
    appVersion: "4.0.0",
    platform: "darwin-arm64",
    ip: "127.0.0.1",
    status: "open",
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "2026-11-29T00:00:00.000Z",
  };
  const pageOptions = {
    csrfToken: "csrf",
    adminName: "Admin",
    query: new URLSearchParams(),
    navCounts: {},
  };
  const list = renderFeedbackPage({
    ...pageOptions,
    data: {
      items: [item],
      total: 1,
      page: 1,
      pageSize: 20,
      counts: { open: 1, inProgress: 0, closed: 0, total: 1 },
      filters: { status: "", kind: "", search: "" },
    },
  });
  assert.ok(!list.includes("<script>alert(1)</script>"));
  assert.match(list, /&lt;script&gt;/u);
  const detail = renderFeedbackDetailPage({ ...pageOptions, item, canManage: true });
  assert.ok(!detail.includes("<img src=x"));
  assert.match(detail, /&lt;img/u);
});

test("plugin marketplace admin page escapes plugin fields and draft state", () => {
  const html = renderPluginMarketplacePage({
    csrfToken: "csrf",
    adminName: "Admin",
    query: new URLSearchParams(),
    navCounts: {},
    origin: "http://zcode.intranet",
    canManage: true,
    packages: [],
    overview: {
      configured: true,
      id: "internal-demo",
      name: "内部演示",
      directory: "/tmp/internal-marketplace",
      assetMaxBytes: 2 * 1024 * 1024,
      manifestText: '{"description":"</textarea><script>alert(1)</script>"}',
      manifestError: null,
      pluginCount: 1,
      publishedCount: 0,
      revision: 0,
      pendingChanges: [{ type: "add", name: "demo", title: "Demo", version: "1.0.0" }],
      history: [],
      assets: [],
      plugins: [
        {
          name: "demo",
          displayName: "</script><script>alert(1)</script>",
          version: "1.0.0",
          category: "开发",
          draftState: "added",
          sourceHost: "zcode.intranet",
          iconAvailable: true,
          source: {
            source: "url",
            type: "zip",
            url: "http://zcode.intranet/plugin-packages/demo.zip",
            sha256: "a".repeat(64),
          },
        },
      ],
    },
  });
  assert.ok(!html.includes("</script><script>alert(1)</script>"));
  assert.match(html, /&lt;\/script&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.match(html, /新增/u);
  assert.match(html, /发布目录/u);
});

test("admin feedback and marketplace page routes render", async () => {
  const service = {
    async getNavCounts() {
      return {};
    },
    async listFeedback() {
      return {
        items: [],
        total: 0,
        page: 1,
        pageSize: 20,
        counts: { open: 0, inProgress: 0, closed: 0, total: 0 },
        filters: { status: "", kind: "", search: "" },
      };
    },
    async listPluginPackages() {
      return [];
    },
    async getPluginMarketplaceOverview() {
      return {
        configured: false,
        id: "zcode-plus",
        name: "内部插件市场",
        directory: null,
        assetMaxBytes: 2 * 1024 * 1024,
        manifestText: '{"name":"zcode-plus","plugins":[]}',
        manifestError: null,
        pluginCount: 0,
        assets: [],
      };
    },
  };
  const context = { adminService: service };

  const feedbackResponse = createMockResponse();
  await handleAdminPage(
    { method: "GET" },
    feedbackResponse,
    new URL("http://admin/admin/feedback"),
    ADMIN_AUTH,
    context,
  );
  assert.equal(feedbackResponse.status, 200);
  assert.match(feedbackResponse.body, /反馈列表/u);

  const marketplaceResponse = createMockResponse();
  await handleAdminPage(
    { method: "GET" },
    marketplaceResponse,
    new URL("http://admin/admin/plugin-marketplace"),
    ADMIN_AUTH,
    context,
  );
  assert.equal(marketplaceResponse.status, 200);
  assert.match(marketplaceResponse.body, /插件市场/u);
});

test("admin settings page shows built-in deployment links without configuration", async () => {
  const service = {
    async getNavCounts() {
      return {};
    },
    async getRetention() {
      return { audit: 180, usage: 180 };
    },
    async getClientPresence() {
      return { activeMinutes: 5, idleMinutes: 30 };
    },
    async getDeploymentLinks() {
      return {};
    },
    async getFeedbackNotification() {
      return { webhookUrl: "" };
    },
  };
  const response = createMockResponse();
  await handleAdminPage(
    { method: "GET" },
    response,
    new URL("http://admin/admin/settings"),
    ADMIN_AUTH,
    {
      adminService: service,
      env: {},
      publicOrigin: () => "http://zcode.intranet",
    },
  );
  assert.equal(response.status, 200);
  // 未配置覆盖地址时直接展示账号服务内置页面，覆盖表单折叠在高级区域。
  assert.match(response.body, /http:\/\/zcode\.intranet\/help\/docs/u);
  assert.match(response.body, /http:\/\/zcode\.intranet\/feedback/u);
  assert.match(response.body, /高级：覆盖部署链接/u);
  assert.match(response.body, /内置页面/u);
});

test("client configs prefer admin deployment links over env", async () => {
  const response = createMockResponse();
  const handled = await handleClientApiRequest({
    request: { method: "GET", headers: {}, socket: { remoteAddress: "127.0.0.1" } },
    response,
    url: new URL("http://api/api/v1/client/configs?app_version=4.0.0"),
    context: {
      publicOrigin: "http://zcode.intranet",
      env: {
        LOCAL_ACCOUNT_FEEDBACK_URL: "https://env.internal/feedback",
        LOCAL_ACCOUNT_FORCE_UPDATE_MINIMAL_VERSION: "4.0.0",
        LOCAL_ACCOUNT_BUILTIN_PROVIDER_CONFIG_URL: "https://mirror.internal/provider.json",
      },
      adminService: {
        async getDeploymentLinks() {
          return { feedbackUrl: "https://admin.internal/feedback" };
        },
      },
    },
  });
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  const payload = JSON.parse(response.body);
  assert.equal(payload.data.configs.deploymentLinks.feedbackUrl, "https://admin.internal/feedback");
  assert.equal(payload.data.configs.deploymentLinks.docsUrl, "http://zcode.intranet/help/docs");
  assert.deepEqual(payload.data.configs.forceUpdate, { minimalVersion: "4.0.0" });
  assert.equal(
    payload.data.configs.builtin_provider_config_json,
    "https://mirror.internal/provider.json",
  );
  assert.equal(payload.data.configs.deploymentCapabilities.productDocs, true);
  assert.equal(payload.data.configs.deploymentCapabilities.community, true);
  assert.equal(payload.data.configs.deploymentCapabilities.loginLegalLinks, true);
  assert.equal(payload.data.configs.deploymentCapabilities.pluginMarketplace, false);
});

test("admin plugin packages upload to object storage and delete", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zcode-package-marketplace-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const objects = new Map();
  const objectStorage = {
    async putObject(key, body) {
      objects.set(key, body);
    },
    async deleteObject(key) {
      objects.delete(key);
    },
  };
  const pluginPackageStore = createMemoryPluginPackageStore();
  const operations = createAdminPluginMarketplaceOperations({
    settings: { id: "internal-demo", name: "内部演示市场", directory },
    objectStorage,
    pluginPackageStore,
    audit: async () => {},
  });

  const record = await operations.savePluginPackage(
    {
      objectKey: "demo/1.0.0/demo.zip",
      fileName: "demo.zip",
      contentType: "application/zip",
      content: createDemoPluginZip(),
    },
    { id: "admin-1" },
  );
  assert.equal(record.objectKey, "plugin-packages/demo/1.0.0/demo.zip");
  assert.match(record.sha256, /^[a-f0-9]{64}$/u);
  assert.equal(record.validation?.ok, true);
  assert.equal(record.validation?.manifest?.name, "demo");
  assert.equal(objects.has(record.objectKey), true);
  assert.equal((await operations.listPluginPackages()).length, 1);

  await assert.rejects(
    operations.savePluginPackage(
      {
        objectKey: "demo/1.0.0/broken.zip",
        fileName: "broken.zip",
        contentType: "application/zip",
        content: Buffer.from("PK-demo"),
      },
      { id: "admin-1" },
    ),
    (error) => error?.code === "PLUGIN_PACKAGE_INVALID",
  );

  await assert.rejects(
    operations.savePluginPackage(
      {
        objectKey: "demo/1.0.0/demo.txt",
        fileName: "demo.txt",
        contentType: "text/plain",
        content: Buffer.from("no"),
      },
      { id: "admin-1" },
    ),
    /zip/u,
  );

  await operations.deletePluginPackage(record.id, { id: "admin-1" });
  assert.equal((await operations.listPluginPackages()).length, 0);
  assert.equal(objects.has(record.objectKey), false);
});

test("feedback notifications adapt Feishu and generic webhooks", async () => {
  const feedback = {
    id: "12",
    kind: "bug",
    title: "登录失败",
    content: "点击登录没有反应",
    contact: "alice@example.com",
    locale: "zh-CN",
    pageUrl: "/login",
    appVersion: "4.0.0",
    platform: "darwin-arm64",
    createdAt: "2026-11-29T00:00:00.000Z",
  };
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };

  await notifyFeedback({
    webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/demo",
    feedback,
    fetchImpl,
  });
  assert.equal(requests[0].body.msg_type, "text");
  assert.match(requests[0].body.content.text, /登录失败/u);

  await notifyFeedback({
    webhookUrl: "https://hooks.internal.example/feedback",
    feedback,
    attachments: [{ fileName: "log.txt", contentType: "text/plain", size: 12 }],
    fetchImpl,
  });
  assert.equal(requests[1].body.feedback.id, "12");
  assert.equal(requests[1].body.attachments[0].fileName, "log.txt");
});

test("plugin package proxy validates paths and serves zip from object storage", async () => {
  assert.equal(
    buildPluginPackageUrl("http://zcode.intranet", "plugin-packages/demo/1.0.0/demo.zip"),
    "http://zcode.intranet/plugin-packages/demo/1.0.0/demo.zip",
  );
  const storage = {
    async headObject(key) {
      assert.equal(key, "plugin-packages/demo/1.0.0/demo.zip");
      return { size: 7, contentType: "application/zip" };
    },
    async getObject() {
      return { body: null };
    },
  };
  const ok = createMockResponse();
  assert.equal(
    await handlePluginPackageRequest({
      request: { method: "HEAD" },
      response: ok,
      url: new URL("http://zcode.intranet/plugin-packages/demo/1.0.0/demo.zip"),
      context: { objectStorage: storage },
    }),
    true,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["content-type"], "application/zip");
  assert.equal(ok.headers["content-length"], 7);

  const noStorage = createMockResponse();
  await handlePluginPackageRequest({
    request: { method: "GET" },
    response: noStorage,
    url: new URL("http://zcode.intranet/plugin-packages/demo/1.0.0/demo.zip"),
    context: {},
  });
  assert.equal(noStorage.status, 503);

  const notZip = createMockResponse();
  await handlePluginPackageRequest({
    request: { method: "GET" },
    response: notZip,
    url: new URL("http://zcode.intranet/plugin-packages/demo/1.0.0/demo.txt"),
    context: { objectStorage: storage },
  });
  assert.equal(notZip.status, 404);

  const invalidSegment = createMockResponse();
  await handlePluginPackageRequest({
    request: { method: "GET" },
    response: invalidSegment,
    url: new URL("http://zcode.intranet/plugin-packages//demo.zip"),
    context: { objectStorage: storage },
  });
  assert.equal(invalidSegment.status, 404);
});

test("client package proxy validates paths and serves installers from object storage", async () => {
  assert.equal(
    normalizeClientPackageObjectKey("ZCode-4.2.0-arm64.dmg"),
    "client-packages/ZCode-4.2.0-arm64.dmg",
  );
  assert.equal(
    normalizeClientPackageObjectKey("client-packages/mac/ZCode-4.2.0-arm64.dmg"),
    "client-packages/mac/ZCode-4.2.0-arm64.dmg",
  );
  assert.equal(normalizeClientPackageObjectKey("../escape.dmg"), null);
  assert.equal(normalizeClientPackageObjectKey("client-packages/readme.txt"), null);
  assert.equal(
    buildClientPackageUrl("http://zcode.intranet", "client-packages/mac/ZCode 4.2.dmg"),
    "http://zcode.intranet/client-packages/mac/ZCode%204.2.dmg",
  );

  const storage = {
    async headObject(key) {
      assert.equal(key, "client-packages/mac/ZCode-4.2.0-arm64.dmg");
      return { size: 11, contentType: "application/octet-stream" };
    },
    async getObject() {
      return { body: null };
    },
  };
  const ok = createMockResponse();
  assert.equal(
    await handleClientPackageRequest({
      request: { method: "HEAD" },
      response: ok,
      url: new URL("http://zcode.intranet/client-packages/mac/ZCode-4.2.0-arm64.dmg"),
      context: { objectStorage: storage },
    }),
    true,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["content-length"], 11);
  assert.equal(ok.headers["content-disposition"], 'attachment; filename="ZCode-4.2.0-arm64.dmg"');

  const noStorage = createMockResponse();
  await handleClientPackageRequest({
    request: { method: "GET" },
    response: noStorage,
    url: new URL("http://zcode.intranet/client-packages/mac/ZCode-4.2.0-arm64.dmg"),
    context: {},
  });
  assert.equal(noStorage.status, 503);

  const invalidExtension = createMockResponse();
  await handleClientPackageRequest({
    request: { method: "GET" },
    response: invalidExtension,
    url: new URL("http://zcode.intranet/client-packages/readme.txt"),
    context: { objectStorage: storage },
  });
  assert.equal(invalidExtension.status, 404);
});

test("admin feedback attachment download checks permission and sets headers", async () => {
  const attachment = {
    id: "3",
    objectKey: "feedback/draft/2026/shot.png",
    fileName: "截图.png",
    contentType: "image/png",
    size: 4,
  };
  const context = {
    adminService: {
      async getFeedbackAttachment(id) {
        return id === "3" ? attachment : null;
      },
    },
    objectStorage: {
      async getObject(key) {
        assert.equal(key, attachment.objectKey);
        return { body: null };
      },
    },
  };
  const url = new URL("http://admin/admin/feedback/attachments/3/download");

  const ok = createMockResponse();
  await handleAdminFeedbackAttachmentDownload({
    request: { method: "GET" },
    response: ok,
    url,
    auth: { access: { isAdmin: false, permissions: ["feedback.read"] } },
    context,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["content-type"], "image/png");
  assert.equal(ok.headers["content-length"], 4);
  assert.match(ok.headers["content-disposition"], /%E6%88%AA%E5%9B%BE/u);
  assert.equal(ok.headers["cache-control"], "no-store");

  const forbidden = createMockResponse();
  await handleAdminFeedbackAttachmentDownload({
    request: { method: "GET" },
    response: forbidden,
    url,
    auth: { access: { isAdmin: false, permissions: [] } },
    context,
  });
  assert.equal(forbidden.status, 403);

  const missing = createMockResponse();
  await handleAdminFeedbackAttachmentDownload({
    request: { method: "GET" },
    response: missing,
    url: new URL("http://admin/admin/feedback/attachments/99/download"),
    auth: { access: { isAdmin: true, permissions: [] } },
    context,
  });
  assert.equal(missing.status, 404);
});

test("client quota response includes personal period for schema compatibility", async () => {
  const account = {
    id: "acc-1",
    userId: "local-acc-1",
    username: "alice",
    displayName: "Alice",
    disabled: false,
    tokenVersion: 0,
  };
  const token = createLocalAccountToken({
    userId: account.id,
    name: account.displayName,
    email: "",
    typ: "zcode",
    tokenVersion: 0,
  });
  const response = createMockResponse();
  const handled = await handleClientApiRequest({
    request: {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      socket: { remoteAddress: "127.0.0.1" },
    },
    response,
    url: new URL("http://api/api/v1/me/quota"),
    context: {
      now: () => Date.now(),
      accountStore: {
        async getById(id) {
          return id === account.id ? account : null;
        },
      },
      adminStore: {
        async getAccountAccess() {
          return { roles: [], organizations: [], primaryOrganizationId: null, permissions: [] };
        },
      },
      modelConfigStore: {
        async resolveEffectiveConfig() {
          return null;
        },
      },
      quotaStore: {
        async getQuota(subjectType, subjectId) {
          return subjectType === "account" && subjectId === account.id
            ? {
                rpmLimit: 20,
                dailyTokenLimit: 1000,
                periodTokenLimit: 2000,
                period: "month",
                creditLimit: 50,
              }
            : null;
        },
      },
      usageStore: {
        async getPeriodUsage() {
          return { totalTokens: 64, credits: 1.5 };
        },
        async getDailyTotalTokens() {
          return 32;
        },
      },
    },
  });
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  const payload = JSON.parse(response.body);
  // 客户端 localAccountQuotaResponseSchema 要求 personal 与 effective 一样带 period。
  assert.equal(payload.data.personal.period, "month");
  assert.equal(payload.data.effective.period, "month");
  assert.equal(payload.data.usage.period_credits, 1.5);
});

test("attachment download handler only matches its own path", async () => {
  // 回归：保存个人额度等其他管理端 POST 不能被附件下载处理器提前拦成 405。
  const untouched = createMockResponse();
  const handled = await handleAdminFeedbackAttachmentDownload({
    request: { method: "POST" },
    response: untouched,
    url: new URL("http://admin/admin/users/1/quotas"),
    auth: { access: { isAdmin: true, permissions: [] } },
    context: {},
  });
  assert.equal(handled, false);
  assert.equal(untouched.status, 0);

  const methodNotAllowed = createMockResponse();
  const handledAttachment = await handleAdminFeedbackAttachmentDownload({
    request: { method: "POST" },
    response: methodNotAllowed,
    url: new URL("http://admin/admin/feedback/attachments/3/download"),
    auth: { access: { isAdmin: true, permissions: [] } },
    context: {},
  });
  assert.equal(handledAttachment, true);
  assert.equal(methodNotAllowed.status, 405);
});

minioTest("MinIO object storage round-trips objects", async () => {
  const storage = createObjectStorage({
    env: {
      MINIO_ENDPOINT: minioEndpoint,
      MINIO_ACCESS_KEY: process.env.MINIO_TEST_ACCESS_KEY || "minioadmin",
      MINIO_SECRET_KEY: process.env.MINIO_TEST_SECRET_KEY || "minioadmin",
      MINIO_BUCKET: `zcode-test-${Date.now()}`,
    },
  });
  await storage.putObject("demo/file.txt", Buffer.from("hello-minio"), "text/plain");
  const object = await storage.getObject("demo/file.txt");
  assert.equal(object.status, 200);
  assert.equal(await object.text(), "hello-minio");
  const head = await storage.headObject("demo/file.txt");
  assert.equal(head.size, 11);
  const list = await storage.listObjects("demo/");
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].key, "demo/file.txt");
  await storage.deleteObject("demo/file.txt");
  assert.equal(await storage.headObject("demo/file.txt"), null);
});
