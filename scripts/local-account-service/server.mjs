/**
 * 本地账号服务的 HTTP/HTTPS listener 与协议处理（仅开发）。
 * 契约、状态机和验收场景见 docs/oauth/local-account-service.md。
 */
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  closeServer,
  ensureLocalCertificate,
  formatHostForOrigin,
  listen,
} from "./certificate.mjs";
import { createPostgresAccountStore, describeDatabaseUrl, resolveDatabaseUrl } from "./db.mjs";
import { authenticate } from "./auth.mjs";
import { AccountAlreadyExistsError } from "./errors.mjs";
export { buildLocalAccountEnv } from "./env.mjs";
import { createLocalAccountFlowStore } from "./flow-store.mjs";
import {
  buildCallbackUrl,
  readBearer,
  readClientIp,
  readFormBody,
  readJsonBody,
  readRawAuthorization,
  sendHtml,
  sendJson,
  sendRedirect,
} from "./http-utils.mjs";
import { handleLegacyLoginGet, handleLegacyLoginPost } from "./legacy-login.mjs";
import { createAttemptLimiter, createOneTimeCodeStore } from "./limits.mjs";
import {
  renderErrorPage,
  renderLoginCompletePage,
  renderLoginForm,
  renderPage,
  renderRegisterForm,
  renderRegistrationSuccessPage,
  renderSuccessPage,
} from "./pages.mjs";
import { resolveDisplayName, validatePassword, validateUsername } from "./passwords.mjs";
import {
  TOKEN_TTL_SECONDS,
  createLocalAccountToken,
  issueLocalAccountTokens,
  readLocalAccountToken,
} from "./tokens.mjs";
import { createAdminHandler, DEFAULT_ADMIN_PORT, DEFAULT_ADMIN_PROTOCOL } from "./admin-server.mjs";
export { DEFAULT_ADMIN_PORT, DEFAULT_ADMIN_PROTOCOL } from "./admin-server.mjs";
import { createLocalAccountAdminRuntime } from "./admin-runtime.mjs";
import { CLIENT_API_PATHS, handleClientApiRequest } from "./client-api.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_API_PORT = 4780;
export const DEFAULT_AUTHORIZE_PORT = 4743;
export const DEFAULT_WEB_DEV_ORIGIN = "http://localhost:5173";
const POLL_INTERVAL_SECONDS = 1;
const AUTHORIZE_PATHS = new Set(["/authorize", "/authorize/"]);
const REGISTER_PATHS = new Set(["/register", "/register/"]);
const WEB_CALLBACK_PATHS = new Set([
  "/remote/v4",
  "/remote/v4/",
  "/cn/share/callback",
  "/cn/share/callback/",
  "/share/callback",
  "/share/callback/",
]);
const LOGIN_RATE_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_RATE_MAX_ATTEMPTS = 5;
const REGISTER_RATE_WINDOW_MS = 60 * 60 * 1000;
const REGISTER_RATE_MAX_ATTEMPTS = 10;
const ONE_TIME_CODE_TTL_MS = 5 * 60 * 1000;

function readTrimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function resolveFlow(context, { flowId, state }) {
  const flow = flowId ? context.flowStore.getById(flowId) : null;
  if (flow) {
    return state && flow.state !== state ? null : flow;
  }
  return state ? context.flowStore.getByState(state) : null;
}

function buildRegistrationHref({ flow, state, redirectUri, redirect }) {
  const params = new URLSearchParams();
  if (flow) params.set("flow", flow.id);
  if (state) params.set("state", state);
  if (redirectUri) params.set("redirect_uri", redirectUri);
  if (redirect) params.set("redirect", redirect);
  return `/register${params.size > 0 ? `?${params.toString()}` : ""}`;
}

function buildLoginHref({ flow, state, redirectUri, redirect }) {
  const params = new URLSearchParams();
  if (flow) params.set("flow", flow.id);
  if (state) params.set("state", state);
  if (redirectUri) params.set("redirect_uri", redirectUri);
  if (redirect) params.set("redirect", redirect);
  return `/authorize${params.size > 0 ? `?${params.toString()}` : ""}`;
}

