import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import { handleAdminClientPackagesApi } from "../local-account-service/admin-api-client-packages.mjs";
import { createAdminClientUpdateOperations } from "../local-account-service/admin-client-update-service.mjs";
import { handleClientApiRequest } from "../local-account-service/client-api.mjs";
import { renderClientPackagesPage } from "../local-account-service/admin-pages-client-packages.mjs";
import {
  normalizeClientUpdateConfig,
  readStoredClientUpdateConfig,
  resolveClientUpdateConfig,
  resolveClientUpdateDownload,
  resolveClientUpdateLatestVersion,
} from "../local-account-service/client-update-config.mjs";

const ORIGIN = "http://127.0.0.1:4780";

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

function createJsonRequest(payload) {
  return {
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(payload));
    },
  };
}

test("client update config prefers admin overrides over environment", () => {
  const env = {
    LOCAL_ACCOUNT_CLIENT_LATEST_VERSION: "4.0.0",
    LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY: "client-packages/env.dmg",
    LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_DARWIN_ARM64: "client-packages/env-arm64.dmg",
  };

  assert.deepEqual(resolveClientUpdateConfig({ env, platform: "darwin-arm64", origin: ORIGIN }), {
    latestVersion: "4.0.0",
    downloadUrl: `${ORIGIN}/client-packages/env-arm64.dmg`,
  });

  assert.deepEqual(
    resolveClientUpdateConfig({
      env,
      platform: "darwin-arm64",
      origin: ORIGIN,
      overrides: {
        latestVersion: "4.0.1",
        packageKey: "client-packages/db.dmg",
        platformPackageKeys: { DARWIN_ARM64: "client-packages/db-arm64.dmg" },
      },
    }),
    {
      latestVersion: "4.0.1",
      downloadUrl: `${ORIGIN}/client-packages/db-arm64.dmg`,
    },
  );

  assert.deepEqual(
    resolveClientUpdateConfig({
      env,
      platform: "darwin-arm64",
      origin: ORIGIN,
      overrides: { downloadUrl: "https://releases.example/zcode.dmg" },
    }),
    {
      latestVersion: "4.0.0",
      downloadUrl: "https://releases.example/zcode.dmg",
    },
  );
});

test("client update download reports the effective source and package key", () => {
  const env = {
    LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY: "client-packages/env.dmg",
    LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_DARWIN_ARM64: "https://env.example/arm.dmg",
  };
  const overrides = {
    packageKey: "client-packages/db.dmg",
    platformPackageKeys: { DARWIN_ARM64: "client-packages/db-arm64.dmg" },
    platformDownloadUrls: { WIN32_X64: "https://releases.example/win.exe" },
  };

  assert.deepEqual(
    resolveClientUpdateDownload({ env, overrides, platform: "darwin-arm64", origin: ORIGIN }),
    {
      suffix: "DARWIN_ARM64",
      source: "platform-url",
      downloadUrl: "https://env.example/arm.dmg",
      packageKey: "",
    },
  );
  assert.deepEqual(
    resolveClientUpdateDownload({ env, overrides, platform: "win32-x64", origin: ORIGIN }),
    {
      suffix: "WIN32_X64",
      source: "platform-url",
      downloadUrl: "https://releases.example/win.exe",
      packageKey: "",
    },
  );
  assert.deepEqual(
    resolveClientUpdateDownload({ env, overrides, platform: "linux-x64", origin: ORIGIN }),
    {
      suffix: "LINUX_X64",
      source: "generic-package",
      downloadUrl: `${ORIGIN}/client-packages/db.dmg`,
      packageKey: "client-packages/db.dmg",
    },
  );

  assert.deepEqual(
    resolveClientUpdateDownload({
      env: { LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY: "client-packages/env.dmg" },
      overrides: { platformPackageKeys: { DARWIN_ARM64: "client-packages/db-arm64.dmg" } },
      platform: "darwin-arm64",
      origin: ORIGIN,
    }),
    {
      suffix: "DARWIN_ARM64",
      source: "platform-package",
      downloadUrl: `${ORIGIN}/client-packages/db-arm64.dmg`,
      packageKey: "client-packages/db-arm64.dmg",
    },
  );

  assert.deepEqual(
    resolveClientUpdateDownload({ env: {}, platform: "linux-x64", origin: ORIGIN }),
    { suffix: "LINUX_X64", source: "none", downloadUrl: "", packageKey: "" },
  );
});

