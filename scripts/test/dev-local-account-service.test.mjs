import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildLocalAccountEnv,
  createLocalAccountToken,
  createMemoryAccountStore,
  hashPassword,
  issueLocalAccountTokens,
  readLocalAccountToken,
  startLocalAccountService,
  verifyPassword,
} from "../dev-local-account-service.mjs";

const PASSWORD = "correct-horse-1";

async function requestJson(url, init) {
  const response = await fetch(url, init);
  return { status: response.status, body: await response.json() };
}

function jsonHeaders(pollToken) {
  return {
    authorization: `Bearer ${pollToken}`,
    "content-type": "application/json",
  };
}

async function startFixture(t, options = {}) {
  const accountStore = createMemoryAccountStore();
  await accountStore.createAccount({
    username: "alice",
    displayName: "Alice",
    password: PASSWORD,
  });
  const service = await startLocalAccountService({
    apiPort: 0,
    authorizePort: 0,
    authorizeProtocol: "http",
    accountStore,
    ...options,
  });
  t.after(() => service.close());
  return { service, accountStore };
}

async function initFlow(service, provider = "zai_cn", pollToken = "poll-token") {
  const response = await requestJson(`${service.apiOrigin}/api/v1/oauth/cli/init`, {
    method: "POST",
    headers: jsonHeaders(pollToken),
    body: JSON.stringify({ provider }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.code, 0);
  const authorizeUrl = new URL(response.body.data.authorize_url);
  return {
    ...response.body.data,
    state: authorizeUrl.searchParams.get("state"),
    redirectUri: `${service.apiOrigin}/remote/v4`,
    pollToken,
  };
}

async function pollFlow(service, flowId, pollToken) {
  const response = await requestJson(
    `${service.apiOrigin}/api/v1/oauth/cli/poll/${encodeURIComponent(flowId)}`,
    { headers: { authorization: `Bearer ${pollToken}` } },
  );
  assert.equal(response.status, 200);
  return response.body;
}

async function postAuthorize(service, fields) {
  return fetch(`${service.authorizeOrigin}/authorize`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
    redirect: "manual",
  });
}

function loginFields(flow, overrides = {}) {
  return {
    flow: flow.flow_id,
    state: flow.state,
    redirect_uri: flow.redirectUri ?? "",
    redirect: "",
    username: "alice",
    password: PASSWORD,
    ...overrides,
  };
}

test("password login completes the desktop polling flow", async (t) => {
  const { service } = await startFixture(t);
  const flow = await initFlow(service);

  const pending = await pollFlow(service, flow.flow_id, flow.pollToken);
  assert.equal(pending.data.status, "pending");

  const authorizeUrl = new URL(flow.authorize_url);
  const form = await fetch(authorizeUrl).then((response) => response.text());
  assert.match(form, /name="username"/u);
  assert.match(form, /name="password"/u);
  assert.match(form, /注册账号/u);

  const redirectUri = `${service.apiOrigin}/remote/v4?app_version=4.0.0`;
  const login = await postAuthorize(service, loginFields(flow, { redirect_uri: redirectUri }));
  assert.equal(login.status, 302);
  const callback = new URL(login.headers.get("location"));
  assert.equal(callback.searchParams.get("state"), flow.state);
  assert.ok(callback.searchParams.get("code"));

  const ready = await pollFlow(service, flow.flow_id, flow.pollToken);
  assert.equal(ready.code, 0);
  assert.equal(ready.data.status, "ready");
  assert.equal(ready.data.user.name, "Alice");
  assert.match(ready.data.user.user_id, /^local-/u);
  assert.equal(ready.data.token.split(".").length, 3);

  const profile = await requestJson(`${service.apiOrigin}/api/v1/oauth/profile`, {
    headers: { authorization: `Bearer ${ready.data.token}` },
  });
  assert.equal(profile.body.code, 0);
  assert.equal(profile.body.data.user.user_id, ready.data.user.user_id);

  const userinfo = await requestJson(`${service.apiOrigin}/api/oauth/userinfo`, {
    headers: { authorization: `Bearer ${ready.data.zai.access_token}` },
  });
  assert.equal(userinfo.body.code, 0);
  assert.equal(userinfo.body.data.sub, ready.data.user.user_id);

  const business = await requestJson(`${service.apiOrigin}/api/auth/z/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: ready.data.zai.access_token }),
  });
  assert.equal(business.body.code, 0);
  assert.ok(business.body.data.access_token);

  const exchange = await requestJson(`${service.apiOrigin}/api/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider: "zai_cn",
      code: callback.searchParams.get("code"),
      state: flow.state,
      redirect_uri: redirectUri,
    }),
  });
  assert.equal(exchange.status, 200);
  assert.equal(exchange.body.code, 0);
  assert.ok(exchange.body.data.token);
});