function renderLoginError(response, context, flow, input, error) {
  sendHtml(
    response,
    200,
    renderLoginForm({
      flow,
      state: input.state,
      redirectUri: input.redirectUri,
      redirect: input.redirect,
      username: input.username,
      error,
      registrationHref: context.allowRegistration
        ? buildRegistrationHref({ flow, ...input })
        : undefined,
    }),
  );
}

function renderRegisterError(response, context, flow, input, error) {
  sendHtml(
    response,
    200,
    renderRegisterForm({
      flow,
      state: input.state,
      redirectUri: input.redirectUri,
      redirect: input.redirect,
      username: input.username,
      displayName: input.displayName,
      error,
      loginHref: buildLoginHref({ flow, ...input }),
    }),
  );
}

function completeFlowAndRedirect(response, context, flow, account, input) {
  context.flowStore.complete(flow, account);
  const target = buildCallbackUrl(input.redirectUri || input.redirect, flow);
  if (target) {
    sendRedirect(response, target);
    return;
  }
  sendHtml(response, 200, renderSuccessPage(`本地账号服务已登录：${account.displayName}`));
}

function sendTokenResponse(response, context, account) {
  const tokens = issueLocalAccountTokens(account, context.now());
  sendJson(response, 200, {
    code: 0,
    msg: "",
    data: {
      token: tokens.zcodeJwtToken,
      zai: { access_token: tokens.zaiAccessToken },
      bigmodel: {
        customer_id: tokens.bigmodelCustomerId,
        access_token: tokens.bigmodelAccessToken,
      },
      user: {
        user_id: account.userId,
        name: account.displayName,
        email: account.email || `${account.username}@local.invalid`,
        avatar: "",
      },
      expires_in: TOKEN_TTL_SECONDS,
    },
  });
}

async function handleInit(request, response, context) {
  const pollToken = readBearer(request);
  if (!pollToken) {
    sendJson(response, 401, { code: 401, msg: "missing poll token" });
    return;
  }
  const body = await readJsonBody(request);
  const provider =
    typeof body.provider === "string" && body.provider.trim() ? body.provider.trim() : "zai_cn";
  const flow = context.flowStore.create({ provider, pollToken });
  const authorizeUrl = new URL(`${context.authorizeOrigin}/authorize`);
  authorizeUrl.searchParams.set("flow", flow.id);
  authorizeUrl.searchParams.set("state", flow.state);
  sendJson(response, 200, {
    code: 0,
    msg: "",
    data: {
      flow_id: flow.id,
      authorize_url: authorizeUrl.toString(),
      expires_at: Math.floor(flow.expiresAt / 1000),
      server_time: Math.floor(context.now() / 1000),
      poll_interval_sec: POLL_INTERVAL_SECONDS,
    },
  });
}

function handlePoll(request, response, url, context) {
  const pollToken = readBearer(request);
  if (!pollToken) {
    sendJson(response, 401, { code: 401, msg: "missing poll token" });
    return;
  }
  const flowId = decodeURIComponent(url.pathname.slice("/api/v1/oauth/cli/poll/".length));
  const flow = context.flowStore.getById(flowId);
  if (!flow) {
    // 与官方控制面一致：flow 过期属于终态，客户端据此结束等待。
    sendJson(response, 200, { code: 3004, msg: "OAuth flow 已过期或不存在" });
    return;
  }
  if (flow.pollToken !== pollToken) {
    sendJson(response, 401, { code: 401, msg: "poll token 不匹配" });
    return;
  }
  if (flow.status !== "ready" || !flow.account || !flow.tokens) {
    sendJson(response, 200, { code: 0, data: { status: "pending" } });
    return;
  }
  sendJson(response, 200, {
    code: 0,
    data: {
      status: "ready",
      token: flow.tokens.zcodeJwtToken,
      user: {
        user_id: flow.account.userId,
        name: flow.account.displayName,
        email: flow.account.email || `${flow.account.username}@local.invalid`,
        avatar: "",
      },
      zai: { access_token: flow.tokens.zaiAccessToken },
      bigmodel: {
        customer_id: flow.tokens.bigmodelCustomerId,
        access_token: flow.tokens.bigmodelAccessToken,
      },
    },
  });
}

