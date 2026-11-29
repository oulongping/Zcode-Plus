-- Zcode-Plus 本地账号服务（开发用）表结构。
-- 由 `pnpm dev:local-account:db:init` 或服务启动时重复执行，只使用幂等 DDL。
-- 修改表结构时同步更新 schema_meta.schema_version，并在 migrations/ 增加编号脚本。
-- schema v2 增加管理控制面：RBAC、组织、模型配置推送、网关、用量、审计。
-- schema v4 增加私有化反馈表：feedback_submissions。
-- schema v5 增加反馈管理与内部插件市场权限。
-- schema v6 增加反馈附件与内部插件包元数据。
-- schema v7 增加反馈账号关联与状态变更通知。
-- schema v8 增加客户端安装包元数据（自动更新 feed 的 sha512/size 校验值）。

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

-- token_version 用于禁用、重置密码、强制下线后让已签发的 Zcode-Plus JWT 立即失效。
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_by TEXT;

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  role_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  rpm_limit INTEGER,
  daily_token_limit BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS permissions (
  permission_key TEXT PRIMARY KEY,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL REFERENCES permissions(permission_key) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  parent_id TEXT REFERENCES organizations(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS account_organizations (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (account_id, organization_id)
);

-- 一个账号最多属于一个主组织。
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_organizations_primary
  ON account_organizations (account_id)
  WHERE is_primary;

-- 组织/个人额度：organization 行是总额度池，account 行是从池中分配的个人额度。
-- period 只对组织行有意义；个人额度沿用主组织的周期。NULL 表示该项不限。
CREATE TABLE IF NOT EXISTS quotas (
  id TEXT PRIMARY KEY,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('organization', 'account')),
  subject_id TEXT NOT NULL,
  rpm_limit INTEGER,
  daily_token_limit BIGINT,
  period_token_limit BIGINT,
  period TEXT NOT NULL DEFAULT 'month' CHECK (period IN ('day', 'week', 'month')),
  credit_limit NUMERIC(20, 6),
  updated_by TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (subject_type, subject_id)
);

CREATE INDEX IF NOT EXISTS idx_quotas_subject ON quotas (subject_type, subject_id);

CREATE TABLE IF NOT EXISTS model_configs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', -- draft | published | archived
  revision INTEGER NOT NULL DEFAULT 0,
  config_json JSONB NOT NULL,
  created_by TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS model_config_revisions (
  id TEXT PRIMARY KEY,
  config_id TEXT NOT NULL REFERENCES model_configs(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  config_json JSONB NOT NULL,
  published_by TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (config_id, revision)
);

CREATE TABLE IF NOT EXISTS model_config_assignments (
  id TEXT PRIMARY KEY,
  config_id TEXT NOT NULL REFERENCES model_configs(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('global', 'organization', 'role', 'user')),
  target_id TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT REFERENCES accounts(id) ON DELETE SET NULL
);

-- 同一目标同时只能有一条生效中的推送；撤销后保留历史。
CREATE UNIQUE INDEX IF NOT EXISTS idx_model_config_assignment_active_target
  ON model_config_assignments (target_type, COALESCE(target_id, ''))
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS model_provider_secrets (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL,
  secret_hint TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider_id)
);

CREATE TABLE IF NOT EXISTS gateway_tokens (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 客户端在线记录：由认证后的客户端请求（配置轮询 / 用量上报 / 网关键换）按
-- X-Device-Mid + 账号 upsert。设备身份来自客户端自报，仅用于在线观测与软性封禁。
CREATE TABLE IF NOT EXISTS client_devices (
  device_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  last_ip TEXT,
  platform TEXT,
  app_version TEXT,
  os_version TEXT,
  client_language TEXT,
  client_timezone TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_usage_reported_at TIMESTAMPTZ,
  PRIMARY KEY (device_id, account_id)
);

-- 设备级封禁：与账号无关，命中后客户端 API 与网关键换返回 403。
CREATE TABLE IF NOT EXISTS client_blocked_devices (
  device_id TEXT PRIMARY KEY,
  reason TEXT,
  blocked_by TEXT,
  blocked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS usage_events (
  id BIGSERIAL PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  request_id TEXT,
  source TEXT NOT NULL DEFAULT 'client', -- gateway | client
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  total_tokens BIGINT NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  estimated BOOLEAN NOT NULL DEFAULT FALSE,
  status_code INTEGER,
  latency_ms INTEGER,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  idempotency_key TEXT NOT NULL UNIQUE,
  reported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 网关按模型定价折算的积分；客户端直连上报没有定价，保持 0。
ALTER TABLE usage_events
  ADD COLUMN IF NOT EXISTS credits NUMERIC(20, 6) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS usage_daily (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  usage_date DATE NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  total_tokens BIGINT NOT NULL DEFAULT 0,
  tool_calls BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, usage_date, provider_id, model_id)
);

ALTER TABLE usage_daily
  ADD COLUMN IF NOT EXISTS credits NUMERIC(20, 6) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  user_agent TEXT,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail_json JSONB,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- electron-updater 自建 feed 需要 sha512(base64) 与 size；上传或首次 feed 请求时计算并缓存。
CREATE TABLE IF NOT EXISTS client_package_metadata (
  object_key TEXT PRIMARY KEY,
  size BIGINT NOT NULL,
  sha512_base64 TEXT NOT NULL,
  etag TEXT,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 私有化反馈：替代官方反馈中心，表单与 JSON 提交共用同一张表。
CREATE TABLE IF NOT EXISTS feedback_submissions (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('bug', 'feature', 'other')),
  title TEXT,
  content TEXT NOT NULL,
  contact TEXT,
  locale TEXT,
  page_url TEXT,
  app_version TEXT,
  platform TEXT,
  ip TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_feedback_submissions_created
  ON feedback_submissions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_submissions_status
  ON feedback_submissions (status, created_at DESC);

-- 客户端提交时通过短时效 link token 关联登录账号；匿名表单保持 NULL。
ALTER TABLE feedback_submissions
  ADD COLUMN IF NOT EXISTS account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_feedback_submissions_account
  ON feedback_submissions (account_id, created_at DESC);

-- 管理端更新反馈状态后写入事件；客户端轮询未读事件并标记已读。
CREATE TABLE IF NOT EXISTS feedback_status_events (
  id BIGSERIAL PRIMARY KEY,
  submission_id BIGINT NOT NULL REFERENCES feedback_submissions(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'closed')),
  title TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_feedback_status_events_unread
  ON feedback_status_events (account_id, read_at, created_at DESC);

-- 反馈附件元数据；文件本体在 MinIO，提交前按 draft_id 暂存，提交后关联到反馈。
CREATE TABLE IF NOT EXISTS feedback_attachments (
  id BIGSERIAL PRIMARY KEY,
  draft_id TEXT NOT NULL,
  submission_id BIGINT REFERENCES feedback_submissions(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  content_type TEXT,
  size BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_feedback_attachments_draft
  ON feedback_attachments (draft_id, created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_attachments_submission
  ON feedback_attachments (submission_id, created_at);

-- 内部插件包元数据；文件本体在 MinIO，公开路由按 object_key 代理下载。
CREATE TABLE IF NOT EXISTS plugin_packages (
  id BIGSERIAL PRIMARY KEY,
  object_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  content_type TEXT,
  size BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  created_by TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_plugin_packages_created
  ON plugin_packages (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_events_account ON usage_events (account_id, reported_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_events_request ON usage_events (request_id);
CREATE INDEX IF NOT EXISTS idx_usage_events_model
  ON usage_events (provider_id, model_id, reported_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_daily_date ON usage_daily (usage_date, account_id);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_account ON admin_sessions (account_id);
CREATE INDEX IF NOT EXISTS idx_gateway_tokens_expires ON gateway_tokens (expires_at);
CREATE INDEX IF NOT EXISTS idx_gateway_tokens_account ON gateway_tokens (account_id);
CREATE INDEX IF NOT EXISTS idx_client_devices_last_seen ON client_devices (last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_devices_account
  ON client_devices (account_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_organizations_parent ON organizations (parent_id);
CREATE INDEX IF NOT EXISTS idx_account_organizations_org ON account_organizations (organization_id);
CREATE INDEX IF NOT EXISTS idx_model_config_assignments_config
  ON model_config_assignments (config_id);
CREATE INDEX IF NOT EXISTS idx_model_config_assignments_target
  ON model_config_assignments (target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_roles (role_id);
CREATE INDEX IF NOT EXISTS idx_role_permissions_permission ON role_permissions (permission_key);

INSERT INTO permissions (permission_key, description) VALUES
  ('admin.dashboard.read', '查看管理首页'),
  ('user.read', '查询用户'),
  ('user.create', '创建用户'),
  ('user.update', '编辑用户资料'),
  ('user.disable', '禁用或启用用户'),
  ('user.reset_password', '重置用户密码'),
  ('user.role.assign', '分配用户角色'),
  ('organization.read', '查询组织'),
  ('organization.write', '创建组织并管理成员'),
  ('session.revoke', '强制用户下线'),
  ('role.read', '查询角色'),
  ('role.write', '编辑角色与权限'),
  ('model_config.read', '查询模型配置'),
  ('model_config.write', '编辑模型配置'),
  ('model_config.publish', '发布、归档与回滚模型配置'),
  ('model_config.assign', '推送与撤销模型配置'),
  ('model_secret.write', '写入或轮换上游模型 Key'),
  ('gateway.manage', '管理网关限流和配额策略'),
  ('usage.read_self', '查看本人用量'),
  ('usage.read_all', '查看全部用量'),
  ('audit.read', '查看审计日志'),
  ('client.read', '查看客户端在线与设备信息'),
  ('client.manage', '禁用/解禁客户端设备、移除设备记录'),
  ('feedback.read', '查看客户端反馈'),
  ('feedback.manage', '处理客户端反馈'),
  ('plugin_marketplace.read', '查看内部插件市场'),
  ('plugin_marketplace.manage', '维护内部插件市场目录与资源'),
  ('client_packages.read', '查看客户端安装包'),
  ('client_packages.manage', '上传与删除客户端安装包')
ON CONFLICT (permission_key) DO UPDATE SET description = EXCLUDED.description;

INSERT INTO roles (id, role_key, name, description, is_system) VALUES
  ('role-admin', 'admin', '管理员', '拥有全部管理权限', TRUE),
  ('role-manager', 'manager', '运营管理员', '管理用户、查看用量与审计', TRUE),
  ('role-user', 'user', '普通用户', '客户端使用与查看本人用量', TRUE)
ON CONFLICT (role_key) DO UPDATE
  SET name = EXCLUDED.name, description = EXCLUDED.description, is_system = TRUE;

INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, p.permission_key
FROM roles r
CROSS JOIN permissions p
WHERE r.role_key = 'admin'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, p.permission_key
FROM roles r
JOIN permissions p ON p.permission_key = ANY (ARRAY[
  'admin.dashboard.read',
  'user.read',
  'user.update',
  'user.disable',
  'user.reset_password',
  'session.revoke',
  'role.read',
  'organization.read',
  'model_config.read',
  'usage.read_all',
  'audit.read',
  'client.read',
  'feedback.read',
  'feedback.manage',
  'plugin_marketplace.read',
  'client_packages.read'
])
WHERE r.role_key = 'manager'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, p.permission_key
FROM roles r
JOIN permissions p ON p.permission_key = ANY (ARRAY['usage.read_self', 'model_config.read'])
WHERE r.role_key = 'user'
ON CONFLICT DO NOTHING;

INSERT INTO admin_settings (key, value) VALUES
  ('retention_days', '{"audit":180,"usage":180}'::jsonb),
  ('client_presence', '{"activeMinutes":5,"idleMinutes":30}'::jsonb)
ON CONFLICT (key) DO NOTHING;

INSERT INTO schema_meta (key, value) VALUES ('schema_version', '8')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