test("wrong password and unknown user keep the flow pending", async (t) => {
  const { service } = await startFixture(t);
  const flow = await initFlow(service);

  const wrong = await postAuthorize(service, loginFields(flow, { password: "wrong-password" }));
  assert.equal(wrong.status, 200);
  assert.match(await wrong.text(), /用户名或密码错误/u);
  assert.equal((await pollFlow(service, flow.flow_id, flow.pollToken)).data.status, "pending");

  const unknown = await postAuthorize(service, loginFields(flow, { username: "nobody" }));
  assert.equal(unknown.status, 200);
  assert.match(await unknown.text(), /用户名或密码错误/u);

  const ok = await postAuthorize(service, loginFields(flow));
  assert.equal(ok.status, 302);
  assert.equal((await pollFlow(service, flow.flow_id, flow.pollToken)).data.status, "ready");
});

test("disabled accounts cannot log in", async (t) => {
  const { service, accountStore } = await startFixture(t);
  await accountStore.setDisabled("alice", true);
  const flow = await initFlow(service);
  const disabled = await postAuthorize(service, loginFields(flow));
  assert.equal(disabled.status, 200);
  assert.match(await disabled.text(), /用户名或密码错误/u);
  assert.equal((await pollFlow(service, flow.flow_id, flow.pollToken)).data.status, "pending");

  await accountStore.setDisabled("alice", false);
  const nextFlow = await initFlow(service);
  const enabled = await postAuthorize(service, loginFields(nextFlow));
  assert.equal(enabled.status, 302);
});

test("login failures are rate limited and recover after the window", async (t) => {
  let now = 1_700_000_000_000;
  const { service } = await startFixture(t, { now: () => now });
  const flow = await initFlow(service);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await postAuthorize(
      service,
      loginFields(flow, { password: "wrong-password" }),
    );
    assert.equal(response.status, 200);
  }
  const blocked = await postAuthorize(service, loginFields(flow, { password: "wrong-password" }));
  assert.match(await blocked.text(), /尝试次数过多/u);

  now += 5 * 60 * 1000 + 1;
  const nextFlow = await initFlow(service);
  const recovered = await postAuthorize(service, loginFields(nextFlow));
  assert.equal(recovered.status, 302);
});

test("web registration creates an account and logs in", async (t) => {
  const { service, accountStore } = await startFixture(t);
  const flow = await initFlow(service);
  const redirectUri = `${service.apiOrigin}/remote/v4?app_version=4.0.0`;
  const registerUrl = new URL(`${service.authorizeOrigin}/register`);
  registerUrl.searchParams.set("flow", flow.flow_id);
  registerUrl.searchParams.set("state", flow.state);
  registerUrl.searchParams.set("redirect_uri", redirectUri);

  const form = await fetch(registerUrl).then((response) => response.text());
  assert.match(form, /name="confirm_password"/u);

  const response = await fetch(`${service.authorizeOrigin}/register`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      flow: flow.flow_id,
      state: flow.state,
      redirect_uri: redirectUri,
      username: "bob",
      display_name: "Bob",
      password: "bob-password-1",
      confirm_password: "bob-password-1",
    }),
    redirect: "manual",
  });
  assert.equal(response.status, 302);

  const ready = await pollFlow(service, flow.flow_id, flow.pollToken);
  assert.equal(ready.data.status, "ready");
  assert.equal(ready.data.user.name, "Bob");
  assert.ok(await accountStore.findByUsername("bob"));

  const duplicateFlow = await initFlow(service);
  const duplicate = await fetch(`${service.authorizeOrigin}/register`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      flow: duplicateFlow.flow_id,
      state: duplicateFlow.state,
      username: "bob",
      display_name: "Bob",
      password: "bob-password-1",
      confirm_password: "bob-password-1",
    }),
    redirect: "manual",
  });
  assert.equal(duplicate.status, 200);
  assert.match(await duplicate.text(), /用户名已存在/u);
});

