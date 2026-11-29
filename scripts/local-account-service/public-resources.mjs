/**
 * API listener 的公开资源路由：反馈、帮助页和内部插件市场。
 * 从 server.mjs 拆出，避免账号服务入口继续膨胀；这些路由都不依赖管理端存储。
 */
import { createAttemptLimiter } from "./limits.mjs";
import { sendHtml } from "./http-utils.mjs";
import { handleFeedbackAttachmentUpload } from "./feedback-attachments.mjs";
import { createFeedbackStore, handleFeedbackGet, handleFeedbackPost } from "./feedback.mjs";
import { handleHelpDocsAssetRequest } from "./help-docs.mjs";
import { isHelpPagePath, renderHelpPage } from "./help-pages.mjs";
import { createOptionalObjectStorage } from "./object-storage.mjs";
import { handleClientUpdateFeedRequest } from "./client-update-feed.mjs";
import { handleClientPackageRequest } from "./client-packages.mjs";
import { handlePluginPackageRequest } from "./plugin-packages.mjs";
import {
  handlePreinstalledToolsRequest,
  resolvePreinstalledToolsDirectory,
} from "./preinstalled-tools.mjs";
import {
  handlePluginMarketplaceRequest,
  resolvePluginMarketplaceSettings,
} from "./plugin-marketplace.mjs";

const FEEDBACK_RATE_WINDOW_MS = 60 * 60 * 1000;
const FEEDBACK_RATE_MAX_ATTEMPTS = 10;
const ATTACHMENT_RATE_MAX_ATTEMPTS = 20;

export function createPublicResourceStores({ accountStore, env, now }) {
  return {
    feedbackStore: createFeedbackStore({ accountStore, now }),
    pluginMarketplace: resolvePluginMarketplaceSettings({ env }),
    objectStorage: createOptionalObjectStorage({ env }),
    preinstalledToolsDir: resolvePreinstalledToolsDirectory({ env }),
  };
}

export function createPublicResourceContext({
  feedbackStore,
  pluginMarketplace,
  objectStorage,
  preinstalledToolsDir,
  now,
}) {
  return {
    feedbackStore,
    feedbackLimiter: createAttemptLimiter({
      windowMs: FEEDBACK_RATE_WINDOW_MS,
      maxAttempts: FEEDBACK_RATE_MAX_ATTEMPTS,
      now,
    }),
    feedbackAttachmentLimiter: createAttemptLimiter({
      windowMs: FEEDBACK_RATE_WINDOW_MS,
      maxAttempts: ATTACHMENT_RATE_MAX_ATTEMPTS,
      now,
    }),
    pluginMarketplace,
    objectStorage,
    preinstalledToolsDir,
    publicOrigin: "",
  };
}

/** 返回 true 表示已处理。 */
export async function handlePublicResourceRequest({ request, response, url, context, method }) {
  const { pathname } = url;
  if (pathname === "/feedback" && method === "GET") {
    handleFeedbackGet({ url, response });
    return true;
  }
  if (pathname === "/api/feedback" && method === "POST") {
    await handleFeedbackPost({ request, response, context });
    return true;
  }
  if (pathname === "/api/feedback/attachments" && method === "POST") {
    await handleFeedbackAttachmentUpload({ request, response, context });
    return true;
  }
  if (
    await handleHelpDocsAssetRequest({
      response,
      url,
      method,
    })
  ) {
    return true;
  }
  if (isHelpPagePath(pathname) && method === "GET") {
    const html = renderHelpPage(pathname);
    if (!html) {
      return false;
    }
    sendHtml(response, 200, html);
    return true;
  }
  if (
    await handleClientUpdateFeedRequest({
      request,
      response,
      url,
      context,
      method,
    })
  ) {
    return true;
  }
  if (await handleClientPackageRequest({ request, response, url, context })) {
    return true;
  }
  if (await handlePluginPackageRequest({ request, response, url, context })) {
    return true;
  }
  if (
    await handlePreinstalledToolsRequest({
      request,
      response,
      url,
      directory: context.preinstalledToolsDir,
      method,
    })
  ) {
    return true;
  }
  if (pathname.startsWith("/plugin-marketplace/") && (method === "GET" || method === "HEAD")) {
    return await handlePluginMarketplaceRequest({
      request,
      response,
      url,
      settings: context.pluginMarketplace,
      method,
    });
  }
  return false;
}
