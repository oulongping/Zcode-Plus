import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import YAML from "yaml";
import {
  buildClientUpdateFeedYaml,
  handleClientUpdateFeedRequest,
  parseClientUpdateFeedPath,
} from "../local-account-service/client-update-feed.mjs";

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
      this.body = body === undefined ? "" : String(body);
    },
  };
}

function createObjectStorage(objects) {
  return {
    async headObject(key) {
      const body = objects.get(key);
      return body ? { size: body.length, etag: `"etag-${body.length}"` } : null;
    },
    async getObject(key) {
      const body = objects.get(key);
      if (!body) {
        return null;
      }
      return { body: Readable.toWeb(Readable.from([body])) };
    },
  };
}

function createAdminStore(objects) {
  const settings = {
    client_update: {
      latestVersion: "4.2.0",
      releaseName: "ZCode 4.2.0",
      releaseNotes: "## 本次更新\n\n- 修复自动更新",
      releaseDate: "2026-11-29T00:00:00.000Z",
      autoUpdatePackageKeys: {
        DARWIN_ARM64: "client-packages/ZCode-4.2.0-arm64-mac.zip",
      },
    },
  };
  const metadata = new Map();
  return {
    async getSettings() {
      return settings;
    },
    async getClientUpdateConfig() {
      return settings.client_update;
    },
    async getClientPackageMetadata(key) {
      return metadata.get(key) ?? null;
    },
    async upsertClientPackageMetadata(value) {
      metadata.set(value.objectKey, value);
      return value;
    },
    async deleteClientPackageMetadata(key) {
      metadata.delete(key);
    },
  };
}

function createContext({ objects, adminStore, origin = "http://zcode.intranet" }) {
  const objectStorage = objects ? createObjectStorage(objects) : null;
  return {
    env: {},
    objectStorage,
    adminStore,
    publicOrigin: () => origin,
    adminService: {
      async getClientUpdateConfig() {
        return adminStore ? adminStore.getClientUpdateConfig() : null;
      },
    },
  };
}

test("client update feed path only accepts electron-updater channel files", () => {
  assert.deepEqual(parseClientUpdateFeedPath("/client-updates/darwin-arm64/latest-mac.yml"), {
    platformKey: "darwin-arm64",
    suffix: "DARWIN_ARM64",
    channelFile: "latest-mac.yml",
  });
  assert.deepEqual(parseClientUpdateFeedPath("/client-updates/win32-x64/latest.yml"), {
    platformKey: "win32-x64",
    suffix: "WIN32_X64",
    channelFile: "latest.yml",
  });
  assert.equal(
    parseClientUpdateFeedPath("/client-updates/linux-arm64/latest-linux-arm64.yml")?.suffix,
    "LINUX_ARM64",
  );
  assert.equal(parseClientUpdateFeedPath("/client-updates/darwin-arm64/latest.yml"), null);
  assert.equal(parseClientUpdateFeedPath("/client-updates/linux-x64/latest-mac.yml"), null);
  assert.equal(parseClientUpdateFeedPath("/client-updates/freebsd-x64/latest.yml"), null);
  assert.equal(parseClientUpdateFeedPath("/client-packages/a.dmg"), null);
});

test("client update feed yaml carries version, sha512, size and release notes", () => {
  const yaml = buildClientUpdateFeedYaml({
    config: {
      latestVersion: "4.2.0",
      releaseName: " ZCode 4.2.0 ",
      releaseNotes: " - 修复自动更新 ",
      releaseDate: "2026-11-29T00:00:00.000Z",
    },
    objectKey: "client-packages/ZCode-4.2.0-arm64-mac.zip",
    metadata: { size: 5, sha512Base64: "c2hhNTEy" },
    origin: "http://zcode.intranet",
  });
  assert.deepEqual(YAML.parse(yaml), {
    version: "4.2.0",
    files: [
      {
        url: "http://zcode.intranet/client-packages/ZCode-4.2.0-arm64-mac.zip",
        sha512: "c2hhNTEy",
        size: 5,
      },
    ],
    path: "http://zcode.intranet/client-packages/ZCode-4.2.0-arm64-mac.zip",
    sha512: "c2hhNTEy",
    size: 5,
    releaseDate: "2026-11-29T00:00:00.000Z",
    releaseName: "ZCode 4.2.0",
    releaseNotes: "- 修复自动更新",
  });
});