test("registration without a flow returns a success page", async (t) => {
  const { service } = await startFixture(t);
  const response = await fetch(`${service.authorizeOrigin}/register`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      username: "carol",
      display_name: "Carol",
      password: "carol-password-1",
      confirm_password: "carol-password-1",
    }),
    redirect: "manual",
  });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /账号已创建/u);
});

test("token exchange rejects unknown and unfinished login state", async (t) => {
  const { service } = await startFixture(t);

  const unknown = await requestJson(`${service.apiOrigin}/api/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "zai_cn", code: "missing", state: "missing" }),
  });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.body.code, 401);

  const flow = await initFlow(service);
  const pending = await requestJson(`${service.apiOrigin}/api/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "zai_cn", code: flow.flow_id, state: flow.state }),
  });
  assert.equal(pending.status, 401);
});

test("expired flows return the terminal poll error", async (t) => {
  let now = 1_700_000_000_000;
  const { service } = await startFixture(t, { now: () => now });
  const flow = await initFlow(service);
  now += 5 * 60 * 1000 + 1;
  const expired = await pollFlow(service, flow.flow_id, flow.pollToken);
  assert.equal(expired.code, 3004);
});

test("web callback waits for a completed login", async (t) => {
  const { service } = await startFixture(t);
  const flow = await initFlow(service);
  const callbackPath = `${service.apiOrigin}/api/v1/oauth/cli/callback/zai_cn?code=x&state=${flow.state}`;
  const pending = await fetch(callbackPath);
  assert.equal(pending.status, 400);

  const login = await postAuthorize(
    service,
    loginFields(flow, { redirect_uri: `${service.apiOrigin}/remote/v4` }),
  );
  assert.equal(login.status, 302);
  const ready = await fetch(callbackPath);
  assert.equal(ready.status, 200);
});

test("login completion page only reports success and never opens the desktop app", async (t) => {
  const { service } = await startFixture(t);
  const flow = await initFlow(service);
  const desktopRedirect = `${service.apiOrigin}/app/oauth/login?redirect=${encodeURIComponent(
    "zcode://oauth/callback",
  )}&app_version=4.0.0&provider=zai_cn`;
  const login = await postAuthorize(service, loginFields(flow, { redirect_uri: desktopRedirect }));
  assert.equal(login.status, 302);
  const page = await fetch(login.headers.get("location")).then((response) => response.text());
  assert.match(page, /登录成功/u);
  assert.match(page, /可以.*关闭/u);
  assert.doesNotMatch(page, /zcode:\/\/oauth/u);
  assert.doesNotMatch(page, /打开 ZCode/u);
  assert.doesNotMatch(page, /返回 Web 应用/u);
  assert.doesNotMatch(page, /setTimeout/u);
});

test("legacy BigModel login uses a one-time code", async (t) => {
  const { service } = await startFixture(t);
  const redirect = `${service.apiOrigin}/remote/v4`;
  const loginUrl = new URL(`${service.apiOrigin}/login`);
  loginUrl.searchParams.set("redirect", redirect);
  loginUrl.searchParams.set("state", "legacy-state");

  const form = await fetch(loginUrl).then((response) => response.text());
  assert.match(form, /name="password"/u);

  const wrong = await fetch(`${service.apiOrigin}/login`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      redirect,
      state: "legacy-state",
      username: "alice",
      password: "wrong-password",
    }),
    redirect: "manual",
  });
  assert.equal(wrong.status, 200);

  const login = await fetch(`${service.apiOrigin}/login`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      redirect,
      state: "legacy-state",
      username: "alice",
      password: PASSWORD,
    }),
    redirect: "manual",
  });
  assert.equal(login.status, 302);
  const callback = new URL(login.headers.get("location"));
  assert.equal(callback.searchParams.get("state"), "legacy-state");
  const code = callback.searchParams.get("authCode");
  assert.ok(code);

  const exchange = await requestJson(`${service.apiOrigin}/api/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "bigmodel", code, state: "legacy-state" }),
  });
  assert.equal(exchange.status, 200);
  assert.equal(exchange.body.code, 0);

  const replay = await requestJson(`${service.apiOrigin}/api/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "bigmodel", code, state: "legacy-state" }),
  });
  assert.equal(replay.status, 401);
});