test("client update config falls back per field and ignores invalid sources", () => {
  const env = {
    LOCAL_ACCOUNT_CLIENT_LATEST_VERSION: "4.0.0",
    LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY: "client-packages/env.dmg",
  };
  const overrides = {
    latestVersion: "not-a-version",
    downloadUrl: "ftp://invalid",
    platformDownloadUrls: { DARWIN_ARM64: "javascript:alert(1)" },
  };

  assert.equal(resolveClientUpdateLatestVersion({ env, overrides }), "4.0.0");
  assert.deepEqual(
    resolveClientUpdateConfig({ env, platform: "darwin-arm64", origin: ORIGIN, overrides }),
    {
      latestVersion: "4.0.0",
      downloadUrl: `${ORIGIN}/client-packages/env.dmg`,
    },
  );
  assert.equal(
    resolveClientUpdateConfig({ env: {}, platform: "darwin-arm64", origin: ORIGIN }),
    null,
  );
  assert.equal(resolveClientUpdateConfig({ env, platform: "win32-x64", origin: "" }), null);
});

test("admin client update operations validate, persist and audit overrides", async () => {
  const settings = {};
  const audits = [];
  const packages = new Set([
    "client-packages/ZCode-4.0.1.dmg",
    "client-packages/ZCode-4.0.1-arm64.dmg",
  ]);
  const operations = createAdminClientUpdateOperations({
    adminStore: {
      async getSettings() {
        return settings;
      },
      async setSetting(key, value) {
        settings[key] = value;
        return value;
      },
    },
    objectStorage: {
      async headObject(key) {
        return packages.has(key) ? { size: 1 } : null;
      },
    },
    audit: async (...args) => audits.push(args),
  });

  assert.deepEqual(await operations.getClientUpdateConfig(), {
    latestVersion: "",
    packageKey: "",
    downloadUrl: "",
    platformPackageKeys: {},
    platformDownloadUrls: {},
    releaseName: "",
    releaseNotes: "",
    releaseDate: "",
    autoUpdatePackageKeys: {},
  });

  const saved = await operations.setClientUpdateConfig(
    {
      latestVersion: " 4.0.1 ",
      packageKey: "ZCode-4.0.1.dmg",
      downloadUrl: "",
      platformPackageKeys: { DARWIN_ARM64: "client-packages/ZCode-4.0.1-arm64.dmg" },
      platformDownloadUrls: {},
    },
    { id: "admin-1" },
    "127.0.0.1",
  );
  assert.equal(saved.latestVersion, "4.0.1");
  assert.equal(saved.packageKey, "client-packages/ZCode-4.0.1.dmg");
  assert.deepEqual(await operations.getClientUpdateConfig(), saved);
  assert.equal(audits[0][1], "client_update.config.update");

  await assert.rejects(
    operations.setClientUpdateConfig({ latestVersion: "4.0" }, { id: "admin-1" }),
    /semver/u,
  );
  await assert.rejects(
    operations.setClientUpdateConfig({ packageKey: "client-packages/readme.txt" }),
    /对象键无效/u,
  );
  await assert.rejects(
    operations.setClientUpdateConfig({ downloadUrl: "file:///tmp/a.dmg" }),
    /HTTP\(S\)/u,
  );
  await assert.rejects(
    operations.setClientUpdateConfig({ packageKey: "client-packages/missing.dmg" }),
    /安装包不存在/u,
  );
});

test("admin client update operations require storage only for package keys", async () => {
  const operations = createAdminClientUpdateOperations({
    adminStore: {
      async getSettings() {
        return {};
      },
      async setSetting() {},
    },
    audit: async () => {},
  });

  await assert.rejects(
    operations.setClientUpdateConfig({
      latestVersion: "4.0.1",
      packageKey: "client-packages/ZCode-4.0.1.dmg",
    }),
    /对象存储未配置/u,
  );
  const saved = await operations.setClientUpdateConfig({
    latestVersion: "4.0.1",
    downloadUrl: "https://releases.example/ZCode-4.0.1.dmg",
  });
  assert.equal(saved.downloadUrl, "https://releases.example/ZCode-4.0.1.dmg");
});