async function handleTokenExchange(request, response, context) {
  const body = await readJsonBody(request);
  const state = readTrimmed(body.state);
  const code = readTrimmed(body.code);
  const flow = state ? context.flowStore.getByState(state) : null;
  if (flow && flow.status === "ready" && flow.account) {
    sendTokenResponse(response, context, flow.account);
    return;
  }
  const account = code ? context.oneTimeCodes.consume(code) : null;
  if (!account) {
    // 真实账号模式下，未完成密码登录不得换取 token。
    sendJson(response, 401, { code: 401, msg: "登录未完成或授权码无效" });
    return;
  }
  sendTokenResponse(response, context, account);
}

function handleWebCallback(url, response, context) {
  const state = url.searchParams.get("state")?.trim() ?? "";
  const flow = state ? context.flowStore.getByState(state) : null;
  if (!flow) {
    sendHtml(response, 400, renderErrorPage("登录流程已失效，请回到 Zcode-Plus 重新发起登录。"));
    return;
  }
  if (flow.status !== "ready") {
    sendHtml(response, 400, renderErrorPage("登录尚未完成，请在浏览器中完成账号登录。"));
    return;
  }
  sendHtml(response, 200, renderSuccessPage("授权结果已转交，正在等待 Zcode-Plus 完成登录…"));
}

function handleAuthorizeGet(url, response, context) {
  const flowId = url.searchParams.get("flow")?.trim() ?? "";
  const state = url.searchParams.get("state")?.trim() ?? "";
  const redirectUri = url.searchParams.get("redirect_uri")?.trim() ?? "";
  const redirect = url.searchParams.get("redirect")?.trim() ?? "";
  const flow = resolveFlow(context, { flowId, state });
  if (!flow) {
    sendHtml(response, 400, renderErrorPage("授权链接已失效，请回到 Zcode-Plus 重新发起登录。"));
    return;
  }
  if (flow.status === "ready") {
    const target = buildCallbackUrl(redirectUri || redirect, flow);
    if (target) {
      sendRedirect(response, target);
    } else {
      sendHtml(response, 200, renderSuccessPage("登录已完成。"));
    }
    return;
  }
  sendHtml(
    response,
    200,
    renderLoginForm({
      flow,
      state,
      redirectUri,
      redirect,
      registrationHref: context.allowRegistration
        ? buildRegistrationHref({ flow, state, redirectUri, redirect })
        : undefined,
    }),
  );
}

async function handleAuthorizePost(request, response, context) {
  const form = await readFormBody(request);
  const flowId = form.get("flow")?.trim() ?? "";
  const state = form.get("state")?.trim() ?? "";
  const redirectUri = form.get("redirect_uri")?.trim() ?? "";
  const redirect = form.get("redirect")?.trim() ?? "";
  const username = form.get("username")?.trim() ?? "";
  const flow = resolveFlow(context, { flowId, state });
  if (!flow) {
    sendHtml(response, 400, renderErrorPage("授权链接已失效，请回到 Zcode-Plus 重新发起登录。"));
    return;
  }
  const result = await authenticate(context, request, username, form.get("password"));
  if (!result.ok) {
    renderLoginError(
      response,
      context,
      flow,
      { state, redirectUri, redirect, username },
      result.error,
    );
    return;
  }
  completeFlowAndRedirect(response, context, flow, result.account, { redirectUri, redirect });
}

function handleRegisterGet(url, response, context) {
  if (!context.allowRegistration) {
    sendHtml(response, 404, renderErrorPage("当前未开放网页注册，请使用 CLI 创建账号。"));
    return;
  }
  const flowId = url.searchParams.get("flow")?.trim() ?? "";
  const state = url.searchParams.get("state")?.trim() ?? "";
  const redirectUri = url.searchParams.get("redirect_uri")?.trim() ?? "";
  const redirect = url.searchParams.get("redirect")?.trim() ?? "";
  const flow = resolveFlow(context, { flowId, state });
  if ((flowId || state) && !flow) {
    sendHtml(response, 400, renderErrorPage("登录流程已失效，请回到 Zcode-Plus 重新发起登录。"));
    return;
  }
  sendHtml(
    response,
    200,
    renderRegisterForm({
      flow,
      state,
      redirectUri,
      redirect,
      loginHref: flow ? buildLoginHref({ flow, state, redirectUri, redirect }) : undefined,
    }),
  );
}