test("client configs expose self-hosted deployment links", async (t) => {
  const { service } = await startFixture(t, {
    env: {
      LOCAL_ACCOUNT_PUBLIC_ORIGIN: "http://zcode.intranet:8080",
      LOCAL_ACCOUNT_HELP_DOCS_URL: "https://docs.internal/zcode",
    },
  });
  const response = await requestJson(
    `${service.apiOrigin}/api/v1/client/configs?app_version=4.0.0&platform=darwin-arm64`,
  );
  assert.equal(response.status, 200);
  assert.equal(response.body.code, 0);
  assert.deepEqual(response.body.data.configs.deploymentLinks, {
    docsUrl: "https://docs.internal/zcode",
    communityUrl: "http://zcode.intranet:8080/help/community",
    feedbackUrl: "http://zcode.intranet:8080/feedback",
    termsUrl: "http://zcode.intranet:8080/help/terms",
    privacyUrl: "http://zcode.intranet:8080/help/privacy",
  });
});

test("client configs expose platform-specific manual update download", async (t) => {
  const { service } = await startFixture(t, {
    env: {
      LOCAL_ACCOUNT_CLIENT_LATEST_VERSION: "4.2.0",
      LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL: "https://releases.internal/zcode/latest",
      LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_DARWIN_ARM64:
        "https://releases.internal/zcode/ZCode-4.2.0-arm64.dmg",
    },
  });

  const mac = await requestJson(
    `${service.apiOrigin}/api/v1/client/configs?app_version=4.1.0&platform=darwin-arm64`,
  );
  assert.equal(mac.status, 200);
  assert.deepEqual(mac.body.data.configs.clientUpdate, {
    latestVersion: "4.2.0",
    downloadUrl: "https://releases.internal/zcode/ZCode-4.2.0-arm64.dmg",
  });

  // 没有平台专属地址时回退通用下载地址。
  const windows = await requestJson(
    `${service.apiOrigin}/api/v1/client/configs?app_version=4.1.0&platform=win32-x64`,
  );
  assert.deepEqual(windows.body.data.configs.clientUpdate, {
    latestVersion: "4.2.0",
    downloadUrl: "https://releases.internal/zcode/latest",
  });
});

test("client configs build update download url from object keys", async (t) => {
  const { service } = await startFixture(t, {
    env: {
      LOCAL_ACCOUNT_CLIENT_LATEST_VERSION: "4.2.0",
      LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY: "client-packages/ZCode-latest.zip",
      LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_DARWIN_ARM64: "client-packages/ZCode-4.2.0-arm64.dmg",
    },
  });

  // 平台专属对象键优先，客户端拿到账号服务的 /client-packages/* 代理地址。
  const mac = await requestJson(
    `${service.apiOrigin}/api/v1/client/configs?app_version=4.1.0&platform=darwin-arm64`,
  );
  assert.deepEqual(mac.body.data.configs.clientUpdate, {
    latestVersion: "4.2.0",
    downloadUrl: `${service.publicOrigin}/client-packages/ZCode-4.2.0-arm64.dmg`,
  });

  // 其他平台回退通用对象键。
  const windows = await requestJson(
    `${service.apiOrigin}/api/v1/client/configs?app_version=4.1.0&platform=win32-x64`,
  );
  assert.deepEqual(windows.body.data.configs.clientUpdate, {
    latestVersion: "4.2.0",
    downloadUrl: `${service.publicOrigin}/client-packages/ZCode-latest.zip`,
  });
});

