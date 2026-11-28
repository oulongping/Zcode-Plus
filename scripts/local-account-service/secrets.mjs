/**
 * 上游模型 Key 的本地加密（AES-256-GCM）。
 * 密钥优先读取 LOCAL_ACCOUNT_ADMIN_SECRET_KEY（32 字节 base64url/hex）；
 * 未配置时在 .local-account 目录生成 admin-secret.key（0600），不进入版本库。
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;

function decodeKey(raw) {
  const value = String(raw ?? "").trim();
  if (!value) {
    return null;
  }
  const hex = /^[0-9a-f]{64}$/iu.test(value) ? Buffer.from(value, "hex") : null;
  if (hex) {
    return hex;
  }
  const base64 = Buffer.from(value, "base64url");
  return base64.length === KEY_BYTES ? base64 : null;
}

function resolveKey({ keyDir, env = process.env }) {
  const rawEnv = env.LOCAL_ACCOUNT_ADMIN_SECRET_KEY;
  if (typeof rawEnv === "string" && rawEnv.trim()) {
    const fromEnv = decodeKey(rawEnv);
    if (!fromEnv) {
      throw new Error(
        "LOCAL_ACCOUNT_ADMIN_SECRET_KEY 格式无效：需要 32 字节 base64url 或 64 位 hex。",
      );
    }
    return fromEnv;
  }
  if (!keyDir) {
    throw new Error("缺少管理端加密密钥：请设置 LOCAL_ACCOUNT_ADMIN_SECRET_KEY 或传入 keyDir。");
  }
  const keyPath = resolve(keyDir, "admin-secret.key");
  if (existsSync(keyPath)) {
    const stored = decodeKey(readFileSync(keyPath, "utf8"));
    if (stored) {
      return stored;
    }
    throw new Error(`管理端加密密钥格式无效：${keyPath}`);
  }
  mkdirSync(keyDir, { recursive: true });
  const generated = randomBytes(KEY_BYTES);
  writeFileSync(keyPath, generated.toString("base64url"), { mode: 0o600 });
  return generated;
}

export function formatSecretHint(secret) {
  const value = String(secret ?? "");
  if (value.length <= 8) {
    return "****";
  }
  return `${value.slice(0, 3)}...${value.slice(-4)}`;
}

export function createSecretCipher(options = {}) {
  const key = resolveKey(options);

  return {
    encrypt(plaintext) {
      const value = String(plaintext ?? "");
      if (!value) {
        throw new Error("上游 Key 不能为空");
      }
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, iv);
      const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [
        "v1",
        iv.toString("base64url"),
        tag.toString("base64url"),
        encrypted.toString("base64url"),
      ].join(".");
    },
    decrypt(payload) {
      const parts = String(payload ?? "").split(".");
      if (parts.length !== 4 || parts[0] !== "v1") {
        throw new Error("上游 Key 密文格式无效");
      }
      const [, ivPart, tagPart, dataPart] = parts;
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivPart, "base64url"));
      decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(dataPart, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