test("admin client packages api exposes update config", async () => {
  const saved = {
    latestVersion: "4.0.1",
    packageKey: "client-packages/ZCode-4.0.1.dmg",
    downloadUrl: "",
    platformPackageKeys: {},
    platformDownloadUrls: {},
  };
  const service = {
    async getClientUpdateConfig() {
      return saved;
    },
    async setClientUpdateConfig(input) {
      return { ...saved, ...input };
    },
  };
  const permissions = [];
  const auth = { session: { account: { id: "admin-1" }, ip: "127.0.0.1" } };

  const getResponse = createMockResponse();
  await handleAdminClientPackagesApi({
    request: { headers: {} },
    response: getResponse,
    method: "GET",
    segments: ["client-packages", "config"],
    context: { adminService: service },
    auth,
    requirePermission: (permission) => {
      permissions.push(permission);
      return true;
    },
  });
  assert.equal(getResponse.status, 200);
  assert.deepEqual(JSON.parse(getResponse.body).data.config, saved);

  const putResponse = createMockResponse();
  await handleAdminClientPackagesApi({
    request: createJsonRequest({ latestVersion: "4.0.2" }),
    response: putResponse,
    method: "PUT",
    segments: ["client-packages", "config"],
    context: { adminService: service },
    auth,
    requirePermission: (permission) => {
      permissions.push(permission);
      return true;
    },
  });
  assert.equal(putResponse.status, 200);
  assert.equal(JSON.parse(putResponse.body).data.config.latestVersion, "4.0.2");
  assert.deepEqual(permissions, ["client_packages.read", "client_packages.manage"]);
});

test("client configs handler reads admin update overrides", async () => {
  const response = createMockResponse();
  const handled = await handleClientApiRequest({
    request: { method: "GET", headers: {} },
    response,
    url: new URL(
      "http://127.0.0.1:4780/api/v1/client/configs?app_version=4.0.0&platform=darwin-arm64",
    ),
    context: {
      publicOrigin: "http://127.0.0.1:4780",
      env: {
        LOCAL_ACCOUNT_CLIENT_LATEST_VERSION: "4.0.0",
        LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY: "client-packages/env.dmg",
      },
      adminService: {
        async getDeploymentLinks() {
          return {};
        },
        async getClientUpdateConfig() {
          return {
            latestVersion: "4.0.1",
            packageKey: "client-packages/admin.dmg",
            downloadUrl: "",
            platformPackageKeys: {},
            platformDownloadUrls: {},
          };
        },
      },
    },
  });

  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body).data.configs.clientUpdate, {
    latestVersion: "4.0.1",
    downloadUrl: "http://127.0.0.1:4780/client-packages/admin.dmg",
  });
});

