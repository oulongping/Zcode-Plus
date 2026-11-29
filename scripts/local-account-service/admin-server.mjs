/** Admin listener：HTTPS 管理页面与 JSON API 的统一入口。 */
import { handleAdminApi } from "./admin-api.mjs";
import { handleAdminAction } from "./admin-page-actions.mjs";
import { handleAdminFeedbackAttachmentDownload } from "./admin-feedback-download.mjs";
import {
  handleAdminLogin,
  handleAdminLogout,
  handleAdminPage,
  sendErrorPage,
} from "./admin-page-routes.mjs";
import { sendAdminError } from "./admin-http-utils.mjs";
import { ADMIN_ASSETS } from "./admin-ui/assets.mjs";
import { escapeHtml } from "./admin-layout.mjs";
import { sendHtml, sendJson, sendRedirect } from "./http-utils.mjs";

export const DEFAULT_ADMIN_PORT = 4782;
export const DEFAULT_ADMIN_PROTOCOL = "https";

function applySecurityHeaders(response) {
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("x-frame-options", "DENY");
  response.setHeader("referrer-policy", "no-referrer");
  response.setHeader(
    "content-security-policy",
    "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  );
}

async function route(request, response, context) {
  applySecurityHeaders(response);
  const url = new URL(request.url ?? "/", "http://admin.local");
  const { pathname } = url;

  if (pathname === "/health") {
    sendJson(response, 200, { ok: true, service: "zcode-local-account-admin" });
    return;
  }

  const asset = ADMIN_ASSETS[pathname];
  if (asset) {
    // 登录页也需要样式与主题脚本；静态资源不包含业务数据，放在鉴权之前。
    response.writeHead(200, {
      "content-type": asset.contentType,
      "cache-control": "no-cache",
    });
    response.end(asset.content);
    return;
  }

  const auth = await context.adminAuth.readSession(request);

  if (pathname === "/admin/login") {
    await handleAdminLogin(request, response, url, context, auth);
    return;
  }
  if (pathname === "/admin/logout") {
    await handleAdminLogout(request, response, auth, context);
    return;
  }
  if (pathname.startsWith("/admin/api/")) {
    await handleAdminApi({ request, response, url, auth, context });
    return;
  }
  if (
    await handleAdminFeedbackAttachmentDownload({
      request,
      response,
      url,
      auth,
      context,
    })
  ) {
    return;
  }

  if (!auth) {
    if (pathname === "/") {
      sendRedirect(response, "/admin/login", 302);
      return;
    }
    sendRedirect(
      response,
      `/admin/login?next=${encodeURIComponent(`${pathname}${url.search}`)}`,
      302,
    );
    return;
  }

  if (pathname === "/") {
    sendRedirect(response, "/admin", 302);
    return;
  }
  if (!pathname.startsWith("/admin")) {
    sendErrorPage(response, 404, "页面不存在", "请从管理首页进入。");
    return;
  }
  if (request.method !== "GET") {
    await handleAdminAction(request, response, url, auth, context);
    return;
  }
  await handleAdminPage(request, response, url, auth, context);
}

export function createAdminHandler(context) {
  return (request, response) => {
    route(request, response, context).catch((error) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (request.url?.startsWith("/admin/api/")) {
        sendAdminError(response, 500, message, "internal_error");
        return;
      }
      sendHtml(
        response,
        500,
        `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>管理端错误</title></head><body style="font:15px/1.6 -apple-system,sans-serif;padding:40px"><h1>管理端错误</h1><p>${escapeHtml(message)}</p></body></html>`,
      );
    });
  };
}