async function handleRegisterPost(request, response, context) {
  if (!context.allowRegistration) {
    sendHtml(response, 403, renderErrorPage("当前未开放网页注册，请使用 CLI 创建账号。"));
    return;
  }
  const ip = readClientIp(request);
  if (context.registrationLimiter.isBlocked(ip)) {
    sendHtml(response, 429, renderErrorPage("注册尝试过多，请稍后再试。"));
    return;
  }
  context.registrationLimiter.recordFailure(ip);

  const form = await readFormBody(request);
  const flowId = form.get("flow")?.trim() ?? "";
  const state = form.get("state")?.trim() ?? "";
  const redirectUri = form.get("redirect_uri")?.trim() ?? "";
  const redirect = form.get("redirect")?.trim() ?? "";
  const usernameInput = form.get("username")?.trim() ?? "";
  const displayNameInput = form.get("display_name")?.trim() ?? "";
  const password = form.get("password") ?? "";
  const confirmPassword = form.get("confirm_password") ?? "";
  const flow = resolveFlow(context, { flowId, state });
  if ((flowId || state) && !flow) {
    sendHtml(response, 400, renderErrorPage("登录流程已失效，请回到 Zcode-Plus 重新发起登录。"));
    return;
  }

  const input = {
    state,
    redirectUri,
    redirect,
    username: usernameInput,
    displayName: displayNameInput,
  };
  const usernameCheck = validateUsername(usernameInput);
  if (!usernameCheck.ok) {
    renderRegisterError(response, context, flow, input, usernameCheck.error);
    return;
  }
  const passwordCheck = validatePassword(password);
  if (!passwordCheck.ok) {
    renderRegisterError(response, context, flow, input, passwordCheck.error);
    return;
  }
  if (password !== confirmPassword) {
    renderRegisterError(response, context, flow, input, "两次输入的密码不一致");
    return;
  }

  let account;
  try {
    account = await context.accountStore.createAccount({
      username: usernameCheck.username,
      displayName: resolveDisplayName(displayNameInput, usernameCheck.username),
      password,
    });
  } catch (error) {
    if (error instanceof AccountAlreadyExistsError) {
      renderRegisterError(response, context, flow, input, "用户名已存在");
      return;
    }
    console.error("[local-account] create account failed", error);
    renderRegisterError(response, context, flow, input, "注册失败，请稍后再试");
    return;
  }

  if (flow && flow.status !== "ready") {
    completeFlowAndRedirect(response, context, flow, account, { redirectUri, redirect });
    return;
  }
  sendHtml(
    response,
    200,
    renderRegistrationSuccessPage({
      username: account.username,
    }),
  );
}

function redirectToWebDevOrigin(url, response, context) {
  if (!context.webDevOrigin) {
    sendJson(response, 404, { code: 404, msg: "web dev origin disabled" });
    return;
  }
  const target = new URL(`${context.webDevOrigin.replace(/\/$/u, "")}${url.pathname}`);
  target.search = url.search;
  sendRedirect(response, target.toString());
}

