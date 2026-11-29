/** 管理端反馈附件下载：鉴权后从对象存储流式代理。 */
import { Readable } from "node:stream";
import { hasPermission } from "./admin-store.mjs";
import { sendErrorPage } from "./admin-page-routes.mjs";

const ATTACHMENT_PATH = /^\/admin\/feedback\/attachments\/(\d+)\/download$/u;

export async function handleAdminFeedbackAttachmentDownload({
  request,
  response,
  url,
  auth,
  context,
}) {
  // 先匹配路径，再校验方法：该处理器在管理端页面路由之前执行，
  // 若先按方法返回 405，会把所有 POST（如保存个人额度）都误判成附件下载。
  const match = ATTACHMENT_PATH.exec(url.pathname);
  if (!match) {
    return false;
  }
  if (request.method !== "GET") {
    sendErrorPage(response, 405, "方法不允许", "附件只支持下载。");
    return true;
  }
  if (!auth) {
    sendErrorPage(response, 401, "未登录", "请先登录管理端。");
    return true;
  }
  if (!hasPermission(auth.access, "feedback.read")) {
    sendErrorPage(response, 403, "没有权限", "当前账号没有查看反馈附件的权限。");
    return true;
  }
  const attachment = await context.adminService.getFeedbackAttachment(match[1]);
  if (!attachment) {
    sendErrorPage(response, 404, "附件不存在", "请刷新反馈详情后重试。");
    return true;
  }
  if (!context.objectStorage) {
    sendErrorPage(response, 503, "对象存储不可用", "请检查 MinIO 配置。");
    return true;
  }
  let upstream;
  try {
    upstream = await context.objectStorage.getObject(attachment.objectKey);
  } catch {
    sendErrorPage(response, 502, "附件读取失败", "对象存储暂时不可用，请稍后重试。");
    return true;
  }
  if (!upstream) {
    sendErrorPage(response, 404, "附件文件不存在", "对象存储中的文件已被清理。");
    return true;
  }
  response.writeHead(200, {
    "content-type": attachment.contentType || "application/octet-stream",
    "content-length": attachment.size,
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  if (!upstream.body) {
    response.end();
    return true;
  }
  const stream = Readable.fromWeb(upstream.body);
  stream.on("error", () => response.destroy());
  stream.pipe(response);
  return true;
}
