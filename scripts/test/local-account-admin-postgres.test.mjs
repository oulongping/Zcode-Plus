/* eslint-disable max-lines -- 管理端 PostgreSQL 集成测试共用同一套建库/启动服务夹具，拆分会重复整段准备与清理。 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { startLocalAccountService } from "../dev-local-account-service.mjs";
import { createPostgresAccountStore } from "../local-account-service/db.mjs";
import { createPostgresAdminStore } from "../local-account-service/admin-store.mjs";
import { createPostgresModelConfigStore } from "../local-account-service/model-config-store.mjs";
import { createPostgresUsageStore } from "../local-account-service/usage-store.mjs";
import { createLocalAccountToken } from "../local-account-service/tokens.mjs";

const { Pool } = pg;
const databaseUrl = process.env.LOCAL_ACCOUNT_TEST_DATABASE_URL;
const postgresTest = databaseUrl ? test : test.skip;

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function jsonReply(response, payload) {
  response.writeHead(200, { "content-type": "application/json", "x-request-id": "upstream-1" });
  response.end(JSON.stringify(payload));
}

async function startFakeUpstream() {
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== "Bearer test-upstream-key") {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "bad key" } }));
      return;
    }
    if (request.method === "GET" && request.url.endsWith("/models/test-model/occupancy")) {
      jsonReply(response, [
        {
          routeId: "route-1",
          routeName: "route-1",
          model: "test-model",
          maxConcurrent: 10,
          active: 3,
          queued: 1,
          activePercent: 30,
          activePlusQueuedPercent: 40,
        },
      ]);
      return;
    }
    const body = JSON.parse((await readRequestBody(request)) || "{}");
    if (request.url.endsWith("/chat/completions")) {
      if (body.stream === true) {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "x-request-id": "upstream-stream-1",
        });
        response.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "hello " } }] })}\n\n`,
        );
        response.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "world" } }] })}\n\n`,
        );
        response.write(
          `data: ${JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 },
          })}\n\n`,
        );
        response.write("data: [DONE]\n\n");
        response.end();
        return;
      }
      jsonReply(response, {
        id: "chatcmpl-test",
        choices: [{ index: 0, message: { role: "assistant", content: "hello" } }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      });
      return;
    }
    if (request.url.endsWith("/responses")) {
      if (body.stream === true) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: "response.output_text.delta",
            delta: "hi",
          })}\n\n`,
        );
        response.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: { usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } },
          })}\n\n`,
        );
        response.end();
        return;
      }
      jsonReply(response, {
        id: "resp-test",
        output_text: "hi",
        usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
      });
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "not found" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port };
}

postgresTest("admin backend manages users, config pushes, gateway and usage", async () => {
  const suffix = randomBytes(4).toString("hex");
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const accountStore = createPostgresAccountStore({ pool });
  const adminStore = createPostgresAdminStore({ pool });
  const modelConfigStore = createPostgresModelConfigStore({ pool });
  const usageStore = createPostgresUsageStore({ pool });
  const certDir = mkdtempSync(join(tmpdir(), "zcode-admin-test-"));
  const upstream = await startFakeUpstream();
  let service = null;
  const adminUsername = `admin-${suffix}`;
  const userName = `user-${suffix}`;
  const adminPassword = "admin-test-password-1";
  const userPassword = "user-test-password-1";
  const providerId = `provider-${suffix}`;
  const orgName = `org-${suffix}`;
  const formProviderId = `form-provider-${suffix}`;
  const formConfigName = `form-config-${suffix}`;
  const configName = `config-${suffix}`;

  try {
    await accountStore.ensureSchema();
    const adminAccount = await accountStore.createAccount({
      username: adminUsername,
      displayName: "Admin Test",
      password: adminPassword,
    });
    await adminStore.setUserRoles(adminAccount.id, ["role-admin"]);

    service = await startLocalAccountService({
      accountStore,
      adminStore,
      modelConfigStore,
      usageStore,
      apiPort: 0,
      authorizePort: 0,
      adminPort: 0,
      authorizeProtocol: "http",
      adminProtocol: "http",
      certDir,
      secretKeyDir: certDir,
      allowRegistration: false,
    });
    assert.ok(service.adminOrigin);

    const loginResponse = await fetch(`${service.adminOrigin}/admin/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: adminUsername, password: adminPassword }),
    });
    assert.equal(loginResponse.status, 200);
    const loginBody = await loginResponse.json();
    assert.equal(loginBody.ok, true);
    const cookie = loginResponse.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ");
    const csrf = loginBody.data.csrfToken;

    // 管理页与静态资源必须能在登录态下正常渲染；页面外壳由服务端输出，交互由 admin.js 增强。
    const pagePaths = [
      "/admin",
      "/admin/users",
      "/admin/roles",
      "/admin/organizations",
      "/admin/model-configs",
      "/admin/usage",
      "/admin/clients",
      "/admin/feedback",
      "/admin/plugin-marketplace",
      "/admin/audit",
      "/admin/settings",
    ];
    for (const path of pagePaths) {
      const response = await fetch(`${service.adminOrigin}${path}`, { headers: { cookie } });
      assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
      const html = await response.text();
      assert.match(html, /Zcode-Plus 管理/, path);
      assert.match(html, /\/admin\/assets\/admin\.css/, path);
    }
    const loginPage = await fetch(`${service.adminOrigin}/admin/login`);
    assert.equal(loginPage.status, 200);
    assert.match(await loginPage.text(), /管理员登录/);
    const configPage = await fetch(`${service.adminOrigin}/admin/model-configs`, {
      headers: { cookie },
    });
    const configPageHtml = await configPage.text();
    assert.match(configPageHtml, /name="upstream_api_key"/u);
    assert.match(configPageHtml, /new-config-api-key/u);
    // 模型配置列表页：v3 密表改版后应为迷你统计条 + 全宽密表，不再有 config-layout 左右分栏。
    assert.match(configPageHtml, /mini-stats/u);
    assert.match(configPageHtml, /lt-table/u);
    assert.doesNotMatch(configPageHtml, /config-layout/u);
    assert.match(configPageHtml, /data-config-search/u);
    const scriptAsset = await fetch(`${service.adminOrigin}/admin/assets/admin.js`);
    assert.equal(scriptAsset.status, 200);
    assert.match(scriptAsset.headers.get("content-security-policy") ?? "", /script-src 'self'/);

    const adminFetch = async (path, method = "GET", body, headers = {}) => {
      const response = await fetch(`${service.adminOrigin}${path}`, {
        method,
        headers: {
          cookie,
          "x-csrf-token": csrf,
          ...(body ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() };
    };

    const me = await adminFetch("/admin/api/me");
    assert.equal(me.status, 200);
    assert.ok(me.body.data.permissions.includes("user.create"));

    // 回归：管理端保存的更新配置必须被客户端 /api/v1/client/configs 立即读取。
    const savedClientUpdate = await adminFetch("/admin/api/client-packages/config", "PUT", {
      latestVersion: "4.0.1",
      packageKey: "",
      downloadUrl: "https://releases.example/ZCode-4.0.1.dmg",
      platformPackageKeys: {},
      platformDownloadUrls: {},
    });
    assert.equal(savedClientUpdate.status, 200);
    const clientConfigs = await fetch(
      `${service.apiOrigin}/api/v1/client/configs?app_version=4.0.0&platform=darwin-arm64`,
    ).then((response) => response.json());
    assert.deepEqual(clientConfigs.data.configs.clientUpdate, {
      latestVersion: "4.0.1",
      downloadUrl: "https://releases.example/ZCode-4.0.1.dmg",
    });

    // 新建配置表单可同时保存上游 Key，Key 只以密文与摘要形式落库。
    const formResponse = await fetch(`${service.adminOrigin}/admin/model-configs`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        _csrf: csrf,
        name: formConfigName,
        provider_id: formProviderId,
        provider_display_name: "Form Provider",
        upstream_base_url: "http://127.0.0.1:9/v1",
        model_id: "form-model",
        model_display_name: "Form Model",
        context_window: "64000",
        max_output_tokens: "4096",
        model_api_type: "openai-chat-completions",
        upstream_api_key: "form-upstream-secret-1234",
      }),
    });
    assert.equal(formResponse.status, 303);
    const formLocation = formResponse.headers.get("location") ?? "";
    assert.match(formLocation, /\/admin\/model-configs\?config=/u);
    const formConfigId = new URL(formLocation, service.adminOrigin).searchParams.get("config");
    assert.ok(formConfigId);
    const formSecrets = await service.modelConfigStore.listProviderSecrets();
    assert.ok(formSecrets.some((secret) => secret.providerId === formProviderId));

    const missingCsrf = await fetch(`${service.adminOrigin}/admin/api/organizations`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: orgName }),
    });
    assert.equal(missingCsrf.status, 403);

    const createdUser = await adminFetch("/admin/api/users", "POST", {
      username: userName,
      displayName: "User Test",
      email: `${userName}@example.com`,
      password: userPassword,
      roleIds: ["role-user"],
    });
    assert.equal(createdUser.status, 201);
    const userId = createdUser.body.data.user.id;
    assert.equal(createdUser.body.data.user.roles[0].roleKey, "user");

    const organization = await adminFetch("/admin/api/organizations", "POST", {
      name: orgName,
      description: "test",
    });
    assert.equal(organization.status, 201);
    const organizationId = organization.body.data.organization.id;
    const members = await adminFetch(`/admin/api/organizations/${organizationId}/members`, "PUT", {
      members: [{ accountId: userId, isPrimary: true }],
    });
    assert.equal(members.status, 200);
    const userDetail = await adminFetch(`/admin/api/users/${userId}`);
    assert.equal(userDetail.status, 200);
    assert.equal(userDetail.body.data.user.organizations[0].isPrimary, true);

    // v3 密表改版：各列表页有迷你统计条；configs 抽屉/详情路由按用户页模式工作。
    const fetchPage = async (path) => {
      const pageResponse = await fetch(`${service.adminOrigin}${path}`, { headers: { cookie } });
      assert.equal(pageResponse.status, 200, `${path} 应返回 200`);
      return pageResponse.text();
    };
    const usersPageHtml = await fetchPage("/admin/users");
    assert.match(usersPageHtml, /new-user-dialog/u);
    assert.match(usersPageHtml, /data-user-drawer/u);
    assert.match(usersPageHtml, /7 天 Token/u);
    assert.match(usersPageHtml, /mini-stats/u);
    assert.match(usersPageHtml, /账号总数/u);
    assert.match(usersPageHtml, /今日 Token/u);
    const drawerHtml = await fetchPage(`/admin/users/${userId}/drawer`);
    assert.match(drawerHtml, /data-drawer-template/u);
    assert.match(drawerHtml, new RegExp(userName, "u"));
    const exportResponse = await fetch(`${service.adminOrigin}/admin/users/export`, {
      headers: { cookie },
    });
    assert.equal(exportResponse.status, 200);
    assert.match(exportResponse.headers.get("content-type") ?? "", /text\/csv/u);
    assert.match(await exportResponse.text(), new RegExp(userName, "u"));
    const organizationsPageHtml = await fetchPage(`/admin/organizations?org=${organizationId}`);
    assert.match(organizationsPageHtml, /组织树/u);
    assert.match(organizationsPageHtml, new RegExp(orgName, "u"));
    assert.match(organizationsPageHtml, /add-org-member-dialog/u);
    assert.match(organizationsPageHtml, /mini-stats/u);
    assert.match(organizationsPageHtml, /已推送配置/u);
    const rolesPageHtml = await fetchPage("/admin/roles?role=role-user&tab=members");
    assert.match(rolesPageHtml, /分配成员/u);
    assert.match(rolesPageHtml, new RegExp(userName, "u"));
    assert.match(rolesPageHtml, /mini-stats/u);
    assert.match(rolesPageHtml, /最高配额用量/u);
    const clientsPageHtml = await fetchPage("/admin/clients");
    assert.match(clientsPageHtml, /mini-stats/u);
    assert.doesNotMatch(clientsPageHtml, /stat-grid/u);
    // configs 抽屉：片段含编辑器与 CSRF；404 回退、选中行与独立详情页都可达。
    const configDrawerHtml = await fetchPage(`/admin/model-configs/${formConfigId}/drawer`);
    assert.match(configDrawerHtml, /data-drawer-template/u);
    assert.match(configDrawerHtml, /model-config-editor/u);
    assert.match(configDrawerHtml, /data-config-save/u);
    assert.match(configDrawerHtml, /name="_csrf"/u);
    const missingConfigDrawer = await fetch(
      `${service.adminOrigin}/admin/model-configs/no-such-config/drawer`,
      { headers: { cookie } },
    );
    assert.equal(missingConfigDrawer.status, 404);
    const configListAfterCreateHtml = await fetchPage(
      `/admin/model-configs?config=${encodeURIComponent(formConfigId)}`,
    );
    assert.match(configListAfterCreateHtml, /data-config-drawer/u);
    assert.match(configListAfterCreateHtml, /class="clickable selected"/u);
    const configDetailPageHtml = await fetchPage(`/admin/model-configs/${formConfigId}`);
    assert.match(configDetailPageHtml, /detail-card/u);
    assert.match(configDetailPageHtml, /返回配置/u);

    const actor = { id: adminAccount.id, username: adminUsername };
    const orgWithAdmin = await service.adminService.addOrganizationMembers(
      organizationId,
      [adminAccount.id],
      actor,
      "127.0.0.1",
    );
    assert.equal(orgWithAdmin.members.length, 2);
    const primaryForAdmin = await service.adminService.setPrimaryOrganization(
      organizationId,
      adminAccount.id,
      actor,
      "127.0.0.1",
    );
    assert.equal(
      primaryForAdmin.members.find((member) => member.accountId === adminAccount.id)?.isPrimary,
      true,
    );
    const afterRemove = await service.adminService.removeOrganizationMember(
      organizationId,
      adminAccount.id,
      actor,
      "127.0.0.1",
    );
    assert.equal(afterRemove.members.length, 1);
    await service.adminService.setPrimaryOrganization(organizationId, userId, actor, "127.0.0.1");
    const afterRoleRemove = await service.adminService.removeRoleMember(
      "role-user",
      userId,
      actor,
      "127.0.0.1",
    );
    assert.equal(afterRoleRemove.roles.length, 0);
    await service.adminService.updateUser(userId, { roleIds: ["role-user"] }, actor, "127.0.0.1");

    const configJson = {
      schemaVersion: 1,
      defaults: { providerId, modelId: "test-model" },
      providers: [
        {
          providerId,
          displayName: "Test Provider",
          kind: "openai-compatible",
          upstreamBaseUrl: `http://127.0.0.1:${upstream.port}/v1`,
          models: [{ modelId: "test-model", displayName: "Test Model" }],
          queueOccupancy: { enabled: true, timeoutMs: 1500 },
          enabled: true,
          locked: true,
        },
      ],
      features: {},
    };
    const createdConfig = await adminFetch("/admin/api/model-configs", "POST", {
      name: configName,
      config: configJson,
    });
    assert.equal(createdConfig.status, 201);
    const configId = createdConfig.body.data.config.id;
    assert.equal(
      (await adminFetch(`/admin/api/model-configs/${configId}/publish`, "POST", {})).status,
      200,
    );
    assert.equal(
      (
        await adminFetch(`/admin/api/model-configs/${configId}/secrets/${providerId}`, "PUT", {
          secret: "test-upstream-key",
        })
      ).status,
      200,
    );
    const assignment = await adminFetch(
      `/admin/api/model-configs/${configId}/assignments`,
      "POST",
      {
        targetType: "role",
        targetId: "role-user",
      },
    );
    assert.equal(assignment.status, 201);

    const jwt = createLocalAccountToken({
      userId: `local-${userId}`,
      name: "User Test",
      typ: "zcode",
      tokenVersion: 0,
    });
    const clientConfigResponse = await fetch(`${service.apiOrigin}/api/v1/client/config`, {
      headers: { authorization: `Bearer ${jwt}` },
    });
    assert.equal(clientConfigResponse.status, 200);
    const clientConfig = await clientConfigResponse.json();
    assert.equal(clientConfig.data.config.revision, 1);
    assert.equal(clientConfig.data.config.providers[0].baseUrl, `${service.apiOrigin}/gateway/v1`);
    assert.deepEqual(clientConfig.data.config.providers[0].queueOccupancy, {
      enabled: true,
      path: "models/{model}/occupancy",
      timeoutMs: 1500,
    });
    assert.equal(JSON.stringify(clientConfig).includes("upstreamBaseUrl"), false);
    const etag = clientConfig.data.etag;
    const notModified = await fetch(`${service.apiOrigin}/api/v1/client/config`, {
      headers: { authorization: `Bearer ${jwt}`, "if-none-match": etag },
    });
    assert.equal(notModified.status, 304);

    // 客户端认证请求会按 X-Device-Mid + 账号记录在线状态；状态按最近请求时间动态计算。
    const deviceId = `device-${suffix}`;
    const deviceHeaders = {
      authorization: `Bearer ${jwt}`,
      "x-device-mid": deviceId,
      "x-platform": "darwin-arm64",
      "x-zcode-app-version": "4.0.0-test",
      "x-os-version": "Darwin Kernel Version 24.6.0: Wed Aug 7 15:00:00 PDT 2024; root:xnu-1",
      "x-client-language": "zh-CN",
      "x-client-timezone": "Asia/Shanghai",
    };
    const devicePoll = await fetch(`${service.apiOrigin}/api/v1/client/config`, {
      headers: deviceHeaders,
    });
    assert.equal(devicePoll.status, 200);
    const clientsApi = await adminFetch(`/admin/api/clients?account_id=${userId}`);
    assert.equal(clientsApi.status, 200);
    const deviceRow = clientsApi.body.data.devices.find((item) => item.deviceId === deviceId);
    assert.ok(deviceRow, "设备应出现在客户端列表");
    assert.equal(deviceRow.status, "active");
    assert.equal(deviceRow.platform, "darwin-arm64");
    assert.equal(deviceRow.appVersion, "4.0.0-test");
    assert.ok(deviceRow.ip, "应记录客户端来源 IP");
    assert.equal(clientsApi.body.data.summary.active >= 1, true);
    const clientsPage = await fetch(`${service.adminOrigin}/admin/clients`, {
      headers: { cookie },
    });
    assert.equal(clientsPage.status, 200);
    const clientsHtml = await clientsPage.text();
    assert.match(clientsHtml, /设备列表/u);
    assert.match(clientsHtml, /darwin-arm64/u);
    assert.match(clientsHtml, /4\.0\.0-test/u);
    assert.match(clientsHtml, /macOS \(Darwin 24\.6\.0\)/u);
    assert.match(clientsHtml, /活跃/u);

    const meResponse = await fetch(`${service.apiOrigin}/api/v1/me`, {
      headers: { authorization: `Bearer ${jwt}` },
    });
    const meBody = await meResponse.json();
    assert.equal(meBody.data.organizations[0].name, orgName);
    assert.equal(meBody.data.roles[0].roleKey, "user");
    assert.equal(meBody.data.deployment.origin, service.apiOrigin);
    assert.equal(meBody.data.deployment.registration_enabled, false);
    assert.equal(meBody.data.deployment.registration_url, `${service.apiOrigin}/register`);

    const gatewayTokenResponse = await fetch(`${service.apiOrigin}/api/v1/gateway/token`, {
      method: "POST",
      headers: { authorization: `Bearer ${jwt}` },
    });
    const gatewayToken = (await gatewayTokenResponse.json()).data.token;
    const gatewayHeaders = {
      authorization: `Bearer ${gatewayToken}`,
      "content-type": "application/json",
    };

    const modelsResponse = await fetch(`${service.apiOrigin}/gateway/v1/models`, {
      headers: gatewayHeaders,
    });
    const models = await modelsResponse.json();
    assert.deepEqual(
      models.data.map((model) => model.id),
      [`${providerId}/test-model`],
    );

    const occupancyResponse = await fetch(
      `${service.apiOrigin}/gateway/v1/models/test-model/occupancy`,
      { headers: gatewayHeaders },
    );
    assert.equal(occupancyResponse.status, 200);
    const occupancyRoutes = await occupancyResponse.json();
    assert.equal(occupancyRoutes[0].routeId, "route-1");
    assert.equal(occupancyRoutes[0].queued, 1);

    const chatResponse = await fetch(`${service.apiOrigin}/gateway/v1/chat/completions`, {
      method: "POST",
      headers: gatewayHeaders,
      body: JSON.stringify({
        model: "test-model",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    assert.equal(chatResponse.status, 200, await chatResponse.clone().text());
    const chatBody = await chatResponse.json();
    assert.equal(chatBody.usage.total_tokens, 18);

    const chatStream = await fetch(`${service.apiOrigin}/gateway/v1/chat/completions`, {
      method: "POST",
      headers: gatewayHeaders,
      body: JSON.stringify({
        model: "test-model",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    const chatStreamText = await chatStream.text();
    assert.equal(chatStream.status, 200);
    assert.match(chatStreamText, /hello/u);
    assert.match(chatStreamText, /\[DONE\]/u);

    const responsesStream = await fetch(`${service.apiOrigin}/gateway/v1/responses`, {
      method: "POST",
      headers: gatewayHeaders,
      body: JSON.stringify({ model: "test-model", stream: true, input: "hi" }),
    });
    const responsesText = await responsesStream.text();
    assert.equal(responsesStream.status, 200);
    assert.match(responsesText, /response.completed/u);

    const denied = await fetch(`${service.apiOrigin}/gateway/v1/chat/completions`, {
      method: "POST",
      headers: gatewayHeaders,
      body: JSON.stringify({ model: "unknown-model", messages: [] }),
    });
    assert.equal(denied.status, 403);

    const usageSummary = await adminFetch(
      `/admin/api/usage/summary?account_id=${userId}&source=gateway`,
    );
    assert.equal(usageSummary.status, 200);
    assert.equal(usageSummary.body.data.requests, 3);
    assert.equal(usageSummary.body.data.totalTokens, 54);

    // 客户端上报与网关用量必须分开统计：写入一条 source=client 的事件后，
    // 按来源筛选仍只返回各自口径，页面同时展示两来源构成。
    await usageStore.recordUsageEvents([
      {
        accountId: userId,
        sessionId: "client-session-1",
        source: "client",
        providerId: "personal",
        modelId: "personal/model-x",
        inputTokens: 7,
        outputTokens: 3,
        toolCalls: 1,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        idempotencyKey: `agent:test-${suffix}`,
      },
    ]);
    const clientSummary = await adminFetch(
      `/admin/api/usage/summary?account_id=${userId}&source=client`,
    );
    assert.equal(clientSummary.status, 200);
    assert.equal(clientSummary.body.data.requests, 1);
    assert.equal(clientSummary.body.data.totalTokens, 10);

    // 只有今天产生用量时，概览趋势图也应补齐 7 天日期轴并渲染折线，而不是显示“数据还不够”。
    const dashboardResponse = await fetch(`${service.adminOrigin}/admin`, {
      headers: { cookie },
    });
    assert.equal(dashboardResponse.status, 200);
    const dashboardHtml = await dashboardResponse.text();
    assert.match(dashboardHtml, /近 7 天用量/u);
    assert.match(dashboardHtml, /chart-svg/u);
    assert.doesNotMatch(dashboardHtml, /数据还不够/u);
    assert.match(dashboardHtml, /数据更新/u);
    assert.match(dashboardHtml, /覆盖 \d+ 个用户/u);
    // 概览今日请求/Token 卡片在数值下展示来源拆分，不把网关与客户端混成一个数。
    assert.match(dashboardHtml, /stat-breakdown">网关 [^<]+ · 客户端 [^<]+/u);

    const usageResponse = await fetch(`${service.adminOrigin}/admin/usage`, {
      headers: { cookie },
    });
    assert.equal(usageResponse.status, 200);
    const usageHtml = await usageResponse.text();
    assert.match(usageHtml, /用量趋势/u);
    assert.match(usageHtml, /估算占比/u);
    assert.match(usageHtml, /配额使用/u);
    assert.match(usageHtml, /最近明细/u);
    assert.match(usageHtml, /chart-bars/u);
    assert.match(usageHtml, /今天/u);
    assert.match(usageHtml, /7 天/u);
    assert.match(usageHtml, /30 天/u);
    assert.match(usageHtml, /全部来源/u);
    // 按用户过滤后来源构成可精确断言：网关 3 请求/54 token，客户端 1 请求/10 token。
    const splitUsageResponse = await fetch(
      `${service.adminOrigin}/admin/usage?account_id=${userId}`,
      { headers: { cookie } },
    );
    assert.equal(splitUsageResponse.status, 200);
    const splitUsageHtml = await splitUsageResponse.text();
    assert.match(splitUsageHtml, /来源构成/u);
    assert.match(splitUsageHtml, /source-split/u);
    assert.match(splitUsageHtml, /54 token/u);
    assert.match(splitUsageHtml, /10 token · 1 请求/u);
    const requestsUsage = await fetch(`${service.adminOrigin}/admin/usage?metric=requests`, {
      headers: { cookie },
    });
    assert.equal(requestsUsage.status, 200);

    // 设备封禁：客户端 API 与网关（带 X-Device-Mid 的请求）都应拒绝，解禁后恢复。
    const devicePath = encodeURIComponent(deviceId);
    const blockResponse = await adminFetch(`/admin/api/clients/${devicePath}/block`, "POST", {
      reason: "集成测试",
    });
    assert.equal(blockResponse.status, 200);
    const blockedPoll = await fetch(`${service.apiOrigin}/api/v1/client/config`, {
      headers: deviceHeaders,
    });
    assert.equal(blockedPoll.status, 403);
    assert.equal((await blockedPoll.json()).msg, "device_blocked");
    const blockedGateway = await fetch(`${service.apiOrigin}/gateway/v1/models`, {
      headers: { ...gatewayHeaders, "x-device-mid": deviceId },
    });
    assert.equal(blockedGateway.status, 403);
    const blockedList = await adminFetch(`/admin/api/clients?account_id=${userId}`);
    assert.equal(
      blockedList.body.data.devices.find((item) => item.deviceId === deviceId)?.status,
      "blocked",
    );

    const unblockResponse = await adminFetch(
      `/admin/api/clients/${devicePath}/unblock`,
      "POST",
      {},
    );
    assert.equal(unblockResponse.status, 200);
    const unblockedPoll = await fetch(`${service.apiOrigin}/api/v1/client/config`, {
      headers: deviceHeaders,
    });
    assert.equal(unblockedPoll.status, 200);

    const removeResponse = await adminFetch(`/admin/api/clients/${devicePath}/remove`, "POST", {
      accountId: userId,
    });
    assert.equal(removeResponse.status, 200);
    const afterDeviceRemove = await adminFetch(
      `/admin/api/clients?account_id=${userId}&search=${encodeURIComponent(deviceId)}`,
    );
    assert.equal(afterDeviceRemove.body.data.devices.length, 0);

    // 在线判定窗口可配置，非法组合（空闲 < 活跃）被拒绝。
    const presenceUpdate = await adminFetch("/admin/api/settings/clients", "PUT", {
      activeMinutes: 15,
      idleMinutes: 60,
    });
    assert.equal(presenceUpdate.status, 200);
    assert.equal(presenceUpdate.body.data.clientPresence.activeMinutes, 15);
    const presenceInvalid = await adminFetch("/admin/api/settings/clients", "PUT", {
      activeMinutes: 30,
      idleMinutes: 10,
    });
    assert.equal(presenceInvalid.status, 400);
    await adminFetch("/admin/api/settings/clients", "PUT", {
      activeMinutes: 5,
      idleMinutes: 30,
    });
    const settingsPage = await fetch(`${service.adminOrigin}/admin/settings`, {
      headers: { cookie },
    });
    assert.match(await settingsPage.text(), /客户端在线判定/u);

    const userAssignment = await adminFetch(
      `/admin/api/model-configs/${configId}/assignments`,
      "POST",
      { targetType: "user", targetId: userId },
    );
    assert.equal(userAssignment.status, 201);
    const effectiveUser = await adminFetch(`/admin/api/users/${userId}/effective-model-config`);
    assert.equal(effectiveUser.body.data.effective.assignment.targetType, "user");
    const userAssignmentId = userAssignment.body.data.assignment.id;
    await adminFetch(`/admin/api/model-config-assignments/${userAssignmentId}/revoke`, "POST", {});
    const effectiveRole = await adminFetch(`/admin/api/users/${userId}/effective-model-config`);
    assert.equal(effectiveRole.body.data.effective.assignment.targetType, "role");

    await adminFetch("/admin/api/roles/role-user/quotas", "PUT", {
      rpmLimit: 1,
      dailyTokenLimit: null,
    });
    const quotaDenied = await fetch(`${service.apiOrigin}/gateway/v1/models`, {
      headers: gatewayHeaders,
    });
    assert.equal(quotaDenied.status, 200);
    const quotaDeniedChat = await fetch(`${service.apiOrigin}/gateway/v1/chat/completions`, {
      method: "POST",
      headers: gatewayHeaders,
      body: JSON.stringify({ model: "test-model", messages: [] }),
    });
    assert.equal(quotaDeniedChat.status, 429);
    await adminFetch("/admin/api/roles/role-user/quotas", "PUT", {
      rpmLimit: null,
      dailyTokenLimit: 1_000_000,
    });
    const quotaUsageResponse = await fetch(`${service.adminOrigin}/admin/usage`, {
      headers: { cookie },
    });
    assert.equal(quotaUsageResponse.status, 200);
    const quotaUsageHtml = await quotaUsageResponse.text();
    assert.match(quotaUsageHtml, /普通用户/u);
    assert.match(quotaUsageHtml, /配额使用/u);
    await adminFetch("/admin/api/roles/role-user/quotas", "PUT", {
      rpmLimit: null,
      dailyTokenLimit: null,
    });

    // 组织额度池与个人分配：个人不能超过组织；网关按周期 token 强制 429。
    const orgQuotaResponse = await adminFetch(
      `/admin/api/organizations/${organizationId}/quotas`,
      "PUT",
      {
        rpmLimit: null,
        dailyTokenLimit: null,
        periodTokenLimit: 1000,
        creditLimit: 100,
        period: "month",
      },
    );
    assert.equal(orgQuotaResponse.status, 200);
    const overPersonal = await adminFetch(`/admin/api/users/${userId}/quotas`, "PUT", {
      periodTokenLimit: 2000,
    });
    assert.equal(overPersonal.status, 400);
    const personalQuota = await adminFetch(`/admin/api/users/${userId}/quotas`, "PUT", {
      periodTokenLimit: 800,
      creditLimit: 50,
    });
    assert.equal(personalQuota.status, 200);
    assert.equal(personalQuota.body.data.quota.period, "month");

    const meQuotaResponse = await fetch(`${service.apiOrigin}/api/v1/me/quota`, {
      headers: { authorization: `Bearer ${jwt}` },
    });
    assert.equal(meQuotaResponse.status, 200);
    const meQuota = (await meQuotaResponse.json()).data;
    assert.equal(meQuota.effective.period_token_limit, 800);
    assert.equal(meQuota.effective.credit_limit, 50);
    assert.equal(meQuota.organization.period_token_limit, 1000);
    assert.ok(meQuota.usage.period_tokens >= 64);

    // 清空个人额度后，组织池剩余额度对成员生效。
    await adminFetch(`/admin/api/users/${userId}/quotas`, "PUT", {});
    const narrowed = await adminFetch(`/admin/api/organizations/${organizationId}/quotas`, "PUT", {
      periodTokenLimit: 64,
      creditLimit: null,
      period: "month",
    });
    assert.equal(narrowed.status, 200);
    const periodDenied = await fetch(`${service.apiOrigin}/gateway/v1/chat/completions`, {
      method: "POST",
      headers: gatewayHeaders,
      body: JSON.stringify({ model: "test-model", messages: [] }),
    });
    assert.equal(periodDenied.status, 429);
    await adminFetch(`/admin/api/organizations/${organizationId}/quotas`, "PUT", {});

    const orgPageWithQuota = await fetch(
      `${service.adminOrigin}/admin/organizations?org=${organizationId}`,
      { headers: { cookie } },
    );
    assert.match(await orgPageWithQuota.text(), /额度池/u);
    const userPageWithQuota = await fetch(`${service.adminOrigin}/admin/users/${userId}`, {
      headers: { cookie },
    });
    assert.match(await userPageWithQuota.text(), /个人额度/u);

    const revokeSessions = await adminFetch(
      `/admin/api/users/${userId}/revoke-sessions`,
      "POST",
      {},
    );
    assert.equal(revokeSessions.status, 200);
    const staleJwt = await fetch(`${service.apiOrigin}/api/v1/me`, {
      headers: { authorization: `Bearer ${jwt}` },
    });
    assert.equal(staleJwt.status, 401);
    const staleGateway = await fetch(`${service.apiOrigin}/gateway/v1/models`, {
      headers: gatewayHeaders,
    });
    assert.equal(staleGateway.status, 401);

    const audit = await adminFetch("/admin/api/audit?limit=50");
    const actions = audit.body.data.logs.map((log) => log.action);
    for (const action of [
      "admin.login",
      "user.create",
      "organization.create",
      "model_config.publish",
      "model_config.assign",
      "model_config.revoke",
      "model_secret.write",
      "session.revoke",
    ]) {
      assert.ok(actions.includes(action), `missing audit action ${action}`);
    }
    assert.equal(JSON.stringify(audit.body).includes("test-upstream-key"), false);
  } finally {
    await service?.close();
    await new Promise((resolve) => upstream.server.close(resolve));
    await pool
      .query(
        "DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM accounts WHERE username = ANY($1::text[]))",
        [[adminUsername, userName]],
      )
      .catch(() => undefined);
    await pool
      .query(
        `DELETE FROM quotas WHERE subject_id IN (
           SELECT id FROM organizations WHERE name = $1
           UNION ALL
           SELECT id FROM accounts WHERE username = ANY($2::text[])
         )`,
        [orgName, [adminUsername, userName]],
      )
      .catch(() => undefined);
    await pool.query("DELETE FROM organizations WHERE name = $1", [orgName]).catch(() => undefined);
    await pool
      .query("DELETE FROM model_configs WHERE name = $1", [configName])
      .catch(() => undefined);
    await pool
      .query("DELETE FROM model_configs WHERE name = $1", [formConfigName])
      .catch(() => undefined);
    await pool
      .query("DELETE FROM model_provider_secrets WHERE provider_id = $1", [providerId])
      .catch(() => undefined);
    await pool
      .query("DELETE FROM model_provider_secrets WHERE provider_id = $1", [formProviderId])
      .catch(() => undefined);
    await pool
      .query("DELETE FROM accounts WHERE username = ANY($1::text[])", [[adminUsername, userName]])
      .catch(() => undefined);
    await pool
      .query("DELETE FROM admin_settings WHERE key = 'client_update'")
      .catch(() => undefined);
    await pool.end();
    rmSync(certDir, { recursive: true, force: true });
  }
});