test("explicit update download url wins over object key", async (t) => {
  const { service } = await startFixture(t, {
    env: {
      LOCAL_ACCOUNT_CLIENT_LATEST_VERSION: "4.2.0",
      LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY: "client-packages/ZCode-latest.zip",
      LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL: "https://releases.internal/zcode/latest",
    },
  });

  const response = await requestJson(`${service.apiOrigin}/api/v1/client/configs`);
  assert.deepEqual(response.body.data.configs.clientUpdate, {
    latestVersion: "4.2.0",
    downloadUrl: "https://releases.internal/zcode/latest",
  });
});

test("client configs ignore invalid manual update config", async (t) => {
  const invalidVersion = await startFixture(t, {
    env: {
      LOCAL_ACCOUNT_CLIENT_LATEST_VERSION: "latest",
      LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL: "ftp://releases.internal/zcode",
    },
  });
  const versionResponse = await requestJson(
    `${invalidVersion.service.apiOrigin}/api/v1/client/configs`,
  );
  assert.equal(versionResponse.status, 200);
  assert.equal(versionResponse.body.data.configs.clientUpdate, undefined);

  // 版本合法但没有可用下载地址：ftp URL 与 .txt 对象键都必须被丢弃。
  const invalidTarget = await startFixture(t, {
    env: {
      LOCAL_ACCOUNT_CLIENT_LATEST_VERSION: "4.2.0",
      LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL: "ftp://releases.internal/zcode",
      LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY: "client-packages/readme.txt",
    },
  });
  const targetResponse = await requestJson(
    `${invalidTarget.service.apiOrigin}/api/v1/client/configs`,
  );
  assert.equal(targetResponse.body.data.configs.clientUpdate, undefined);
});

test("client configs stay available when admin is disabled", async (t) => {
  const { service } = await startFixture(t, { enableAdmin: false });
  const response = await requestJson(`${service.apiOrigin}/api/v1/client/configs`);
  assert.equal(response.status, 200);
  assert.equal(response.body.code, 0);
  assert.ok(response.body.data.configs.deploymentLinks.feedbackUrl);
});

test("feedback form submissions are stored in the self-hosted store", async (t) => {
  const { service } = await startFixture(t);
  const page = await fetch(`${service.apiOrigin}/feedback?locale=zh-CN`).then((response) =>
    response.text(),
  );
  assert.match(page, /action="\/api\/feedback"/u);
  assert.match(page, /name="content"/u);

  // 客户端「给产品提需求」在自建部署下跳到 /feedback?kind=feature，表单需预选产品建议。
  const featurePage = await fetch(`${service.apiOrigin}/feedback?kind=feature`).then((response) =>
    response.text(),
  );
  assert.match(featurePage, /<option value="feature" selected>/u);

  const submit = await fetch(`${service.apiOrigin}/api/feedback`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      type: "bug",
      title: "无法登录",
      content: "点击登录后没有反应",
      contact: "alice@example.com",
      locale: "zh-CN",
    }),
    redirect: "manual",
  });
  assert.equal(submit.status, 303);
  assert.equal(submit.headers.get("location"), "/feedback?submitted=1");

  const rows = service.feedbackStore.listSubmissions();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "bug");
  assert.equal(rows[0].title, "无法登录");
  assert.equal(rows[0].content, "点击登录后没有反应");
  assert.equal(rows[0].locale, "zh-CN");

  const success = await fetch(`${service.apiOrigin}/feedback?submitted=1`).then((response) =>
    response.text(),
  );
  assert.match(success, /反馈已提交/u);

  const prefilled = await fetch(
    `${service.apiOrigin}/feedback?kind=feature&title=${encodeURIComponent("导出<失败>")}&content=${encodeURIComponent("详情 & 日志")}`,
  ).then((response) => response.text());
  assert.match(prefilled, /value="导出&lt;失败&gt;"/u);
  assert.match(prefilled, /详情 &amp; 日志/u);
});