async function handleApiRequest(request, response, context) {
  const url = new URL(request.url ?? "/", context.apiOrigin);
  const { pathname } = url;
  const method = request.method ?? "GET";

  if (pathname === "/health" && method === "GET") {
    sendJson(response, 200, { ok: true, service: "zcode-local-account" });
    return;
  }
  if (pathname.startsWith("/gateway/v1/") && context.gatewayHandler) {
    await context.gatewayHandler({ request, response, url });
    return;
  }
  if (CLIENT_API_PATHS.has(pathname) && context.adminStore) {
    const handled = await handleClientApiRequest({ request, response, url, context });
    if (handled) {
      return;
    }
  }
  if (pathname === "/api/v1/oauth/cli/init" && method === "POST") {
    await handleInit(request, response, context);
    return;
  }
  if (pathname.startsWith("/api/v1/oauth/cli/poll/") && method === "GET") {
    handlePoll(request, response, url, context);
    return;
  }
  if (pathname.startsWith("/api/v1/oauth/cli/callback/") && method === "GET") {
    handleWebCallback(url, response, context);
    return;
  }
  if (pathname === "/api/v1/oauth/token" && method === "POST") {
    await handleTokenExchange(request, response, context);
    return;
  }
  if (pathname === "/api/v1/oauth/profile" && method === "GET") {
    const payload = readLocalAccountToken(readBearer(request), { now: context.now() });
    if (!payload) {
      sendJson(response, 401, { code: 401, msg: "unauthorized" });
      return;
    }
    sendJson(response, 200, {
      code: 0,
      data: {
        user: {
          user_id: payload.sub,
          name: payload.name,
          email: payload.email,
          avatar: "",
        },
      },
    });
    return;
  }
  if (pathname === "/api/oauth/userinfo" && method === "GET") {
    const payload = readLocalAccountToken(readBearer(request), { now: context.now() });
    if (!payload) {
      sendJson(response, 401, { code: 401, msg: "unauthorized" });
      return;
    }
    sendJson(response, 200, {
      code: 0,
      data: {
        sub: payload.sub,
        name: payload.name,
        preferred_username: payload.name,
        email: payload.email,
        picture: "",
      },
      sub: payload.sub,
      name: payload.name,
      email: payload.email,
    });
    return;
  }
  if (pathname === "/api/auth/z/login" && method === "POST") {
    const body = await readJsonBody(request);
    const payload = readLocalAccountToken(typeof body.token === "string" ? body.token : "", {
      now: context.now(),
    });
    if (!payload) {
      sendJson(response, 401, { code: 401, msg: "invalid token" });
      return;
    }
    const businessToken = createLocalAccountToken({
      userId: payload.sub,
      name: payload.name,
      email: payload.email,
      typ: "business",
      now: context.now(),
    });
    sendJson(response, 200, {
      code: 0,
      data: { access_token: businessToken, expires_in: TOKEN_TTL_SECONDS },
    });
    return;
  }
  if (pathname === "/api/biz/customer/getCustomerInfo" && method === "GET") {
    const payload = readLocalAccountToken(readRawAuthorization(request), {
      now: context.now(),
    });
    if (!payload) {
      sendJson(response, 401, { code: 401, msg: "unauthorized" });
      return;
    }
    sendJson(response, 200, {
      code: 0,
      data: {
        customerNumber: payload.sub,
        customerName: payload.name,
        avatar: "",
      },
    });
    return;
  }
  if (pathname === "/app/oauth/login" && method === "GET") {
    // 桌面端和 Web 端都靠各自客户端的 poll 完成登录；这里只提示成功，
    // 不自动拉起 zcode://，避免 Web 登录后误跳桌面端。
    sendHtml(response, 200, renderLoginCompletePage());
    return;
  }
  if (pathname === "/login" && method === "GET") {
    handleLegacyLoginGet(url, response);
    return;
  }
  if (pathname === "/login" && method === "POST") {
    await handleLegacyLoginPost(request, response, context);
    return;
  }
  if (WEB_CALLBACK_PATHS.has(pathname) && method === "GET") {
    redirectToWebDevOrigin(url, response, context);
    return;
  }
  if (pathname === "/" && method === "GET") {
    sendHtml(
      response,
      200,
      renderPage(
        "Zcode-Plus 本地账号服务",
        `<h1>Zcode-Plus 本地账号服务</h1>
<p>API listener 正在运行。</p>
<p class="hint">首次配置请查看终端打印的环境变量，并写入仓库根 .env.development.local。</p>`,
      ),
    );
    return;
  }
  sendJson(response, 404, { code: 404, msg: "not found" });
}

