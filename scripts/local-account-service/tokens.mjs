/**
 * 本地账号服务的 token 工具（仅开发）。
 * 契约见 docs/oauth/local-account-service.md。
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const TOKEN_TTL_SECONDS = 24 * 60 * 60;

// 固定开发密钥：服务重启后仍能校验上次登录写入的 token，便于验证缓存会话恢复。
// 仅用于本机开发；不要把本服务或密钥带到共享网络与生产环境。
const TOKEN_SECRET = "zcode-local-account-service.dev-secret";

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function signTokenData(data) {
  return createHmac("sha256", TOKEN_SECRET).update(data).digest("base64url");
}

export function createLocalAccountToken(options) {
  const { userId, name, email, typ = "zcode", now = Date.now(), tokenVersion = 0 } = options;
  const ttlSeconds = options.ttlSeconds ?? TOKEN_TTL_SECONDS;
  const issuedAt = Math.floor(now / 1000);
  const header = base64UrlJson({ alg: "HS256", typ: "JWT" });
  const payload = base64UrlJson({
    sub: userId,
    name,
    email,
    typ,
    tv: tokenVersion,
    iat: issuedAt,
    exp: issuedAt + ttlSeconds,
  });
  const data = `${header}.${payload}`;
  return `${data}.${signTokenData(data)}`;
}

export function readLocalAccountToken(token, options = {}) {
  if (typeof token !== "string") {
    return null;
  }
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts.some((part) => part === "")) {
    return null;
  }
  const [header, payload, signature] = parts;
  const expected = signTokenData(`${header}.${payload}`);
  if (signature.length !== expected.length) {
    return null;
  }
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  if (typeof parsed.sub !== "string" || !parsed.sub.trim()) {
    return null;
  }
  if (typeof parsed.exp === "number" && parsed.exp * 1000 <= (options.now ?? Date.now())) {
    return null;
  }
  return parsed;
}

export function issueLocalAccountTokens(account, now = Date.now()) {
  const base = {
    userId: account.userId,
    name: account.displayName,
    email: account.email || `${account.username}@local.invalid`,
    now,
    tokenVersion: account.tokenVersion ?? account.token_version ?? 0,
  };
  return {
    zcodeJwtToken: createLocalAccountToken({ ...base, typ: "zcode" }),
    zaiAccessToken: createLocalAccountToken({ ...base, typ: "access" }),
    bigmodelAccessToken: createLocalAccountToken({ ...base, typ: "bigmodel" }),
    bigmodelCustomerId: account.userId,
  };
}
