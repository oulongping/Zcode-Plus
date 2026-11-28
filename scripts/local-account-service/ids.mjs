/** 管理后端使用的随机 ID、token 与哈希工具。 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

export function createId(prefix) {
  return `${prefix}-${randomBytes(12).toString("hex")}`;
}

export function createOpaqueToken(prefix = "") {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

export function hashToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

export function createRequestId() {
  return randomUUID();
}
