import assert from "node:assert/strict";
import test from "node:test";
import { handleAdminClientPackagesApi } from "../local-account-service/admin-api-client-packages.mjs";
import { createAdminClientPackageOperations } from "../local-account-service/admin-client-packages-service.mjs";
import { renderClientPackagesPage } from "../local-account-service/admin-pages-client-packages.mjs";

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

function createMemoryObjectStorage() {
  const objects = new Map();
  return {
    objects,
    async listObjects(prefix) {
      return {
        items: [...objects.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, body]) => ({
            key,
            size: body.length,
            lastModified: "2026-11-29T00:00:00.000Z",
          })),
      };
    },
    async putObject(key, body) {
      objects.set(key, body);
    },
    async headObject(key) {
      const body = objects.get(key);
      return body ? { size: body.length, contentType: "application/octet-stream" } : null;
    },
    async deleteObject(key) {
      objects.delete(key);
    },
  };
}

test("admin client packages upload to object storage, list, render and delete", async () => {
  const objectStorage = createMemoryObjectStorage();
  const audits = [];
  const operations = createAdminClientPackageOperations({
    objectStorage,
    audit: async (...args) => audits.push(args),
  });

  const record = await operations.saveClientPackage(
    {
      objectKey: "client-packages/ZCode-4.2.0-arm64.dmg",
      fileName: "ZCode-4.2.0-arm64.dmg",
      contentType: "application/octet-stream",
      content: Buffer.from("dmg"),
    },
    { id: "admin-1" },
    "127.0.0.1",
  );
  assert.equal(record.objectKey, "client-packages/ZCode-4.2.0-arm64.dmg");
  assert.match(record.sha256, /^[a-f0-9]{64}$/u);
  assert.equal(objectStorage.objects.has(record.objectKey), true);
  assert.equal(audits.length, 1);

  const packages = await operations.listClientPackages();
  assert.equal(packages.length, 1);
  assert.equal(packages[0].fileName, "ZCode-4.2.0-arm64.dmg");

  await assert.rejects(
    operations.saveClientPackage(
      {
        objectKey: "client-packages/readme.txt",
        fileName: "readme.txt",
        content: Buffer.from("no"),
      },
      { id: "admin-1" },
      "127.0.0.1",
    ),
    /对象键无效/u,
  );

  const html = renderClientPackagesPage({
    csrfToken: "csrf",
    adminName: "Admin",
    query: new URLSearchParams(),
    navCounts: null,
    packages: [
      {
        ...packages[0],
        url: "http://zcode.intranet/client-packages/ZCode-4.2.0-arm64.dmg",
      },
    ],
    canManage: true,
    storageConfigured: true,
    latestVersion: "4.2.0",
    envEntries: [
      { name: "LOCAL_ACCOUNT_CLIENT_LATEST_VERSION", value: "4.2.0" },
      { name: "LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY", value: "client-packages/ZCode-latest" },
    ],
    packageMaxBytes: 10 * 1024 * 1024,
  });
  assert.match(html, /data-client-upload-open/u);
  assert.match(html, /data-client-config-form/u);
  assert.match(html, /client-packages\/ZCode-4\.2\.0-arm64\.dmg/u);
  assert.match(html, /LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY/u);

  await operations.deleteClientPackage(record.objectKey, { id: "admin-1" }, "127.0.0.1");
  assert.equal((await operations.listClientPackages()).length, 0);
  assert.equal(audits.length, 2);
  assert.equal(objectStorage.objects.has(record.objectKey), false);
});

test("admin client packages require object storage", async () => {
  const operations = createAdminClientPackageOperations({
    objectStorage: null,
    audit: async () => {},
  });
  assert.deepEqual(await operations.listClientPackages(), []);
  await assert.rejects(
    operations.saveClientPackage({ objectKey: "client-packages/a.dmg", content: Buffer.from("x") }),
    /对象存储未配置/u,
  );
  await assert.rejects(operations.deleteClientPackage("client-packages/a.dmg"), /对象存储未配置/u);
});

test("admin client packages api uploads and returns public url", async () => {
  const packages = [];
  const service = {
    async listClientPackages() {
      return packages;
    },
    async saveClientPackage({ objectKey, fileName, content }) {
      const record = { objectKey, fileName, size: content.length, sha256: "a".repeat(64) };
      packages.push(record);
      return record;
    },
    async deleteClientPackage() {
      return { deleted: true };
    },
  };
  const request = {
    headers: {
      "content-type": "application/octet-stream",
      "x-file-name": encodeURIComponent("ZCode-4.2.0-arm64.dmg"),
      "x-object-key": encodeURIComponent("client-packages/ZCode-4.2.0-arm64.dmg"),
    },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from("dmg");
    },
  };
  const response = createMockResponse();
  const handled = await handleAdminClientPackagesApi({
    request,
    response,
    method: "PUT",
    segments: ["client-packages"],
    context: { adminService: service, publicOrigin: () => "http://zcode.intranet" },
    auth: { session: { account: { id: "admin-1" }, ip: "127.0.0.1" } },
    requirePermission: () => true,
  });
  assert.equal(handled, true);
  assert.equal(response.status, 201);
  const payload = JSON.parse(response.body);
  assert.equal(
    payload.data.package.url,
    "http://zcode.intranet/client-packages/ZCode-4.2.0-arm64.dmg",
  );
  assert.equal(payload.data.package.size, 3);
});