test("client update feed serves yaml for configured platform and hashes the object", async () => {
  const packageKey = "client-packages/ZCode-4.2.0-arm64-mac.zip";
  const body = Buffer.from("zip-body");
  const objects = new Map([[packageKey, body]]);
  const adminStore = createAdminStore(objects);
  const context = createContext({ objects, adminStore });

  const response = createMockResponse();
  const handled = await handleClientUpdateFeedRequest({
    request: { method: "GET", headers: {} },
    response,
    url: new URL("http://zcode.intranet/client-updates/darwin-arm64/latest-mac.yml"),
    context,
  });
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.match(response.headers["content-type"], /text\/yaml/u);
  assert.equal(response.headers["cache-control"], "no-store");
  const parsed = YAML.parse(response.body);
  assert.equal(parsed.version, "4.2.0");
  assert.equal(parsed.files[0].url, `http://zcode.intranet/${packageKey}`);
  assert.equal(parsed.files[0].size, body.length);
  assert.equal(parsed.files[0].sha512, createHash("sha512").update(body).digest("base64"));
  assert.equal(parsed.releaseNotes, "## 本次更新\n\n- 修复自动更新");

  // 第二次请求复用已缓存的元数据，不再读取对象内容。
  const cachedResponse = createMockResponse();
  await handleClientUpdateFeedRequest({
    request: { method: "HEAD", headers: {} },
    response: cachedResponse,
    url: new URL("http://zcode.intranet/client-updates/darwin-arm64/latest-mac.yml"),
    context,
  });
  assert.equal(cachedResponse.status, 200);
  assert.equal(cachedResponse.body, "");
});

test("client update feed reports 404 for unconfigured platform and 503 without storage", async () => {
  const objects = new Map([["client-packages/win.exe", Buffer.from("exe")]]);
  const adminStore = createAdminStore(objects);

  const unconfigured = createMockResponse();
  await handleClientUpdateFeedRequest({
    request: { method: "GET" },
    response: unconfigured,
    url: new URL("http://zcode.intranet/client-updates/win32-x64/latest.yml"),
    context: createContext({ objects, adminStore }),
  });
  assert.equal(unconfigured.status, 404);

  const noStorage = createMockResponse();
  await handleClientUpdateFeedRequest({
    request: { method: "GET" },
    response: noStorage,
    url: new URL("http://zcode.intranet/client-updates/darwin-arm64/latest-mac.yml"),
    context: createContext({ objects: null, adminStore }),
  });
  assert.equal(noStorage.status, 503);

  const missingObject = createMockResponse();
  await handleClientUpdateFeedRequest({
    request: { method: "GET" },
    response: missingObject,
    url: new URL("http://zcode.intranet/client-updates/darwin-arm64/latest-mac.yml"),
    context: createContext({ objects: new Map(), adminStore }),
  });
  assert.equal(missingObject.status, 503);

  const invalidPath = createMockResponse();
  await handleClientUpdateFeedRequest({
    request: { method: "GET" },
    response: invalidPath,
    url: new URL("http://zcode.intranet/client-updates/darwin-arm64/latest.yml"),
    context: createContext({ objects, adminStore }),
  });
  assert.equal(invalidPath.status, 404);

  const handledOtherPath = await handleClientUpdateFeedRequest({
    request: { method: "GET" },
    response: createMockResponse(),
    url: new URL("http://zcode.intranet/client-packages/a.dmg"),
    context: createContext({ objects, adminStore }),
  });
  assert.equal(handledOtherPath, false);
});

test("client update feed rejects non-read methods", async () => {
  const response = createMockResponse();
  const handled = await handleClientUpdateFeedRequest({
    request: { method: "POST" },
    response,
    url: new URL("http://zcode.intranet/client-updates/darwin-arm64/latest-mac.yml"),
    context: createContext({
      objects: new Map([["client-packages/ZCode-4.2.0-arm64-mac.zip", Buffer.from("z")]]),
      adminStore: createAdminStore(new Map()),
    }),
  });
  assert.equal(handled, true);
  assert.equal(response.status, 405);
});