test("client packages page renders editable update config", () => {
  const clientUpdate = {
    latestVersion: "4.0.1",
    packageKey: "client-packages/ZCode-4.0.1.dmg",
    downloadUrl: "",
    platformPackageKeys: { DARWIN_ARM64: "client-packages/ZCode-4.0.1-arm64.dmg" },
    platformDownloadUrls: {},
  };
  const packages = [
    {
      objectKey: "client-packages/ZCode-4.0.1.dmg",
      fileName: "ZCode-4.0.1.dmg",
      size: 1024,
      updatedAt: "2026-11-29T00:00:00.000Z",
      url: "http://zcode.intranet/client-packages/ZCode-4.0.1.dmg",
    },
    {
      objectKey: "client-packages/ZCode-4.0.1-arm64.dmg",
      fileName: "ZCode-4.0.1-arm64.dmg",
      size: 2048,
      updatedAt: "2026-11-29T00:00:00.000Z",
      url: "http://zcode.intranet/client-packages/ZCode-4.0.1-arm64.dmg",
    },
  ];
  const html = renderClientPackagesPage({
    csrfToken: "csrf",
    adminName: "Admin",
    query: new URLSearchParams(),
    navCounts: null,
    packages,
    canManage: true,
    storageConfigured: true,
    latestVersion: "4.0.1",
    envEntries: [
      { name: "LOCAL_ACCOUNT_CLIENT_LATEST_VERSION", value: "4.0.0" },
      { name: "LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY", value: "client-packages/env.dmg" },
    ],
    clientUpdate,
    packageMaxBytes: 10 * 1024 * 1024,
  });
  assert.match(html, /action="\/admin\/client-packages\/config"/u);
  assert.match(html, /name="latestVersion" value="4\.0\.1"/u);
  assert.match(html, /<select class="select" id="client-update-package-key" name="packageKey"/u);
  assert.match(html, /data-client-package-row/u);
  assert.match(html, /data-client-package-menu/u);
  assert.match(html, /data-client-upload-open/u);
  assert.match(html, /data-client-config-form/u);
  assert.match(html, /client-platform-grid/u);
  assert.match(html, /value="client-packages\/ZCode-4\.0\.1\.dmg" selected/u);
  assert.match(html, /ZCode-4\.0\.1-arm64\.dmg · 2\.0 KB/u);
  assert.match(html, /name="packageKey_DARWIN_ARM64"/u);
  assert.match(html, /管理端覆盖/u);
  assert.doesNotMatch(html, /安装包已不存在/u);

  const missingHtml = renderClientPackagesPage({
    csrfToken: "csrf",
    adminName: "Admin",
    query: new URLSearchParams(),
    navCounts: null,
    packages: [],
    canManage: true,
    storageConfigured: true,
    latestVersion: "4.0.1",
    envEntries: [],
    clientUpdate,
    packageMaxBytes: 10 * 1024 * 1024,
  });
  assert.match(missingHtml, /配置引用的安装包已不存在/u);
  assert.match(missingHtml, /列表中不存在/u);

  const readonlyHtml = renderClientPackagesPage({
    csrfToken: "csrf",
    adminName: "Admin",
    query: new URLSearchParams(),
    navCounts: null,
    packages: [],
    canManage: false,
    storageConfigured: true,
    latestVersion: "4.0.1",
    envEntries: [],
    clientUpdate,
    packageMaxBytes: 10 * 1024 * 1024,
  });
  assert.doesNotMatch(readonlyHtml, /action="\/admin\/client-packages\/config"/u);
  assert.match(readonlyHtml, /client-packages\/ZCode-4\.0\.1\.dmg/u);
});

test("auto update config validates platform artifacts, release notes and version", () => {
  const normalized = normalizeClientUpdateConfig({
    latestVersion: " 4.2.0 ",
    releaseName: " ZCode 4.2.0 ",
    releaseNotes: "## 本次更新\n\n- 修复自动更新",
    releaseDate: "2026-11-29",
    autoUpdatePackageKeys: {
      DARWIN_ARM64: "ZCode-4.2.0-arm64-mac.zip",
      WIN32_X64: "ZCode-Setup-4.2.0.exe",
      linux_x64: "client-packages/ZCode-4.2.0.AppImage",
    },
  });
  assert.equal(normalized.releaseName, "ZCode 4.2.0");
  assert.equal(normalized.releaseDate, "2026-11-29T00:00:00.000Z");
  assert.deepEqual(normalized.autoUpdatePackageKeys, {
    DARWIN_ARM64: "client-packages/ZCode-4.2.0-arm64-mac.zip",
    WIN32_X64: "client-packages/ZCode-Setup-4.2.0.exe",
    LINUX_X64: "client-packages/ZCode-4.2.0.AppImage",
  });

  assert.throws(
    () =>
      normalizeClientUpdateConfig({
        latestVersion: "4.2.0",
        autoUpdatePackageKeys: { DARWIN_ARM64: "client-packages/ZCode-4.2.0-arm64.dmg" },
      }),
    /DARWIN_ARM64 的自动更新安装包必须是 \.zip 文件/u,
  );
  assert.throws(
    () =>
      normalizeClientUpdateConfig({
        latestVersion: "4.2.0",
        autoUpdatePackageKeys: { WIN32_X64: "client-packages/ZCode-4.2.0.msi" },
      }),
    /WIN32_X64 的自动更新安装包必须是 \.exe 文件/u,
  );
  assert.throws(
    () =>
      normalizeClientUpdateConfig({
        autoUpdatePackageKeys: { LINUX_X64: "client-packages/ZCode-4.2.0.AppImage" },
      }),
    /必须填写最新版本/u,
  );
  assert.throws(() => normalizeClientUpdateConfig({ releaseDate: "not-a-date" }), /更新日志日期/u);
  assert.throws(
    () => normalizeClientUpdateConfig({ releaseName: "a".repeat(201) }),
    /更新日志标题/u,
  );
  assert.throws(
    () => normalizeClientUpdateConfig({ releaseNotes: "a".repeat(64 * 1024 + 1) }),
    /64 KiB/u,
  );
  assert.throws(() => normalizeClientUpdateConfig({ releaseNotes: "a\u0000b" }), /NUL/u);
});