async function handleAuthorizeRequest(request, response, context) {
  const url = new URL(request.url ?? "/", context.authorizeOrigin);
  const { pathname } = url;
  const method = request.method ?? "GET";

  if (pathname === "/health" && method === "GET") {
    sendJson(response, 200, { ok: true, service: "zcode-local-account-authorize" });
    return;
  }
  if (AUTHORIZE_PATHS.has(pathname) && method === "GET") {
    handleAuthorizeGet(url, response, context);
    return;
  }
  if (AUTHORIZE_PATHS.has(pathname) && method === "POST") {
    await handleAuthorizePost(request, response, context);
    return;
  }
  if (REGISTER_PATHS.has(pathname) && method === "GET") {
    handleRegisterGet(url, response, context);
    return;
  }
  if (REGISTER_PATHS.has(pathname) && method === "POST") {
    await handleRegisterPost(request, response, context);
    return;
  }
  if (pathname === "/login" && method === "GET") {
    handleLegacyLoginGet(url, response);
    return;
  }
  if (pathname === "/login" && method === "POST") {
    await handleLegacyLoginPost(request, response, context);
    return;
  }
  if (pathname === "/" && method === "GET") {
    sendHtml(
      response,
      200,
      renderPage(
        "Zcode-Plus 本地账号服务",
        `<h1>Zcode-Plus 本地账号服务</h1>
<p>Authorize listener 正在运行。</p>
<p class="hint">授权页由桌面端或 Web 远控页发起登录后自动打开。</p>`,
      ),
    );
    return;
  }
  sendJson(response, 404, { code: 404, msg: "not found" });
}