test("feedback link token associates account and status notifications can be acknowledged", async (t) => {
  const { service, accountStore } = await startFixture(t);
  const alice = (await accountStore.listAccounts()).find((account) => account.username === "alice");
  assert.ok(alice);
  const { zcodeJwtToken } = issueLocalAccountTokens(alice);

  const link = await requestJson(`${service.apiOrigin}/api/v1/feedback/link-token`, {
    method: "POST",
    headers: { authorization: `Bearer ${zcodeJwtToken}` },
  });
  assert.equal(link.status, 200);
  const linkToken = link.body.data.token;
  const payload = readLocalAccountToken(linkToken);
  assert.equal(payload.typ, "feedback-link");
  assert.equal(payload.sub, alice.id);

  const submit = await fetch(`${service.apiOrigin}/api/feedback`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      type: "feature",
      title: "希望支持导出",
      content: "希望支持导出全部会话",
      feedback_token: linkToken,
    }),
    redirect: "manual",
  });
  assert.equal(submit.status, 303);
  const [row] = service.feedbackStore.listSubmissions();
  assert.equal(row.accountId, alice.id);

  // 匿名反馈不能出现在「我的反馈」里。
  const anonymous = await fetch(`${service.apiOrigin}/api/feedback`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ type: "bug", content: "匿名提交的反馈内容" }),
    redirect: "manual",
  });
  assert.equal(anonymous.status, 303);

  const header = { authorization: `Bearer ${zcodeJwtToken}` };
  const mineBefore = await requestJson(`${service.apiOrigin}/api/v1/me/feedback-submissions`, {
    headers: header,
  });
  assert.equal(mineBefore.status, 200);
  assert.equal(mineBefore.body.data.items.length, 1);
  assert.equal(mineBefore.body.data.items[0].id, row.id);
  assert.equal(mineBefore.body.data.items[0].title, "希望支持导出");
  assert.equal(mineBefore.body.data.items[0].status, "open");
  assert.equal(mineBefore.body.data.items[0].unread, false);

  await service.feedbackStore.updateSubmissionStatus(row.id, "in_progress");
  await service.feedbackStore.createStatusEvent({
    submissionId: row.id,
    accountId: alice.id,
    status: "in_progress",
    title: row.title,
  });

  const mineUnread = await requestJson(`${service.apiOrigin}/api/v1/me/feedback-submissions`, {
    headers: header,
  });
  assert.equal(mineUnread.body.data.items.length, 1);
  assert.equal(mineUnread.body.data.items[0].status, "in_progress");
  assert.equal(mineUnread.body.data.items[0].unread, true);

  const notifications = await requestJson(`${service.apiOrigin}/api/v1/me/feedback-notifications`, {
    headers: { authorization: `Bearer ${zcodeJwtToken}` },
  });
  assert.equal(notifications.status, 200);
  assert.equal(notifications.body.data.items.length, 1);
  assert.equal(notifications.body.data.items[0].status, "in_progress");
  assert.equal(notifications.body.data.items[0].title, "希望支持导出");

  const ack = await requestJson(`${service.apiOrigin}/api/v1/me/feedback-notifications/read`, {
    method: "POST",
    headers: jsonHeaders(zcodeJwtToken),
    body: JSON.stringify({ ids: [notifications.body.data.items[0].id] }),
  });
  assert.equal(ack.status, 200);
  assert.equal(ack.body.data.updated, 1);

  const after = await requestJson(`${service.apiOrigin}/api/v1/me/feedback-notifications`, {
    headers: { authorization: `Bearer ${zcodeJwtToken}` },
  });
  assert.equal(after.body.data.items.length, 0);

  const mineAfter = await requestJson(`${service.apiOrigin}/api/v1/me/feedback-submissions`, {
    headers: header,
  });
  assert.equal(mineAfter.body.data.items[0].unread, false);
});

