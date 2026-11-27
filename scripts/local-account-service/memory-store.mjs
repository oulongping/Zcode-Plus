/**
 * 内存账号存储：协议测试和本地临时演示使用，不持久化。
 * 与 PostgreSQL 存储保持相同的公开字段和错误语义。
 */
import { AccountAlreadyExistsError, AccountNotFoundError } from "./errors.mjs";
import {
  createAccountId,
  hashPassword,
  normalizeUsername,
  resolveDisplayName,
  toUserId,
  validatePassword,
  validateUsername,
} from "./passwords.mjs";

function toPublicAccount(record) {
  return {
    id: record.id,
    userId: record.userId,
    username: record.username,
    displayName: record.displayName,
    email: record.email,
    disabled: record.disabled,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function createMemoryAccountStore() {
  const accounts = new Map();

  const createAccount = async ({ username, displayName, password, email = null }) => {
    const usernameCheck = validateUsername(username);
    if (!usernameCheck.ok) {
      throw new Error(usernameCheck.error);
    }
    const passwordCheck = validatePassword(password);
    if (!passwordCheck.ok) {
      throw new Error(passwordCheck.error);
    }
    if (accounts.has(usernameCheck.username)) {
      throw new AccountAlreadyExistsError(usernameCheck.username);
    }
    const now = new Date().toISOString();
    const passwordMaterial = await hashPassword(password);
    const id = createAccountId();
    const record = {
      id,
      userId: toUserId(id),
      username: usernameCheck.username,
      displayName: resolveDisplayName(displayName, usernameCheck.username),
      email: email || null,
      password_algo: passwordMaterial.algo,
      password_salt: passwordMaterial.salt,
      password_hash: passwordMaterial.hash,
      password_params: passwordMaterial.params,
      disabled: false,
      createdAt: now,
      updatedAt: now,
    };
    accounts.set(record.username, record);
    return toPublicAccount(record);
  };

  return {
    async ensureSchema() {},
    async findByUsername(username) {
      return accounts.get(normalizeUsername(username)) ?? null;
    },
    async listAccounts() {
      return [...accounts.values()]
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
        .map(toPublicAccount);
    },
    async createAccount(input) {
      return createAccount(input);
    },
    async setDisabled(username, disabled) {
      const record = accounts.get(normalizeUsername(username));
      if (!record) {
        throw new AccountNotFoundError(normalizeUsername(username));
      }
      record.disabled = Boolean(disabled);
      record.updatedAt = new Date().toISOString();
      return toPublicAccount(record);
    },
    async updatePassword(username, password) {
      const passwordCheck = validatePassword(password);
      if (!passwordCheck.ok) {
        throw new Error(passwordCheck.error);
      }
      const record = accounts.get(normalizeUsername(username));
      if (!record) {
        throw new AccountNotFoundError(normalizeUsername(username));
      }
      const passwordMaterial = await hashPassword(password);
      record.password_algo = passwordMaterial.algo;
      record.password_salt = passwordMaterial.salt;
      record.password_hash = passwordMaterial.hash;
      record.password_params = passwordMaterial.params;
      record.updatedAt = new Date().toISOString();
      return toPublicAccount(record);
    },
    async close() {},
  };
}
