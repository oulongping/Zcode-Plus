/**
 * 本地账号服务的用户名/密码规则与 scrypt 哈希（仅开发）。
 * 规格见 docs/oauth/local-account-service.md。
 */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 256;
export const USERNAME_MAX_LENGTH = 64;
export const DISPLAY_NAME_MAX_LENGTH = 80;
export const SCRYPT_PARAMS = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64 });
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const DUMMY_SALT = Buffer.alloc(16, 0x5a);

function resolveScryptOptions(params) {
  return {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: Math.max(SCRYPT_MAXMEM, 128 * params.N * params.r),
  };
}

async function derive(password, salt, params) {
  const derived = await scrypt(password, salt, params.keylen, resolveScryptOptions(params));
  return Buffer.from(derived);
}

// 用户名不存在时也执行一次等价计算，避免通过响应时间枚举账号。
const DUMMY_HASH = await derive("zcode-local-account-dummy-password", DUMMY_SALT, SCRYPT_PARAMS);

export function normalizeUsername(raw) {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

export function validateUsername(raw) {
  const username = normalizeUsername(raw);
  if (!username) {
    return { ok: false, username, error: "请输入用户名" };
  }
  if (username.length > USERNAME_MAX_LENGTH) {
    return { ok: false, username, error: `用户名不能超过 ${USERNAME_MAX_LENGTH} 个字符` };
  }
  if (!/^[a-z0-9._-]+$/u.test(username)) {
    return { ok: false, username, error: "用户名只能包含字母、数字、点、下划线和短横线" };
  }
  return { ok: true, username };
}

export function validatePassword(password) {
  if (typeof password !== "string" || password.length < PASSWORD_MIN_LENGTH) {
    return { ok: false, error: `密码至少需要 ${PASSWORD_MIN_LENGTH} 个字符` };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, error: `密码不能超过 ${PASSWORD_MAX_LENGTH} 个字符` };
  }
  return { ok: true };
}

export function resolveDisplayName(raw, fallback) {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  const value = trimmed || fallback;
  return value.slice(0, DISPLAY_NAME_MAX_LENGTH);
}

export async function hashPassword(password, params = SCRYPT_PARAMS) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, params);
  return {
    algo: "scrypt",
    salt: salt.toString("base64url"),
    hash: hash.toString("base64url"),
    params: { ...params },
  };
}

/**
 * 始终执行一次 scrypt；账号不存在或禁用时返回 false，但不提前短路。
 * account 可以是数据库行（password_salt/password_hash/password_params）。
 */
export async function verifyPassword(password, account) {
  const hasStoredMaterial =
    account &&
    account.password_algo === "scrypt" &&
    typeof account.password_salt === "string" &&
    typeof account.password_hash === "string";
  const salt = hasStoredMaterial ? Buffer.from(account.password_salt, "base64url") : DUMMY_SALT;
  const expected = hasStoredMaterial ? Buffer.from(account.password_hash, "base64url") : DUMMY_HASH;
  const params =
    hasStoredMaterial && account.password_params && typeof account.password_params === "object"
      ? account.password_params
      : SCRYPT_PARAMS;
  let derived;
  try {
    derived = await derive(password, salt, params);
  } catch {
    return false;
  }
  const matches = derived.length === expected.length && timingSafeEqual(derived, expected);
  return Boolean(account && !account.disabled && matches);
}

export function createAccountId() {
  return randomBytes(16).toString("hex");
}

export function toUserId(accountId) {
  return `local-${accountId}`;
}