export async function startLocalAccountService(options = {}) {
  const apiHost = options.apiHost ?? "127.0.0.1";
  const authorizeProtocol = options.authorizeProtocol ?? "https";
  const adminProtocol = options.adminProtocol ?? DEFAULT_ADMIN_PROTOCOL;
  const adminHost = options.adminHost ?? apiHost;
  const certDir = options.certDir ?? resolve(REPO_ROOT, ".local-account");
  const now = options.now ?? Date.now;
  const ownsAccountStore = !options.accountStore;
  const resolvedDatabaseUrl = ownsAccountStore
    ? resolveDatabaseUrl({ databaseUrl: options.databaseUrl })
    : undefined;
  const accountStore =
    options.accountStore ?? createPostgresAccountStore({ databaseUrl: resolvedDatabaseUrl });

  try {
    await accountStore.ensureSchema();
  } catch (error) {
    if (ownsAccountStore) {
      await accountStore.close();
    }
    throw new Error(
      `初始化账号数据库失败：${error instanceof Error ? error.message : String(error)}。请确认 PostgreSQL 已启动并执行 pnpm dev:local-account:db:init。`,
    );
  }

  const adminRuntime = createLocalAccountAdminRuntime({ accountStore, options, certDir, now });
  const {
    enabled: adminEnabled,
    adminStores,
    adminService,
    adminAuth,
    secretCipher,
    gatewayHandler,
    clientStore,
    quotaStore,
  } = adminRuntime;

  const context = {
    apiOrigin: "",
    authorizeOrigin: "",
    adminOrigin: "",
    webDevOrigin:
      options.webDevOrigin === undefined ? DEFAULT_WEB_DEV_ORIGIN : options.webDevOrigin,
    allowRegistration: options.allowRegistration !== false,
    now,
    accountStore,
    adminStore: adminStores?.adminStore ?? null,
    modelConfigStore: adminStores?.modelConfigStore ?? null,
    usageStore: adminStores?.usageStore ?? null,
    quotaStore: quotaStore ?? null,
    clientStore,
    secretCipher,
    gatewayHandler,
    flowStore: createLocalAccountFlowStore({ now }),
    oneTimeCodes: createOneTimeCodeStore({ ttlMs: ONE_TIME_CODE_TTL_MS, now }),
    loginLimiter: createAttemptLimiter({
      windowMs: LOGIN_RATE_WINDOW_MS,
      maxAttempts: LOGIN_RATE_MAX_ATTEMPTS,
      now,
    }),
    registrationLimiter: createAttemptLimiter({
      windowMs: REGISTER_RATE_WINDOW_MS,
      maxAttempts: REGISTER_RATE_MAX_ATTEMPTS,
      now,
    }),
  };

  const apiServer = createHttpServer((request, response) => {
    handleApiRequest(request, response, context).catch((error) => {
      if (!response.headersSent) {
        sendJson(response, 500, {
          code: 500,
          msg: error instanceof Error ? error.message : String(error),
        });
      } else {
        response.destroy();
      }
    });
  });

  const needsTls = authorizeProtocol === "https" || (adminEnabled && adminProtocol === "https");
  let tls = null;
  if (needsTls) {
    tls = ensureLocalCertificate(certDir, options.certificateOptions);
  }
  const authorizeHandler = (request, response) => {
    handleAuthorizeRequest(request, response, context).catch((error) => {
      console.error("[local-account] authorize handler failed", error);
      if (!response.headersSent) {
        sendHtml(response, 500, renderErrorPage("本地账号服务内部错误"));
      } else {
        response.destroy();
      }
    });
  };
  const authorizeServer =
    authorizeProtocol === "https"
      ? createHttpsServer({ cert: tls.cert, key: tls.key }, authorizeHandler)
      : createHttpServer(authorizeHandler);

  let adminServer = null;
  if (adminEnabled && adminAuth && adminService) {
    const adminHandler = createAdminHandler({
      adminAuth,
      adminService,
      secureCookies: adminProtocol === "https",
    });
    adminServer =
      adminProtocol === "https"
        ? createHttpsServer({ cert: tls.cert, key: tls.key }, adminHandler)
        : createHttpServer(adminHandler);
  }

  try {
    await listen(apiServer, options.apiPort ?? DEFAULT_API_PORT, apiHost);
    await listen(authorizeServer, options.authorizePort ?? DEFAULT_AUTHORIZE_PORT, apiHost);
    if (adminServer) {
      await listen(adminServer, options.adminPort ?? DEFAULT_ADMIN_PORT, adminHost);
    }
  } catch (error) {
    await Promise.allSettled(
      [apiServer, authorizeServer, adminServer]
        .filter(Boolean)
        .map((server) => closeServer(server)),
    );
    if (ownsAccountStore) {
      await accountStore.close();
    }
    if (error && typeof error === "object" && error.code === "EADDRINUSE") {
      throw new Error(
        "端口已被占用：请关闭占用进程，或用 --api-port/--authorize-port/--admin-port 指定其他端口。",
      );
    }
    throw error;
  }

  const originHost = formatHostForOrigin(apiHost);
  context.apiOrigin = `http://${originHost}:${apiServer.address().port}`;
  context.authorizeOrigin = `${authorizeProtocol}://${originHost}:${authorizeServer.address().port}`;
  if (adminServer) {
    context.adminOrigin = `${adminProtocol}://${formatHostForOrigin(adminHost)}:${adminServer.address().port}`;
  }

  let retentionTimer = null;
  if (adminService) {
    const purge = () => {
      void adminService.purgeExpiredData().catch((error) => {
        console.error(
          "[local-account] retention purge failed",
          error instanceof Error ? error.message : String(error),
        );
      });
    };
    purge();
    retentionTimer = setInterval(purge, 24 * 60 * 60 * 1000);
    retentionTimer.unref?.();
  }

  return {
    apiOrigin: context.apiOrigin,
    authorizeOrigin: context.authorizeOrigin,
    adminOrigin: context.adminOrigin || undefined,
    accountStore,
    adminStore: adminStores?.adminStore,
    modelConfigStore: adminStores?.modelConfigStore,
    usageStore: adminStores?.usageStore,
    quotaStore: quotaStore ?? undefined,
    adminService: adminService ?? undefined,
    database: resolvedDatabaseUrl ? describeDatabaseUrl(resolvedDatabaseUrl) : undefined,
    certificate: tls,
    async close() {
      if (retentionTimer) {
        clearInterval(retentionTimer);
      }
      await Promise.allSettled(
        [apiServer, authorizeServer, adminServer]
          .filter(Boolean)
          .map((server) => closeServer(server)),
      );
      if (ownsAccountStore) {
        await accountStore.close();
      }
    },
  };
}
