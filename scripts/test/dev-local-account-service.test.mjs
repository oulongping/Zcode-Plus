import assert from "node:assert/strict";
import test from "node:test";
import {
  buildLocalAccountEnv,
  createLocalAccountToken,
  createMemoryAccountStore,
  hashPassword,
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
