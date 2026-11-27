-- ZCode 本地账号服务（开发用）表结构。
-- 由 `pnpm dev:local-account:db:init` 或服务启动时重复执行，只使用幂等 DDL。
-- 修改表结构时同步更新 schema_meta.schema_version，并在 migrations/ 增加编号脚本。

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  password_algo TEXT NOT NULL DEFAULT 'scrypt',
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_params JSONB NOT NULL,
  disabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_username ON accounts (username);

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO schema_meta (key, value) VALUES ('schema_version', '1')
ON CONFLICT (key) DO NOTHING;
