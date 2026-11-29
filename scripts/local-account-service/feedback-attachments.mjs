/** 反馈附件上传：文件写入 MinIO，元数据写入 feedback_attachments。 */
import { randomBytes } from "node:crypto";
import { extname } from "node:path";
import { readClientIp, readRawBody, sendJson } from "./http-utils.mjs";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
const MAX_FILES_PER_DRAFT = 5;
const DRAFT_PATTERN = /^[a-f0-9]{16,64}$/u;
const FILE_NAME_PATTERN = /^[A-Za-z0-9._ -]{1,160}$/u;

const ALLOWED_EXTENSIONS = {
  ".gif": { contentType: "image/gif", maxBytes: MAX_IMAGE_BYTES },
  ".jpeg": { contentType: "image/jpeg", maxBytes: MAX_IMAGE_BYTES },
  ".jpg": { contentType: "image/jpeg", maxBytes: MAX_IMAGE_BYTES },
  ".json": { contentType: "application/json", maxBytes: MAX_TEXT_BYTES },
  ".log": { contentType: "text/plain; charset=utf-8", maxBytes: MAX_TEXT_BYTES },
  ".png": { contentType: "image/png", maxBytes: MAX_IMAGE_BYTES },
  ".txt": { contentType: "text/plain; charset=utf-8", maxBytes: MAX_TEXT_BYTES },
  ".webp": { contentType: "image/webp", maxBytes: MAX_IMAGE_BYTES },
  ".zip": { contentType: "application/zip", maxBytes: MAX_ARCHIVE_BYTES },
};

function readDraftId(request) {
  const raw = String(request.headers["x-draft-id"] ?? "")
    .trim()
    .toLowerCase();
  return DRAFT_PATTERN.test(raw) ? raw : randomBytes(16).toString("hex");
}

function readFileName(request, extension) {
  let decoded = "";
  try {
    decoded = decodeURIComponent(String(request.headers["x-file-name"] ?? ""));
  } catch {
    decoded = "";
  }
  const baseName = decoded.replace(/^.*[\\/]/u, "").trim();
  if (!baseName || !FILE_NAME_PATTERN.test(baseName)) {
    return `attachment${extension}`;
  }
  return baseName;
}

function sendError(response, status, message) {
  sendJson(response, status, { code: status, msg: message });
}

export async function handleFeedbackAttachmentUpload({ request, response, context }) {
  if (!context.objectStorage) {
    sendError(response, 503, "对象存储未配置");
    return;
  }
  const ip = readClientIp(request);
  if (context.feedbackAttachmentLimiter.isBlocked(ip)) {
    sendError(response, 429, "附件上传过于频繁，请稍后再试");
    return;
  }
  context.feedbackAttachmentLimiter.recordFailure(ip);

  const draftId = readDraftId(request);
  const existing = await context.feedbackStore.countAttachments({ draftId });
  if (existing >= MAX_FILES_PER_DRAFT) {
    sendError(response, 400, `每条反馈最多上传 ${MAX_FILES_PER_DRAFT} 个附件`);
    return;
  }

  let content;
  try {
    content = await readRawBody(request, { maxBytes: MAX_ARCHIVE_BYTES });
  } catch {
    sendError(response, 413, "附件过大");
    return;
  }
  if (content.length === 0) {
    sendError(response, 400, "附件内容为空");
    return;
  }

  let fileName = "";
  let extension = "";
  try {
    const decodedName = decodeURIComponent(String(request.headers["x-file-name"] ?? ""));
    extension = extname(decodedName).toLowerCase();
  } catch {
    extension = "";
  }
  const rule = ALLOWED_EXTENSIONS[extension];
  if (!rule) {
    sendError(response, 400, "不支持的文件类型");
    return;
  }
  if (content.length > rule.maxBytes) {
    sendError(response, 413, `该类型附件不能超过 ${Math.floor(rule.maxBytes / 1024 / 1024)}MB`);
    return;
  }
  fileName = readFileName(request, extension);
  const objectKey = `feedback/${draftId}/${Date.now()}-${randomBytes(6).toString("hex")}${extension}`;
  const contentType = rule.contentType;

  try {
    await context.objectStorage.putObject(objectKey, content, contentType);
    const attachment = await context.feedbackStore.createAttachment({
      draftId,
      objectKey,
      fileName,
      contentType,
      size: content.length,
    });
    sendJson(response, 201, {
      code: 0,
      msg: "",
      data: {
        draftId,
        attachment: {
          id: attachment.id,
          fileName: attachment.fileName,
          contentType: attachment.contentType,
          size: attachment.size,
        },
      },
    });
  } catch (error) {
    console.error(
      "[local-account] feedback attachment upload failed",
      error instanceof Error ? error.message : String(error),
    );
    sendError(response, 503, "附件上传失败，请稍后再试");
  }
}
