/** 本地账号服务的 HTML 页面（仅开发）。 */

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderPage(title, body, options = {}) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f6f6f7; color: #1f2328; }
  main { width: min(420px, calc(100% - 32px)); padding: 28px; border: 1px solid #d8dee4; border-radius: 14px; background: #fff; box-shadow: 0 8px 28px rgb(0 0 0 / 8%); }
  main.wide { width: min(760px, calc(100% - 32px)); }
  h1 { margin: 0 0 12px; font-size: 20px; }
  h2 { margin: 20px 0 8px; font-size: 16px; }
  p { margin: 8px 0; }
  ul { margin: 8px 0; padding-left: 22px; }
  .hint { color: #59636e; font-size: 13px; }
  .error { color: #cf222e; font-size: 13px; }
  label { display: block; margin: 14px 0 6px; font-size: 13px; color: #59636e; }
  input, select, textarea { box-sizing: border-box; width: 100%; padding: 0 10px; border: 1px solid #d8dee4; border-radius: 8px; font: inherit; background: transparent; color: inherit; }
  input, select { height: 38px; }
  textarea { min-height: 160px; padding: 8px 10px; resize: vertical; }
  button, a.button { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; width: 100%; height: 40px; margin-top: 16px; border: 0; border-radius: 8px; background: #1f6feb; color: #fff; font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
  a.button:visited { color: #fff; }
  .link-row { display: flex; justify-content: center; gap: 6px; margin-top: 14px; font-size: 13px; color: #59636e; }
  .link-row a { color: #1f6feb; text-decoration: none; }
  .link-row a:hover { text-decoration: underline; }
  a.button.secondary { border: 1px solid #d8dee4; background: transparent; color: #1f2328; }
  .honeypot { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
  .success { color: #1a7f37; font-size: 13px; }
  @media (prefers-color-scheme: dark) {
    body { background: #0d1117; color: #e6edf3; }
    main { border-color: #30363d; background: #161b22; box-shadow: none; }
    .hint, label, .link-row { color: #8b949e; }
    input, select, textarea { border-color: #30363d; background: #0d1117; color: #e6edf3; }
    .error { color: #ff7b72; }
    .link-row a { color: #58a6ff; }
    a.button.secondary { border-color: #30363d; color: #e6edf3; }
    .success { color: #3fb950; }
  }
</style>
</head>
<body><main${options.wide ? ' class="wide"' : ""}>${body}</main></body>
</html>`;
}

export function renderSuccessPage(message) {
  return renderPage(
    "Zcode-Plus 本地登录",
    `<h1>登录完成</h1><p>${escapeHtml(message)}</p><p class="hint">可以关闭此页面，返回 Zcode-Plus。桌面端会自动完成登录。</p>`,
  );
}

export function renderErrorPage(message) {
  return renderPage(
    "Zcode-Plus 本地登录",
    `<h1>无法登录</h1><p>${escapeHtml(message)}</p><p class="hint">请回到 Zcode-Plus 重新发起登录。</p>`,
  );
}

function hiddenFields({ flow, state, redirectUri, redirect }) {
  return `<input type="hidden" name="flow" value="${escapeHtml(flow?.id ?? "")}">
  <input type="hidden" name="state" value="${escapeHtml(state ?? "")}">
  <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri ?? "")}">
  <input type="hidden" name="redirect" value="${escapeHtml(redirect ?? "")}">`;
}

export function renderLoginForm({
  flow,
  state,
  redirectUri,
  redirect,
  username = "",
  error,
  registrationHref,
  action = "/authorize",
  extraHidden = "",
}) {
  return renderPage(
    "Zcode-Plus 本地登录",
    `<h1>本地账号登录</h1>
<p class="hint">使用本地账号服务登录。账号由 CLI 创建，或在此注册。</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<form method="post" action="${escapeHtml(action)}">
  ${hiddenFields({ flow, state, redirectUri, redirect })}
  ${extraHidden}
  <label for="username">用户名</label>
  <input id="username" name="username" value="${escapeHtml(username)}" maxlength="64" autocomplete="username" autofocus>
  <label for="password">密码</label>
  <input id="password" name="password" type="password" maxlength="256" autocomplete="current-password">
  <button type="submit">登录</button>
</form>
${registrationHref ? `<div class="link-row"><span>还没有账号？</span><a href="${escapeHtml(registrationHref)}">注册账号</a></div>` : ""}`,
  );
}

export function renderRegisterForm({
  flow,
  state,
  redirectUri,
  redirect,
  username = "",
  displayName = "",
  error,
  loginHref,
}) {
  return renderPage(
    "Zcode-Plus 注册本地账号",
    `<h1>注册本地账号</h1>
<p class="hint">这是开发用的本地账号服务，账号只保存在本机 PostgreSQL。</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/register">
  ${hiddenFields({ flow, state, redirectUri, redirect })}
  <label for="username">用户名</label>
  <input id="username" name="username" value="${escapeHtml(username)}" maxlength="64" autocomplete="username" autofocus>
  <label for="display_name">显示名（可选）</label>
  <input id="display_name" name="display_name" value="${escapeHtml(displayName)}" maxlength="80" autocomplete="nickname">
  <label for="password">密码</label>
  <input id="password" name="password" type="password" maxlength="256" autocomplete="new-password">
  <label for="confirm_password">确认密码</label>
  <input id="confirm_password" name="confirm_password" type="password" maxlength="256" autocomplete="new-password">
  <button type="submit">注册并登录</button>
</form>
${loginHref ? `<div class="link-row"><span>已有账号？</span><a href="${escapeHtml(loginHref)}">返回登录</a></div>` : ""}`,
  );
}

export function renderRegistrationSuccessPage({ username, loginHref }) {
  return renderPage(
    "Zcode-Plus 本地账号已创建",
    `<h1>账号已创建</h1>
<p>账号 <strong>${escapeHtml(username)}</strong> 已创建，可以返回 Zcode-Plus 登录。</p>
${loginHref ? `<a class="button" href="${escapeHtml(loginHref)}">去登录</a>` : ""}`,
  );
}

export function renderLoginCompletePage() {
  return renderPage(
    "Zcode-Plus 本地登录",
    `<h1>登录成功</h1>
<p>本地账号服务已完成登录，原来的 Zcode-Plus 页面会自动更新。</p>
<p class="hint">这是一个独立标签页，可以直接关闭。</p>`,
  );
}
