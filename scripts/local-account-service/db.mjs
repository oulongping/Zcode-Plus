/**
 * PostgreSQL 账号存储（仅开发）。
 * 连接与 schema 约定见 docs/oauth/local-account-service.md。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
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

const { Pool } = pg;
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const ACCOUNT_COLUMNS = `id, username, display_name, email, password_algo,
  password_salt, password_hash, password_params, disabled, token_version, last_login_at,
  created_by, created_at, updated_at`;

export function parseDotenv(content) {
  const values = {};
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const normalized = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const equalsIndex = normalized.indexOf("=");
    if (equalsIndex <= 0) {
      continue;
    }
    const key = normalized.slice(0, equalsIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) {
      continue;
    }
    let value = normalized.slice(equalsIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

export function loadLocalAccountEnvFiles(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const merged = {};
  for (const name of [".env", ".env.local", ".env.development.local"]) {
    const file = resolve(repoRoot, name);
    if (existsSync(file)) {
      Object.assign(merged, parseDotenv(readFileSync(file, "utf8")));
    }
  }
  return merged;
}

export function resolveDatabaseUrl(options = {}) {
  const env = options.env ?? process.env;
  const value =
    options.databaseUrl?.trim() ||
    env.LOCAL_ACCOUNT_DATABASE_URL?.trim() ||
    loadLocalAccountEnvFiles({ repoRoot: options.repoRoot }).LOCAL_ACCOUNT_DATABASE_URL?.trim();
  if (!value) {
    throw new Error(
      "缺少 LOCAL_ACCOUNT_DATABASE_URL。请设置 PostgreSQL 连接串，或写入仓库根 .env.development.local。",
    );
  }
  return value;
}

export function describeDatabaseUrl(databaseUrl) {
  try {
    const url = new URL(databaseUrl);
    if (url.password) {
      url.password = "***";
    }
    return url.toString();
  } catch {
    return "(invalid database url)";
  }
}

function readSchemaSql() {
  return readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
}

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : String(value ?? "");
}

function mapAccountRow(row) {
  return {
    id: row.id,
    userId: toUserId(row.id),
    username: row.username,
    displayName: row.display_name,
    email: row.email,
    password_algo: row.password_algo,
    password_salt: row.password_salt,
    password_hash: row.password_hash,
    password_params: row.password_params,
    disabled: row.disabled === true,
    tokenVersion: Number(row.token_version ?? 0),
    lastLoginAt: row.last_login_at ? toIsoString(row.last_login_at) : null,
    createdBy: row.created_by ?? null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function toPublicAccount(record) {
  return {
    id: record.id,
    userId: record.userId,
    username: record.username,
    displayName: record.displayName,
    email: record.email,
    disabled: record.disabled,
    tokenVersion: record.tokenVersion,
    lastLoginAt: record.lastLoginAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function createPostgresAccountStore(options = {}) {
  const pool =
    options.pool ?? new Pool({ connectionString: options.databaseUrl, max: options.max ?? 5 });

  const updatePasswordById = async (id, password, { bumpTokenVersion = true } = {}) => {
    const passwordCheck = validatePassword(password);
    if (!passwordCheck.ok) {
      throw new Error(passwordCheck.error);
    }
    const passwordMaterial = await hashPassword(password);
    const result = await pool.query(
      `UPDATE accounts
       SET password_algo = $2, password_salt = $3, password_hash = $4,
           password_params = $5,
           token_version = token_version + CASE WHEN $6 THEN 1 ELSE 0 END,
           updated_at = now()
       WHERE id = $1
       RETURNING ${ACCOUNT_COLUMNS}`,
      [
        id,
        passwordMaterial.algo,
        passwordMaterial.salt,
        passwordMaterial.hash,
        JSON.stringify(passwordMaterial.params),
        bumpTokenVersion,
      ],
    );
    if (!result.rows[0]) {
      throw new AccountNotFoundError(id);
    }
    return toPublicAccount(mapAccountRow(result.rows[0]));
  };

  const findByUsername = async (username) => {
    const result = await pool.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE username = $1`, [
      normalizeUsername(username),
    ]);
    return result.rows[0] ? mapAccountRow(result.rows[0]) : null;
  };

  return {
    pool,
    async ensureSchema() {
      await pool.query(readSchemaSql());
    },
    findByUsername,
    async getById(id) {
      const result = await pool.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = $1`, [
        id,
      ]);
      return result.rows[0] ? mapAccountRow(result.rows[0]) : null;
    },
    async listAccounts() {
      const result = await pool.query(
        `SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY created_at ASC`,
      );
      return result.rows.map((row) => toPublicAccount(mapAccountRow(row)));
    },
    async createAccount({ username, displayName, password, email = null, createdBy = null }) {
      const usernameCheck = validateUsername(username);
      if (!usernameCheck.ok) {
        throw new Error(usernameCheck.error);
      }
      const passwordCheck = validatePassword(password);
      if (!passwordCheck.ok) {
        throw new Error(passwordCheck.error);
      }
      const passwordMaterial = await hashPassword(password);
      try {
        const result = await pool.query(
          `INSERT INTO accounts
            (id, username, display_name, email, password_algo, password_salt, password_hash,
             password_params, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING ${ACCOUNT_COLUMNS}`,
          [
            createAccountId(),
            usernameCheck.username,
            resolveDisplayName(displayName, usernameCheck.username),
            email || null,
            passwordMaterial.algo,
            passwordMaterial.salt,
            passwordMaterial.hash,
            JSON.stringify(passwordMaterial.params),
            createdBy,
          ],
        );
        return toPublicAccount(mapAccountRow(result.rows[0]));
      } catch (error) {
        if (error && typeof error === "object" && error.code === "23505") {
          throw new AccountAlreadyExistsError(usernameCheck.username);
        }
        throw error;
      }
    },
    async markLogin(id) {
      await pool.query(`UPDATE accounts SET last_login_at = now() WHERE id = $1`, [id]);
    },
    async setDisabled(username, disabled) {
      const normalized = normalizeUsername(username);
      const result = await pool.query(
        `UPDATE accounts
         SET disabled = $2,
             token_version = token_version + CASE WHEN $2 THEN 1 ELSE 0 END,
             updated_at = now()
         WHERE username = $1
         RETURNING ${ACCOUNT_COLUMNS}`,
        [normalized, Boolean(disabled)],
      );
      if (!result.rows[0]) {
        throw new AccountNotFoundError(normalized);
      }
      return toPublicAccount(mapAccountRow(result.rows[0]));
    },
    async setDisabledById(id, disabled) {
      const result = await pool.query(
        `UPDATE accounts
         SET disabled = $2,
             token_version = token_version + CASE WHEN $2 THEN 1 ELSE 0 END,
             updated_at = now()
         WHERE id = $1
         RETURNING ${ACCOUNT_COLUMNS}`,
        [id, Boolean(disabled)],
      );
      if (!result.rows[0]) {
        throw new AccountNotFoundError(id);
      }
      return toPublicAccount(mapAccountRow(result.rows[0]));
    },
    async updatePassword(username, password) {
      const normalized = normalizeUsername(username);
      const account = await findByUsername(normalized);
      if (!account) {
        throw new AccountNotFoundError(normalized);
      }
      return updatePasswordById(account.id, password);
    },
    updatePasswordById,
    async bumpTokenVersion(id) {
      const result = await pool.query(
        `UPDATE accounts
         SET token_version = token_version + 1, updated_at = now()
         WHERE id = $1
         RETURNING ${ACCOUNT_COLUMNS}`,
        [id],
      );
      if (!result.rows[0]) {
        throw new AccountNotFoundError(id);
      }
      return toPublicAccount(mapAccountRow(result.rows[0]));
    },
    async close() {
      await pool.end();
    },
  };
}