test("client scenes and preinstalled tools mirror use local resources", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zcode-preinstalled-"));
  const scenesFile = join(directory, "scenes.json");
  mkdirSync(join(directory, "python"), { recursive: true });
  writeFileSync(join(directory, "python", "runtime.tar.gz"), "archive-bytes");
  writeFileSync(
    scenesFile,
    JSON.stringify([
      { namespace: "v4", scene: "home", options: { model: { id: "model", type: "select" } } },
      { namespace: "v4", scene: 42, options: {} },
    ]),
  );
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const { service } = await startFixture(t, {
    env: {
      LOCAL_ACCOUNT_CLIENT_SCENES_FILE: scenesFile,
      LOCAL_ACCOUNT_PREINSTALLED_TOOLS_DIR: directory,
    },
  });

  const scenes = await requestJson(`${service.apiOrigin}/api/v1/client/scenes`);
  assert.equal(scenes.status, 200);
  assert.equal(scenes.body.data.length, 1);
  assert.equal(scenes.body.data[0].scene, "home");

  const archive = await fetch(`${service.apiOrigin}/preinstalled-tools/python/runtime.tar.gz`);
  assert.equal(archive.status, 200);
  assert.equal(await archive.text(), "archive-bytes");
  assert.equal(archive.headers.get("content-type"), "application/gzip");

  const traversal = await fetch(`${service.apiOrigin}/preinstalled-tools/%2e%2e/scenes.json`);
  assert.equal(traversal.status, 404);
});

test("feedback accepts JSON and rejects short content", async (t) => {
  const { service } = await startFixture(t);
  const accepted = await requestJson(`${service.apiOrigin}/api/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "feature", content: "希望支持内部镜像源" }),
  });
  assert.equal(accepted.status, 200);
  assert.ok(accepted.body.data.id);
  assert.equal(service.feedbackStore.listSubmissions().length, 1);

  const rejected = await requestJson(`${service.apiOrigin}/api/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "other", content: "短" }),
  });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.msg, /至少 5 个字符/u);
});

test("self-hosted help pages and plugin marketplace are available", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zcode-help-pages-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  // 显式空市场目录，避免开发者本地 .env.development.local 的插件污染断言。
  const { service } = await startFixture(t, {
    env: { LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR: directory },
  });
  const docs = await fetch(`${service.apiOrigin}/help/docs`);
  assert.equal(docs.status, 200);
  const docsHtml = await docs.text();
  assert.match(docsHtml, /ZCode 文档/u);
  assert.match(docsHtml, /欢迎使用 ZCode/u);

  const pluginDoc = await fetch(`${service.apiOrigin}/help/docs/plugin`);
  assert.equal(pluginDoc.status, 200);
  assert.match(await pluginDoc.text(), /Plugin/u);

  const missingDoc = await fetch(`${service.apiOrigin}/help/docs/not-a-page`);
  assert.equal(missingDoc.status, 404);

  const manifest = await requestJson(`${service.apiOrigin}/plugin-marketplace/marketplace.json`);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.body.name, "zcode-plus");
  assert.deepEqual(manifest.body.plugins, []);

  const asset = await fetch(`${service.apiOrigin}/plugin-marketplace/assets/../secret`);
  assert.equal(asset.status, 404);
});

const minioEndpoint = process.env.MINIO_TEST_ENDPOINT;
const minioTest = minioEndpoint ? test : test.skip;