test("stored client update config drops invalid auto update fields", () => {
  assert.deepEqual(
    readStoredClientUpdateConfig({
      latestVersion: "4.2.0",
      releaseName: "x".repeat(500),
      releaseNotes: "y".repeat(64 * 1024 + 1),
      releaseDate: "invalid",
      autoUpdatePackageKeys: {
        DARWIN_ARM64: "client-packages/ZCode-4.2.0-arm64.dmg",
        WIN32_X64: "client-packages/ZCode-4.2.0.exe",
      },
    }),
    {
      latestVersion: "4.2.0",
      packageKey: "",
      downloadUrl: "",
      platformPackageKeys: {},
      platformDownloadUrls: {},
      releaseName: "x".repeat(200),
      releaseNotes: "",
      releaseDate: "",
      autoUpdatePackageKeys: {},
    },
  );
});

test("saving auto update packages computes sha512 metadata before audit", async () => {
  const packageKey = "client-packages/ZCode-4.2.0-arm64-mac.zip";
  const body = Buffer.from("zip-body");
  const metadata = new Map();
  const settings = {};
  const audits = [];
  const operations = createAdminClientUpdateOperations({
    adminStore: {
      async getSettings() {
        return settings;
      },
      async setSetting(key, value) {
        settings[key] = value;
        return value;
      },
      async getClientPackageMetadata(key) {
        return metadata.get(key) ?? null;
      },
      async upsertClientPackageMetadata(value) {
        metadata.set(value.objectKey, value);
      },
    },
    objectStorage: {
      async headObject(key) {
        return key === packageKey ? { size: body.length, etag: '"etag"' } : null;
      },
      async getObject(key) {
        if (key !== packageKey) {
          return null;
        }
        return { body: Readable.toWeb(Readable.from([body])) };
      },
    },
    audit: async (...args) => audits.push(args),
  });

  const saved = await operations.setClientUpdateConfig({
    latestVersion: "4.2.0",
    releaseNotes: "- 修复自动更新",
    autoUpdatePackageKeys: { DARWIN_ARM64: packageKey },
  });
  assert.deepEqual(saved.autoUpdatePackageKeys, { DARWIN_ARM64: packageKey });
  const cached = metadata.get(packageKey);
  assert.equal(cached.size, body.length);
  assert.equal(cached.sha512Base64, createHash("sha512").update(body).digest("base64"));
  assert.equal(audits[0][1], "client_update.config.update");
  assert.equal(audits[0][2].detail.releaseNotesLength, Buffer.byteLength("- 修复自动更新"));
  assert.deepEqual(audits[0][2].detail.autoUpdatePackageKeys, { DARWIN_ARM64: packageKey });
});

test("client packages page renders auto update release fields", () => {
  const html = renderClientPackagesPage({
    csrfToken: "csrf",
    adminName: "Admin",
    query: new URLSearchParams(),
    navCounts: null,
    packages: [],
    canManage: true,
    storageConfigured: true,
    latestVersion: "4.2.0",
    envEntries: [],
    clientUpdate: {
      latestVersion: "4.2.0",
      packageKey: "",
      downloadUrl: "",
      platformPackageKeys: {},
      platformDownloadUrls: {},
      releaseName: "ZCode 4.2.0",
      releaseNotes: "- 修复自动更新",
      releaseDate: "2026-11-29T00:00:00.000Z",
      autoUpdatePackageKeys: {
        DARWIN_ARM64: "client-packages/ZCode-4.2.0-arm64-mac.zip",
      },
    },
    packageMaxBytes: 10 * 1024 * 1024,
  });
  assert.match(html, /自动更新（electron-updater）/u);
  assert.match(html, /name="releaseName" value="ZCode 4\.2\.0"/u);
  assert.match(html, /name="releaseNotes"/u);
  assert.match(html, /name="releaseDate" value="2026-11-29T00:00:00\.000Z"/u);
  assert.match(html, /name="autoUpdatePackageKey_DARWIN_ARM64"/u);
  assert.match(html, /各平台自动更新安装包/u);
});
