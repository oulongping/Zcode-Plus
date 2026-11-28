/** BigModel Web 旧入口的账号密码登录页与一次性 code 签发。 */
import { authenticate } from "./auth.mjs";
import { readFormBody, sendHtml, sendRedirect } from "./http-utils.mjs";
import { escapeHtml, renderErrorPage, renderLoginForm, renderSuccessPage } from "./pages.mjs";

export function handleLegacyLoginGet(url, response) {
  const redirect = url.searchParams.get("redirect")?.trim() ?? "";
  const state = url.searchParams.get("state")?.trim() ?? "";
  const appId = url.searchParams.get("appId")?.trim() ?? "";
  sendHtml(
    response,
    200,
    renderLoginForm({
      flow: null,
      state,
      redirectUri: "",
      redirect,
      action: "/login",
      extraHidden: `<input type="hidden" name="app_id" value="${escapeHtml(appId)}">`,
    }),
  );
}

export async function handleLegacyLoginPost(request, response, context) {
  const form = await readFormBody(request);
  const redirect = form.get("redirect")?.trim() ?? "";
  const state = form.get("state")?.trim() ?? "";
  const username = form.get("username")?.trim() ?? "";
  const result = await authenticate(context, request, username, form.get("password"));
  if (!result.ok) {
    sendHtml(
      response,
      200,
      renderLoginForm({
        flow: null,
        state,
        redirectUri: "",
        redirect,
        username,
        error: result.error,
        action: "/login",
      }),
    );
    return;
  }
  if (!redirect) {
    sendHtml(response, 200, renderSuccessPage(`本地账号服务已登录：${result.account.displayName}`));
    return;
  }
  let target;
  try {
    target = new URL(redirect);
  } catch {
    sendHtml(response, 400, renderErrorPage("回调地址无效，请回到 Zcode-Plus 重新发起登录。"));
    return;
  }
  const code = context.oneTimeCodes.issue(result.account);
  target.searchParams.set("authCode", code);
  target.searchParams.set("code", code);
  if (state) {
    target.searchParams.set("state", state);
  }
  sendRedirect(response, target.toString());
}