minioTest("feedback attachments upload to MinIO and link to the submission", async (t) => {
  const { service } = await startFixture(t, {
    env: {
      MINIO_ENDPOINT: minioEndpoint,
      MINIO_ACCESS_KEY: process.env.MINIO_TEST_ACCESS_KEY || "minioadmin",
      MINIO_SECRET_KEY: process.env.MINIO_TEST_SECRET_KEY || "minioadmin",
      MINIO_BUCKET: `zcode-feedback-test-${Date.now()}`,
    },
  });
  const draftId = "a".repeat(32);
  const upload = await fetch(`${service.apiOrigin}/api/feedback/attachments`, {
    method: "POST",
    headers: {
      "content-type": "image/png",
      "x-draft-id": draftId,
      "x-file-name": encodeURIComponent("screenshot.png"),
    },
    body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  });
  assert.equal(upload.status, 201);
  const uploaded = await upload.json();
  assert.equal(uploaded.data.draftId, draftId);
  assert.equal(uploaded.data.attachment.fileName, "screenshot.png");

  const submit = await requestJson(`${service.apiOrigin}/api/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "bug",
      content: "带截图的反馈",
      draft_id: draftId,
    }),
  });
  assert.equal(submit.status, 200);
  const attachments = await service.feedbackStore.listAttachments(submit.body.data.id);
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].fileName, "screenshot.png");
  assert.equal(attachments[0].submissionId, submit.body.data.id);
});

test("plugin marketplace serves configured manifest and assets", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zcode-marketplace-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  mkdirSync(join(directory, "assets", "demo"), { recursive: true });
  writeFileSync(
    join(directory, "marketplace.json"),
    JSON.stringify({
      name: "someone-else",
      description: "内部演示市场",
      plugins: [{ name: "demo", source: { source: "url", url: "https://example.com/demo.git" } }],
    }),
  );
  writeFileSync(
    join(directory, "assets", "demo", "icon.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  );

  const { service } = await startFixture(t, {
    env: {
      LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR: directory,
      LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_ID: "internal-demo",
      LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_NAME: "内部演示市场",
    },
  });
  const manifest = await requestJson(`${service.apiOrigin}/plugin-marketplace/marketplace.json`);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.body.name, "internal-demo");
  assert.equal(manifest.body.description, "内部演示市场");
  assert.equal(manifest.body.plugins.length, 1);

  const asset = await fetch(`${service.apiOrigin}/plugin-marketplace/assets/demo/icon.png`);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("content-type"), "image/png");
  assert.deepEqual(
    new Uint8Array(await asset.arrayBuffer()),
    new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  );

  const missing = await fetch(`${service.apiOrigin}/plugin-marketplace/assets/demo/missing.png`);
  assert.equal(missing.status, 404);
});

test("passwords are hashed and verified without storing plaintext", async () => {
  const material = await hashPassword(PASSWORD);
  assert.equal(material.algo, "scrypt");
  assert.notEqual(material.hash, PASSWORD);
  assert.ok(material.salt);
  const record = {
    password_algo: material.algo,
    password_salt: material.salt,
    password_hash: material.hash,
    password_params: material.params,
    disabled: false,
  };
  assert.equal(await verifyPassword(PASSWORD, record), true);
  assert.equal(await verifyPassword("wrong-password", record), false);
  assert.equal(await verifyPassword(PASSWORD, { ...record, disabled: true }), false);
  assert.equal(await verifyPassword(PASSWORD, null), false);
});

test("tokens are signed, expire, and reject tampering", () => {
  const now = 1_700_000_000_000;
  const token = createLocalAccountToken({
    userId: "local-test",
    name: "Test",
    email: "test@local.invalid",
    now,
    ttlSeconds: 10,
  });
  assert.equal(readLocalAccountToken(token, { now }).sub, "local-test");
  assert.equal(readLocalAccountToken(token, { now: now + 9_000 }).sub, "local-test");
  assert.equal(readLocalAccountToken(token, { now: now + 11_000 }), null);
  assert.equal(readLocalAccountToken(`${token}extra`, { now }), null);
  assert.equal(readLocalAccountToken(token.replace(/\.[^.]+$/u, ".broken"), { now }), null);
});

test("printed env points both clients at the local listeners", async (t) => {
  const { service } = await startFixture(t);
  const env = buildLocalAccountEnv(service);
  assert.match(env, new RegExp(`^ZCODE_BASE_URL=${service.apiOrigin}$`, "mu"));
  assert.match(
    env,
    new RegExp(`^ZAI_OAUTH_AUTHORIZE_URL=${service.authorizeOrigin}/authorize$`, "mu"),
  );
  assert.match(
    env,
    new RegExp(`^BIGMODEL_OAUTH_AUTHORIZE_URL=${service.authorizeOrigin}/login$`, "mu"),
  );
  assert.match(
    env,
    new RegExp(`^ZAI_BUSINESS_LOGIN_URL=${service.apiOrigin}/api/auth/z/login$`, "mu"),
  );
});
