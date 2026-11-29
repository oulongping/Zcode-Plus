# 本地账号管理后端（设计）

状态：已实现（P0-P2 后端与管理页；桌面端配置同步与客户端用量上报均已接入）。范围：私有局域网内部署，不用于公网 SaaS。

已确认方向：私有局域网、内置 OpenAI 兼容网关（Chat Completions + Responses + SSE）、管理员复用 `accounts` + 角色、模型配置默认锁定、按角色配置网关配额、审计/用量保留可配置（默认 180 天）、Admin HTTPS 使用自签名证书。

关联文档：[本地账号服务](../oauth/local-account-service.md) · [管理端 UI/UX 设计](./local-account-admin-ui-design.md)。

## 1. 目标

在现有本地账号服务（用户名 + 密码 + PostgreSQL）之上，增加一套管理控制面：

- 用户管理：创建、禁用、重置密码、分配角色、强制下线、查看使用情况。
- 角色与权限管理：RBAC，系统角色 + 自定义角色。
- 模型配置管理：管理员编辑模型供应商/模型清单，发布后按账号、角色或组织推送到客户端，并支持随时撤销。
- 使用详情：客户端上报用量，管理端按用户、模型、时间聚合。
- 审计：管理员操作、登录事件、配置发布、权限变更。

## 2. 非目标

- 不做公网多租户 SaaS、计费、发票、企业 SSO。
- 网关支持 OpenAI 兼容上游与 Anthropic Messages 上游；客户端统一通过 Chat Completions + Responses + SSE 访问，Anthropic 由网关翻译请求、响应和流式事件。Embedding 等按需后续扩展。
- 不替代客户端本地 App Usage；本地统计仍然保留。
- 不推送用户对话内容，只上报 token/工具调用等计数。

## 3. 架构

```text
┌─────────────────────┐     HTTPS + Cookie     ┌──────────────────────┐
│ Admin Browser       │ ─────────────────────► │ Admin listener 4782  │
│ 用户/角色/配置/用量   │                        │ 管理 API + 管理页面   │
└─────────────────────┘                        │ + OpenAI 兼容网关     │
                                               └──────────┬───────────┘
                                                          │
┌─────────────────────┐     HTTP + Bearer      ┌──────────▼───────────┐
│ ZCode Desktop/Web   │ ─────────────────────► │ Client API 4780/4743 │
│ 登录/配置同步/用量上报│                        │ 现有账号服务          │
│ 模型请求 ────────────┼── HTTPS + GatewayToken ─► /v1/chat/completions │
└─────────────────────┘                        └──────────┬───────────┘
                                                          │
                                                ┌─────────▼─────────┐
                                                │ PostgreSQL        │
                                                │ 账号/RBAC/配置/用量 │
                                                └───────────────────┘
                                                          │
                                                ┌─────────▼─────────┐
                                                │ 上游模型网关/厂商   │
                                                │ OpenAI 兼容        │
                                                └───────────────────┘
```

- 一个 Node 进程内启动两个 listener：现有 Client API（4780 HTTP + 4743 HTTPS）和新增 Admin listener（4782 HTTPS）。
- Admin listener 只面向浏览器，可以使用自签名 HTTPS；Client API 保持 HTTP，原因见现有规范（Host 清洗 `NODE_EXTRA_CA_CERTS`）。
- PostgreSQL 是管理事实源；客户端本地配置和 usage DB 是缓存/本地事实，通过同步协议与管理端对齐。
- 后续可把 Admin listener 拆成独立进程或独立包，接口不变。

## 4. 数据模型

在现有 `accounts` / `schema_meta` 基础上扩展。所有表由保留的 `scripts/local-account-service/schema.sql` 幂等创建，`schema_version` 当前为 `8`。

```sql
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_by TEXT;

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
  parent_id TEXT REFERENCES organizations(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS account_organizations (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (account_id, organization_id)
);

CREATE TABLE IF NOT EXISTS model_configs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', -- draft | published | archived
  revision INTEGER NOT NULL DEFAULT 1,
  config_json JSONB NOT NULL,
  created_by TEXT REFERENCES accounts(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS model_config_revisions (
  id TEXT PRIMARY KEY,
  config_id TEXT NOT NULL REFERENCES model_configs(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  config_json JSONB NOT NULL,
  published_by TEXT REFERENCES accounts(id),
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (config_id, revision)
);

CREATE TABLE IF NOT EXISTS model_config_assignments (
  id TEXT PRIMARY KEY,
  config_id TEXT NOT NULL REFERENCES model_configs(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL, -- global | organization | role | user
  target_id TEXT,            -- organization.id / role.id / account.id；global 为 NULL
  priority INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT REFERENCES accounts(id)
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
  actor_id TEXT REFERENCES accounts(id),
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

-- electron-updater feed 的 sha512(base64)/size 缓存；上传或首次 feed 请求时写入。
CREATE TABLE IF NOT EXISTS client_package_metadata (
  object_key TEXT PRIMARY KEY,
  size BIGINT NOT NULL,
  sha512_base64 TEXT NOT NULL,
  etag TEXT,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO admin_settings (key, value) VALUES
  ('retention_days', '{"audit":180,"usage":180}')
ON CONFLICT (key) DO NOTHING;
```

索引建议：

- `audit_logs(created_at DESC)`、`audit_logs(actor_id, created_at DESC)`
- `usage_events(account_id, reported_at DESC)`、`usage_events(idempotency_key)` 已唯一
- `usage_events(request_id)`、`usage_events(provider_id, model_id, reported_at DESC)`
- `usage_daily(usage_date, account_id)`
- `admin_sessions(expires_at)`、`admin_sessions(account_id)`
- `gateway_tokens(expires_at)`、`gateway_tokens(account_id)`
- `organizations(parent_id)`、`account_organizations(organization_id)`
- `model_config_assignments(config_id)`、`model_config_assignments(target_type, target_id)`
- `user_roles(role_id)`、`role_permissions(permission_key)`

### 权限种子

`permissions` 至少包含：

| 权限                                                                | 说明                         |
| ------------------------------------------------------------------- | ---------------------------- |
| `admin.dashboard.read`                                              | 查看管理首页                 |
| `user.read` / `user.create` / `user.update`                         | 用户查询、创建、编辑         |
| `user.disable` / `user.reset_password`                              | 禁用/启用、重置密码          |
| `user.role.assign`                                                  | 分配角色                     |
| `organization.read` / `organization.write`                          | 组织查询、创建与成员管理     |
| `session.revoke`                                                    | 强制下线                     |
| `role.read` / `role.write`                                          | 角色查询、编辑               |
| `model_config.read` / `model_config.write` / `model_config.publish` | 模型配置查询、编辑、发布     |
| `model_config.assign`                                               | 推送到账号/角色/组织、撤销   |
| `model_secret.write`                                                | 写入/轮换上游模型 Key        |
| `gateway.manage`                                                    | 管理网关限流和配额策略       |
| `usage.read_self` / `usage.read_all`                                | 查看本人/全部用量            |
| `audit.read`                                                        | 查看审计                     |
| `client.read` / `client.manage`                                     | 查看客户端在线信息、禁用设备 |
| `feedback.read` / `feedback.manage`                                 | 查看反馈、更新处理状态       |
| `plugin_marketplace.read` / `plugin_marketplace.manage`             | 查看、维护内部插件市场       |

系统角色：

- `admin`：全部权限，包含 `model_secret.write` 和 `gateway.manage`。
- `manager`：user.read/update/disable/reset、role.read、organization.read、model_config.read、usage.read_all、audit.read、client.read、feedback.read/manage、plugin_marketplace.read。
- `user`：usage.read_self、model_config.read。

## 5. 管理端认证

- 复用 `accounts`，但只有拥有 `admin` / `manager` 角色的账号才能登录管理端。
- `POST /admin/api/auth/login` 校验密码，创建 `admin_sessions`，返回 HttpOnly + SameSite=Lax Cookie；生产/私有部署使用 Secure Cookie。
- 所有写操作要求 `X-CSRF-Token`，token 与 session 绑定。
- 会话默认 8 小时，滑动续期；管理员可强制下线。
- 登录失败限流、失败审计；密码材料不写日志。
- 首个管理员通过 CLI 创建：
  `pnpm dev:local-account:user add --username admin --name "Admin" --role admin`

## 6. 模型配置推送

### 6.1 配置文档

```json
{
  "schemaVersion": 1,
  "revision": 12,
  "defaults": { "providerId": "corp-openai", "modelId": "gpt-4.1" },
  "providers": [
    {
      "providerId": "corp-openai",
      "displayName": "Corp OpenAI",
      "kind": "openai-compatible",
      "upstreamBaseUrl": "https://api.openai.com/v1",
      "upstreamSecretRef": "secret-corp-openai",
      "models": [
        {
          "modelId": "gpt-4.1",
          "displayName": "GPT-4.1",
          "apiType": "openai-chat-completions",
          "contextWindow": 128000,
          "maxOutputTokens": 16384,
          "inputFormat": {
            "supportsText": true,
            "supportsImage": true,
            "supportsVideo": false,
            "supportsAudio": false,
            "supportsPdf": true
          },
          "reasoningLevels": ["disabled", "low", "high"],
          "supportsToolCall": true,
          "capabilities": ["text", "image", "pdf", "tools", "reasoning"]
        }
      ],
      "enabled": true,
      "locked": true
    }
  ],
  "features": {}
}
```

- 管理端配置保存 `upstreamBaseUrl` 和 `upstreamSecretRef`；`/api/v1/client/config` 下发时替换为管理端网关地址和短期 token，客户端永远拿不到上游 Key。
- 上游 Key 存在 `model_provider_secrets`，AES-GCM 加密；管理 API 只返回 `secret_hint`（如 `sk-...abcd`），不回显完整值。
- `locked=true` 的 provider/model 不允许客户端本地修改；客户端设置页显示“由管理员配置”。
- 模型字段：`apiType`（`openai-chat-completions` / `openai-responses` / `anthropic-messages`）、`contextWindow`、`maxOutputTokens`、`inputFormat`（文本/图片/视频/音频/PDF）、`reasoningLevels`（空数组表示不支持思考）、`supportsToolCall`。`capabilities` 继续作为展示标签，缺省时由上述字段派生。
- `apiType` 表示网关到上游的协议：OpenAI 兼容上游按 chat/responses 转发；`anthropic-messages` 时客户端仍调用 `/gateway/v1/chat/completions`，由网关翻译成 `/v1/messages` 并把响应/SSE 翻译回 OpenAI 格式。Anthropic Base URL 建议配置到 `/v1`。
- 发布流程：草稿 → 发布（写 `model_config_revisions`、revision+1）→ 客户端下次同步生效。
- 支持回滚到历史 revision。

#### 6.1.1 推送目标与撤销

- 目标类型：`global` / `organization` / `role` / `user`。
- 同一目标同时只允许一条生效中的推送（`revoked_at IS NULL` 的唯一索引）；替换配置时先撤销旧分配再创建新分配。
- 解析优先级：`user` > `organization` > `role` > `global`。
  - 用户属于多个组织或拥有多个角色时，在对应层级内按 `priority` 降序、`updated_at` 降序取第一条。
  - v1 组织按直接成员匹配，不自动继承父组织。
- 撤销：
  - `POST /admin/api/model-config-assignments/:id/revoke` 软撤销单条推送，保留历史。
  - `POST /admin/api/model-configs/:id/archive` 归档配置，等价于撤销它所有生效中的分配。
  - 撤销后重新计算用户的有效配置；有效配置变化会改变 `/api/v1/client/config` 的 ETag。
  - 客户端在下一轮同步（默认 60 秒内）清空被撤销配置对应的本地模型列表，回退到更宽泛的分配或本地 provider；不需要重新发布配置。
- 管理端提供“某用户当前生效配置”预览：
  `GET /admin/api/users/:id/effective-model-config`，返回命中的 assignment、config、revision 和回退链。

### 6.2 内置 OpenAI 兼容网关

- 入口挂在 Client API listener（4780）的 `/gateway/v1/*`：
  - `POST /gateway/v1/chat/completions`，支持 `stream=true` 的 SSE 透传。
  - `POST /gateway/v1/responses`，支持 Responses API 及流式事件。
  - `GET /gateway/v1/models`，返回当前用户被允许的模型清单。
  - Anthropic Messages 通过 `/gateway/v1/chat/completions` 入口转换为上游 `/v1/messages`；Responses 入口对 Anthropic 模型返回 400。
- 鉴权：`Authorization: Bearer <gatewayToken>`。token 由 `POST /api/v1/gateway/token` 用 ZCode JWT 换取，15 分钟有效，存 `gateway_tokens`（只存 hash，可撤销）。
- 路由：按 `model` 找到 provider/model；校验用户是否被分配该模型；从 `model_provider_secrets` 取上游 Key，转发到 `upstreamBaseUrl`。
- 透传：请求体只做必要字段校验和 `stream_options.include_usage` 注入；不修改消息内容；SSE 分块原样转发。
- 用量：从上游响应 `usage.prompt_tokens/completion_tokens` 记录 `usage_events`，同时记录 `request_id`、`status_code`、`latency_ms`；流式请求在结束 chunk 读取 usage，缺失时按字符数估算并标记 `estimated=true`。
- 错误：401 token 无效、403 模型未授权、404 未知模型、429 限流、502 上游错误；统一返回 OpenAI 风格错误结构。
- 隐私：网关不记录 prompt、回复、文件或工具参数，只记录计数、模型、延迟和状态。

#### 6.2.1 额度体系（组织池 + 个人分配）

账号套餐模型不再依赖 Z.AI/BigModel 官方站点或 `zcode.z.ai/api/v1/ultra*` 网关；模型统一由管理端 `model_configs` 推送，客户端经 `/gateway/v1` 调用，由本地账号服务网关强制校验额度。

- 额度主体：`quotas` 表以 `subject_type = organization | account` + `subject_id` 唯一标识。组织额度是总额度池，个人额度从组织池分配；没有组织归属的账号只有个人额度。
- 额度项（同一行保存，`NULL` 表示不限）：
  - `rpm_limit`：每分钟请求数；
  - `daily_token_limit`：UTC 自然日 token 上限；
  - `period_token_limit` + `period`：周期总 token 配额，`period` 取 `day | week | month`，按 UTC 自然周期；
  - `credit_limit`：周期积分/金额配额。
- 校验口径：网关请求前依次校验，任一超限返回 429：
  - RPM：账号维度滑窗 + 主组织维度共享滑窗；
  - 日 token：账号与主组织当日 `usage_daily.total_tokens` 汇总；
  - 周期 token：账号与主组织在各自周期窗口内的 `usage_events.total_tokens` 汇总；
  - 周期积分：同上窗口内 `usage_events.credits` 汇总。积分由网关按模型 `pricing`（每百万 input/output token 的积分单价）折算；缓存命中的输入 token 不计积分（OpenAI `cached_tokens`、DeepSeek `prompt_cache_hit_tokens`、Anthropic `cache_read_input_tokens`），客户端上报的直连用量不计积分。
- 有效限额：个人额度优先；个人未配置的项回退到角色额度（多角色取最宽松）；组织额度作为额外硬上限，与个人/角色取最严格值（`NULL` 不参与收紧）。个人无组织归属时不受组织约束。
- 分配约束（管理端保存时强制）：
  - 个人每项额度不得高于所属主组织的对应额度；
  - 周期 token 与周期积分的所有成员分配之和不得高于组织额度；
  - RPM 是速率而非池，不要求分配求和；成员共享组织 RPM 滑窗；
  - 调整组织额度时若与现有成员分配冲突，拒绝保存并提示先调整分配。
- 周期口径：个人额度沿用主组织的 `period`（无组织时默认 `month`），个人行不单独维护周期类型。
- 管理端：组织详情页配置组织额度并展示当前周期用量与成员分配；用户详情页配置个人额度，展示组织上限与当前周期用量。权限统一使用 `gateway.manage`，写操作写审计。
- 客户额度拉取：`GET /api/v1/me/quota` 返回个人有效额度、主组织额度、周期窗口与当前用量；客户端只读展示，不作为鉴权依据。
  - Host 侧 `createLocalAccountQuotaProvider` 复用模型同步的 JWT、endpoint 与私有网络判定，30 秒成功缓存并合并并发请求；未登录、非本地账号或旧服务端 404 时返回不可用快照。
  - 设置页「使用统计 → 应用」顶部展示本地账号额度卡：每分钟请求、每日 Token、周期 Token、周期积分、组织池用量与刷新按钮；不可用时整卡不渲染，官方 Z.ai/BigModel 环境不受影响。
- 隐私：配额只记录计数与积分，不记录 prompt、回复或文件内容。
- TLS：网关默认走 Client API 的 HTTP 端口（Host 无法信任自签名证书）；只允许私有局域网 + 防火墙访问。若后续要求网关 HTTPS，需要给客户端增加受控 CA 注入能力。

### 6.3 客户端同步

- 实现：`packages/services/src/local-account-model-sync/`，在 Provider Registry 就绪后启动。
- 拉取：
  - `GET /api/v1/client/config`，使用 `zcodejwttoken`；401/403/404 视为非本地账号环境并安全跳过。
  - `POST /api/v1/gateway/token` 换取 15 分钟有效的 gateway token；进程内缓存，并在到期前刷新。
- 触发：Registry 就绪后立即同步一次，之后每 60 秒检查；失败保留上一次成功配置，下一轮重试。
- 应用规则：
  - 每个管理端供应商写入一个本地 personal provider `local-gateway:<providerId>`：`providerName` 使用管理端 `displayName`，`api.baseUrl` 使用服务端下发的网关地址，`apiKey` 使用 gateway token，`personalModelIds` / `modelOrder` 使用 `providerId/modelId` 限定 ID。ID 前缀由 `@zcode/shared` 的 `LOCAL_ACCOUNT_MANAGED_PROVIDER_ID` 定义。
  - 客户端模型设置页把这类 Provider 展示为只读「内置模型」分组，并按管理端供应商名称分别列出；模型仍可通过网关注册表被选择和执行。
  - 管理端删除供应商后，客户端同步会移除对应的 `local-gateway:<providerId>` 及其精确模型规则；旧版单 `local-gateway` 会被迁移清理。
  - 默认模型：保留用户已选的托管模型；仅当选择属于旧版 Local Gateway、模型已下线或当前没有默认选择时，切换到管理端 `defaults`。
  - 撤销/空配置：`managed=false` 或没有可用模型时，清空所有 `local-gateway:*` 的 `personalModelIds`、`modelOrder` 和默认选择，保留 provider 本身。
  - 非本地服务返回 404/401/403 时跳过，不影响真实 Z.ai / BigModel 环境。
- 尚未实现：`/api/v1/me` 展示、ETag 条件请求、前台/手动刷新入口、设置页配置来源与同步失败提示。

## 7. 使用详情

- managed provider 的用量由网关在响应结束时直接记录（`source=gateway`），是权威数据。
- 客户端上报：
  - 只上报非 managed provider（本地/个人 provider）的增量，避免与网关重复计数。
  - `POST /api/v1/usage/report`，Bearer 用户 JWT。
  - body：`{batchId, events:[{idempotencyKey, sessionId, providerId, modelId, inputTokens, outputTokens, toolCalls, startedAt, endedAt}]}`。
  - 服务端按 `idempotency_key` 去重，写 `usage_events(source=client)` 并 upsert `usage_daily`。
- 上报端（已实现）：`packages/services/src/local-account-usage-sync/`。
  - Host 经 `v4/usage/modelEvents` 从 CLI `model_usage` 按 `coalesce(completed_at, started_at)` + `id` 复合游标增量读取，只取 `status <> 'running'` 的已完成事件。
  - 触发：会话进入终态立即触发一次，另有 5 分钟定时兜底；两者共用同一在途 Promise，串行执行。
  - Agent DB 本身作为 outbox：上传成功后才把游标原子写入 `<appConfigDir>/runtime/local-account-usage-cursor.json`；失败或崩溃保留旧游标，下一轮重读重叠窗口，由服务端 `idempotency_key`（`agent:<model_usage.id>`）去重。
  - 每轮最多 5 页 × 200 条；`local-gateway:*` 的 managed Provider 直接跳过，避免与网关双计。
  - 只上报计数和模型标识，不上报 prompt、回复、文件或工具参数。
- 管理端（区分来源）：
  - 总览：总 token、活跃用户、按日趋势、Top 用户、Top 模型；今日请求/今日 Token 卡片下方分别展示「网关 / 客户端」两个来源的数值。
  - 使用详情：独立「来源构成」卡片展示网关与客户端上报的 token、请求数与占比（不受来源筛选影响）；筛选来源后上方统计卡只统计所选来源。
  - 明细：按用户/角色/模型/日期/来源筛选，CSV 导出；每行展示来源徽标。
  - 未上报用户显示“本地未上报”，与真实 0 用量区分。
- 本地 App Usage 页保持现状，不受服务端上报影响。

### 7.1 客户端在线管理

- 数据表：
  - `client_devices`：一行对应「设备 + 账号」，含最近 IP、平台、版本、系统、语言、时区、首次/最近活跃与最近用量上报时间，主键 `(device_id, account_id)`。
  - `client_blocked_devices`：设备级封禁（`device_id` 主键，含原因、操作者与时间）。
- 在线记录（无需客户端新增上报）：客户端每次认证请求（`/api/v1/me`、`/client/config`、`/gateway/token`、`/usage/report`）都会按请求头 `X-Device-Mid` 与账号 upsert；IP 取连接 `socket.remoteAddress`（IPv4-mapped IPv6 归一），不信任 `X-Forwarded-For`。平台、版本、系统、语言、时区取自 ApiClient 注入的 `X-Platform`、`X-ZCode-App-Version`、`X-Os-Version`、`X-Client-Language`、`X-Client-Timezone`。
- 状态不落库，查询时按 `last_seen_at` 计算：默认活跃 ≤5 分钟、空闲 ≤30 分钟、超过 30 分钟为离线。阈值存 `admin_settings.client_presence`，管理端设置页可改（活跃 1–1440，空闲 1–10080，且空闲 ≥ 活跃）。
- 封禁：命中 `client_blocked_devices` 后，客户端 API 返回 403 `device_blocked`；网关在请求带 `X-Device-Mid` 时同样返回 403（已签发 gateway token 也不能绕过）。移除设备记录不解除封禁，下次轮询会重新出现。
- 管理端页面 `/admin/clients`：活跃/空闲/离线/已禁用统计、状态/账号/关键字筛选、设备列表与行操作。设备列展示由 `X-Platform` + `X-Os-Version` 归一后的操作系统（`macOS (Darwin x.y.z)` / `Windows x.y` / `Linux x.y`），完整内核信息在悬浮提示中；版本列展示客户端应用版本。权限 `client.read`（管理员与运营管理员）、`client.manage`（管理员）；移除/禁用/解禁分别写 `client.remove`、`client.block`、`client.unblock` 审计。
- 边界：`X-Device-Mid` 由客户端自报，可被伪造或轮换，只用于在线观测与软性封禁，不构成安全边界；设备记录不含对话内容、prompt 或工具参数。

## 8. 管理端 API

所有 `/admin/api/*` 除登录外都要求管理员会话和对应权限。

| 方法                  | 路径                                                        | 说明                                      |
| --------------------- | ----------------------------------------------------------- | ----------------------------------------- |
| POST                  | `/admin/api/auth/login` / `logout`                          | 管理员登录、退出                          |
| GET                   | `/admin/api/me`                                             | 当前管理员、角色、权限                    |
| GET/POST              | `/admin/api/users`                                          | 用户列表/创建                             |
| PATCH                 | `/admin/api/users/:id`                                      | 编辑显示名、邮箱、角色                    |
| POST                  | `/admin/api/users/:id/reset-password`                       | 重置密码                                  |
| POST                  | `/admin/api/users/:id/disable` / `enable`                   | 禁用/启用                                 |
| POST                  | `/admin/api/users/:id/revoke-sessions`                      | 强制下线                                  |
| GET/POST/PATCH/DELETE | `/admin/api/roles`                                          | 角色管理                                  |
| PUT                   | `/admin/api/roles/:id/permissions`                          | 角色权限                                  |
| GET/POST/PATCH/DELETE | `/admin/api/organizations`                                  | 组织管理                                  |
| PUT                   | `/admin/api/organizations/:id/members`                      | 组织成员                                  |
| GET/POST/PATCH        | `/admin/api/model-configs`                                  | 模型配置草稿                              |
| POST                  | `/admin/api/model-configs/:id/publish`                      | 发布                                      |
| POST                  | `/admin/api/model-configs/:id/archive`                      | 归档并撤销全部推送                        |
| POST                  | `/admin/api/model-configs/:id/rollback`                     | 回滚                                      |
| GET                   | `/admin/api/model-configs/:id/revisions`                    | 历史版本                                  |
| GET/POST              | `/admin/api/model-configs/:id/assignments`                  | 查询/新增推送目标                         |
| POST                  | `/admin/api/model-config-assignments/:id/revoke`            | 撤销单条推送                              |
| GET                   | `/admin/api/users/:id/effective-model-config`               | 预览用户当前生效配置                      |
| PUT                   | `/admin/api/model-configs/:id/secrets/:providerId`          | 写入/轮换上游模型 Key                     |
| PUT                   | `/admin/api/roles/:id/quotas`                               | 角色 RPM / 日 token 配额                  |
| GET/PUT               | `/admin/api/settings/retention`                             | 审计/用量保留天数                         |
| GET/PUT               | `/admin/api/settings/clients`                               | 客户端活跃/空闲窗口                       |
| GET/PUT               | `/admin/api/settings/links`                                 | 部署链接（文档/社区/反馈/协议/隐私）      |
| GET/PUT               | `/admin/api/settings/notifications`                         | 新反馈通知 Webhook                        |
| GET                   | `/admin/api/feedback`                                       | 反馈列表、筛选与状态统计                  |
| GET                   | `/admin/api/feedback/:id`                                   | 反馈详情                                  |
| POST                  | `/admin/api/feedback/:id/status`                            | 更新反馈处理状态                          |
| GET                   | `/admin/api/plugin-marketplace`                             | 内部市场概览、草稿、待发布变更与资源      |
| PUT                   | `/admin/api/plugin-marketplace/manifest`                    | 直接保存 `marketplace.json`（兼容旧入口） |
| PUT                   | `/admin/api/plugin-marketplace/draft`                       | 保存 `marketplace.draft.json`             |
| POST                  | `/admin/api/plugin-marketplace/plugins`                     | 新增/更新草稿目录条目                     |
| DELETE                | `/admin/api/plugin-marketplace/plugins/:name`               | 从草稿目录移除条目                        |
| POST                  | `/admin/api/plugin-marketplace/publish`                     | 发布草稿并写入发布历史                    |
| POST                  | `/admin/api/plugin-marketplace/discard`                     | 丢弃草稿                                  |
| POST                  | `/admin/api/plugin-marketplace/import`                      | 校验并导入 zip，写入草稿条目              |
| PUT/DELETE            | `/admin/api/plugin-marketplace/assets/*`                    | 上传/删除市场资源                         |
| GET/PUT               | `/admin/api/plugin-marketplace/packages`                    | 插件包列表、上传到 MinIO                  |
| POST                  | `/admin/api/plugin-marketplace/packages/:id/validate`       | 重新校验已上传插件包                      |
| DELETE                | `/admin/api/plugin-marketplace/packages/:id`                | 删除插件包                                |
| GET                   | `/admin/feedback/attachments/:id/download`                  | 下载反馈附件（鉴权）                      |
| GET                   | `/admin/api/clients`                                        | 客户端在线列表与统计                      |
| POST                  | `/admin/api/clients/:deviceId/block` / `unblock` / `remove` | 禁用/解禁/移除设备记录                    |
| POST                  | `/admin/api/users/:id/revoke-gateway-tokens`                | 撤销该用户网关 token                      |
| GET                   | `/admin/api/usage/summary` / `daily` / `users` / `models`   | 用量聚合                                  |
| GET                   | `/admin/api/usage/export`                                   | CSV                                       |
| GET                   | `/admin/api/audit`                                          | 审计                                      |
| GET/PUT               | `/admin/api/client-packages`                                | 客户端安装包列表、上传（原始字节）        |
| DELETE                | `/admin/api/client-packages/:objectKey`                     | 删除客户端安装包                          |
| GET/PUT               | `/admin/api/client-packages/config`                         | 客户端更新配置（版本/对象键/URL）         |

管理端 UI：

- MVP：服务端渲染页面（登录、用户、角色、组织、客户端、模型配置、用量、反馈、插件市场、审计、设置）。
- 模型配置页提供按账号/角色/组织的推送面板、生效状态、撤销按钮和“预览某用户生效配置”。
- 反馈页支持按状态/类型/关键词筛选、查看详情和更新处理状态；详情正文按纯文本转义展示；
  附件从 MinIO 流式下载。
- 客户端打开反馈页前通过 `POST /api/v1/feedback/link-token` 换取 10 分钟有效的 link token；
  反馈提交时校验 token 并把 `feedback_submissions.account_id` 关联到登录账号。匿名提交不关联账号。
- 管理端更新状态后，若反馈已关联账号则写入 `feedback_status_events`；客户端轮询
  `/api/v1/me/feedback-notifications` 只弹提示并保留未读，进入「我的反馈」后调用 `/read` 标记已读。
- 客户端「我的反馈」通过 `GET /api/v1/me/feedback-submissions` 读取当前账号的反馈列表
  （标题、类型、状态、更新时间、是否有未读状态事件），匿名反馈不可见。
- 插件市场页支持编辑 `marketplace.json`、上传/删除图标与 `icon-sources.json`；需先配置
  `LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR`，单个资源上限 2MB。
- 插件市场目录使用 live/draft 双文件：客户端只读 `marketplace.json`，结构化编辑写入
  `marketplace.draft.json`，发布时原子覆盖 live 并追加 `marketplace.history.json`（最多 50 条）。
  市场 id 始终由服务端配置固定，目录文件中的 `name` 会被重写。
- 插件包上传和导入使用 `plugin-package-validation.mjs` 读取真实 zip，按以下顺序校验：
  - 包级：zip 可解析、未加密、仅 store/deflate、文件数不超过 2000、解压后不超过 250MB、清单不超过
    1MB 且 CRC 正确；上传入口仍限制单包 50MB。
  - 清单定位：按 `.zcode-plugin/plugin.json` → `.claude-plugin/plugin.json` →
    `.codex-plugin/plugin.json` 的优先级选择；zip 只有一层顶层目录时自动去掉该目录（与客户端 zip
    安装的去根逻辑一致），更深或存在多个顶层目录时拒绝；根目录与子目录同时存在多份清单时按优先级
    使用并给出告警。
  - 清单字段：`name` 必填并匹配 `^[a-z0-9][a-z0-9._-]{0,127}$`；`version` 可选，缺失或非字符串按
    运行时默认 `0.0.0` 处理，存在但不是 semver 只告警；`userConfig` 必须符合运行时 strict schema
    （`type` 限 `string`/`number`/`boolean`/`directory`/`file`，`default` 只能是字符串/数字/布尔，
    未知键拒绝）；`dependencies` 不符合 `name` 或 `name@market` 时告警；`channels`/`lspServers`/
    `outputStyles`/`settings` 仅登记不执行，给出告警。
  - 组件：检查标准目录与清单声明路径下的 `skills/<名>/SKILL.md`、`commands/*.md`、`agents/*.md`、
    `hooks/hooks.json`、`.mcp.json`。组件目录缺失、frontmatter 缺 `name`/`description`、命令文件名
    不匹配 `^[a-z0-9][a-z0-9_:-]{0,63}$`、`userConfig.required` 无默认值等以 warning 呈现；已声明或
    标准位置的 hooks/MCP JSON 无法解析、MCP 配置不是对象时以 error 阻断（与运行时诊断口径一致）。
  - 校验失败返回 `422` 与结构化检查项，不写对象存储与草稿。导入成功后自动生成/更新草稿条目；
    目录中已有同名插件时要求新版本严格更高，首次导入允许 `0.0.0`。
- 插件包列表附带 `plugin-package-checks.json` 中的最近校验结果；管理端可重新校验已上传包。
- 插件市场页支持上传 zip 插件包到 MinIO（上限 50MB，自动计算 sha256），列表展示公开 URL 与
  删除入口；客户端通过 `/plugin-packages/*` 下载。
- 客户端安装包页支持上传/删除安装包到 MinIO 的 `client-packages/` 前缀（单个文件上限 500MB），
  列表展示对象键、大小、下载 URL；客户端通过 `/client-packages/*` 代理下载。
- 「更新配置」可编辑最新版本、通用/平台安装包与下载地址，写入 `admin_settings.client_update`，
  逐字段覆盖 `LOCAL_ACCOUNT_CLIENT_*` 环境变量；安装包只能从已上传列表下拉选择，保存时校验对象
  存在。保存后下一次 `/api/v1/client/configs` 立即生效，无需重启。写操作需要
  `client_packages.manage`，并记录 `client_update.config.update` 审计日志。
- 同一表单的「自动更新」区块维护 `releaseName`/`releaseDate`/`releaseNotes`（Markdown，上限 64 KiB）
  与各平台自动更新安装包（macOS `.zip`、Windows `.exe`、Linux `.AppImage`）；保存时提前计算
  sha512(base64)/size 并写入 `client_package_metadata`。客户端通过
  `GET /client-updates/<platform>-<arch>/latest*.yml` 读取生成的 feed；未配置版本或平台产物时返回
  404，未配置对象存储时返回 503。详见 [私有化客户端自动更新](../desktop/private-auto-update.md)。
- 设置页的“部署链接”写入 `admin_settings.deployment_links`，优先于环境变量下发给客户端；
  留空时回退环境变量或内置 `/help/*`、`/feedback`。
- 设置页的“反馈通知”写入 `admin_settings.feedback_notification`，支持飞书/企业微信机器人和
  通用 JSON Webhook；发送失败只记日志，不影响反馈入库。
- 后续：React/Vite 管理 SPA，复用现有 `packages/ui` 组件。
- 页面需要空状态、错误状态、分页、筛选和二次确认（禁用、强制下线、发布、归档、撤销、回滚）。

## 9. 客户端 API 增补

| 方法 | 路径                                            | 说明                                                     |
| ---- | ----------------------------------------------- | -------------------------------------------------------- |
| GET  | `/api/v1/me`                                    | 用户信息、角色、权限、组织、配置 revision                |
| GET  | `/api/v1/client/configs`                        | 部署链接、能力表、强制更新、手动更新与 Provider 配置 URL |
| GET  | `/client-updates/<platform>-<arch>/latest*.yml` | electron-updater 自建 feed（自动更新启用时）             |
| GET  | `/api/v1/client/scenes`                         | 客户端场景配置；未配置时返回空数组                       |
| GET  | `/api/v1/client/config`                         | 生效的模型配置（ETag，网关地址已替换）                   |
| POST | `/api/v1/feedback/link-token`                   | 反馈关联账号的短时效 link token（10 分钟）               |
| GET  | `/api/v1/me/feedback-submissions`               | 当前账号的反馈列表与未读状态（最多 50 条）               |
| GET  | `/api/v1/me/feedback-notifications`             | 当前账号未读反馈状态事件                                 |
| POST | `/api/v1/me/feedback-notifications/read`        | 标记反馈通知已读                                         |
| POST | `/api/v1/gateway/token`                         | 用 ZCode JWT 换 15 分钟 gateway token                    |
| POST | `/api/v1/usage/report`                          | 非 managed provider 的用量批量上报（幂等）               |
| POST | `/gateway/v1/chat/completions`                  | Chat Completions 代理（Bearer gateway token）            |
| POST | `/gateway/v1/responses`                         | Responses API 代理（Bearer gateway token）               |
| GET  | `/gateway/v1/models`                            | 当前用户被允许的模型清单                                 |

鉴权使用现有 ZCode JWT；`/me`、`/client/config`、`/gateway/token` 校验 `token_version`。管理员禁用用户或强制下线时 `token_version += 1`，旧 token 在 profile / config / usage / gateway token 请求上返回 401；已签发的 gateway token 通过 `gateway_tokens.revoked_at` 立即失效。

## 10. 安全边界

- Admin listener 默认绑定 loopback；私有局域网模式绑定内网地址 + 防火墙，不能直接暴露公网；Admin 使用自签名 HTTPS，浏览器手动信任。
- 管理端 Cookie + CSRF；所有管理接口服务端 RBAC 校验。
- 模型厂商 Key 不进入客户端；只存在 `model_provider_secrets` 的加密密文，管理 API 只返回 `secret_hint`。
- Gateway 挂 Client API 的 HTTP listener，只允许私有局域网 + 防火墙；这是为了规避 Host 无法信任自签名证书的问题。后续若要网关 HTTPS，需要客户端受控 CA 注入。
- gateway token 15 分钟有效，只存 hash，可撤销；ZCode JWT 通过 `token_version` 强制失效。
- 密码、模型 Key、session token、gateway token 不写日志；审计只记操作元数据。
- 用量只存计数与模型标识，不存对话内容。
- 客户端在线记录只存设备 ID、账号、IP、平台/版本与时间；设备封禁是软性控制：`X-Device-Mid` 由客户端自报，可伪造或轮换，不能替代账号禁用 / token 撤销。
- 所有写操作审计；保留策略可配置（默认 180 天）。
- 管理端登录和敏感操作限流。

## 11. 分阶段

1. **P0 身份与权限**：schema v2、RBAC 种子、管理员认证、用户/角色/权限 CRUD、审计、token_version。
2. **P1 网关与配置推送**：组织管理、模型配置 CRUD/发布、按账号/角色/组织推送与撤销、上游 Key 加密、Chat Completions + Responses 代理、`/api/v1/gateway/token`、`/api/v1/client/config`、客户端 managed provider 应用与撤销回退、设置页来源标识。
3. **P2 使用详情与配额**：网关用量记录、客户端非 managed provider 上报、`usage_events`/`usage_daily`、按角色 RPM/日 token 配额、管理端用量页、CSV。
4. **P3 管理与增强**：管理 SPA、配置 diff/回滚、session 管理、可配置保留策略清理任务、可选网关 HTTPS。

## 12. 验收场景

1. 管理员登录成功后能访问用户、角色、组织、模型配置、用量、审计页面；无权限角色访问返回 403。
2. 创建用户并分配角色；用户登录后 `/api/v1/me` 返回正确角色、权限和组织。
3. 禁用用户后无法登录；强制下线后旧 token 调用 `/api/v1/client/config` 返回 401。
4. 管理员发布模型配置并推送到账号/角色/组织；客户端在下次同步拉到新 revision，设置页显示管理员配置且不可本地覆盖。
5. 同一用户同时命中账号、组织、角色、全局推送时，账号优先；撤销账号推送后回退到组织或角色配置。
6. 撤销推送或归档配置后，客户端在下次同步移除 managed provider 并回退到可用配置；本地 personal provider 不受影响。
7. 回滚后客户端恢复到上一版本；离线时保留上一次成功配置。
8. 客户端用 gateway token 调用 `/gateway/v1/chat/completions` 和 `/gateway/v1/responses`：允许的模型成功并透传 SSE；未分配模型返回 403；无效 token 返回 401。
9. 网关记录 managed provider 用量；客户端只上报非 managed provider；管理端聚合不重复计数。
10. 角色配额生效：超过 RPM 或日 token 返回 429，调整角色配额后恢复。
11. 审计记录包含操作者、动作、目标、时间和结果；日志中无密码、Key、token。
12. 管理端 CSRF/会话过期行为正确；未登录访问管理 API 返回 401。
13. 上游 Key 只以密文存在；管理端列表只显示 `secret_hint`。
14. 客户端认证请求后出现在 `/admin/clients`，状态按活跃/空闲窗口计算；禁用设备后客户端 API 与网关返回 403，解禁后恢复；移除记录不影响解禁状态。

## 13. 已确认与剩余问题

已确认：

- 私有局域网部署。
- 内置 OpenAI 兼容网关，首期支持 Chat Completions + Responses + SSE。
- 管理员复用 `accounts` + 角色。
- 管理端下发的模型配置默认锁定，支持按账号、角色、组织推送，并可随时撤销；组织按直接成员匹配，v1 不做子组织自动继承。
- 按角色配置网关 RPM / 日 token 配额；组织与个人可配置组织池额度（RPM / 日 token / 周期 token / 周期积分），个人额度受组织额度约束。
- 账号套餐模型不经 Z.AI/BigModel 官方站点或 `zcode.z.ai` ultra 网关，统一由管理端下发模型并经本地账号服务网关转发与计费。
- 审计/用量保留可配置，默认 180 天。
- Admin 使用自签名 HTTPS；首期管理页面做全部核心页。
- 管理端和网关先绑定 `127.0.0.1`：Admin `https://127.0.0.1:4782`，网关 `http://127.0.0.1:4780/gateway/v1`；后续再切换内网地址。
- Responses 流式事件按 OpenAI 事件原样透传，与 Chat Completions 同阶段上线。

## 14. 实现说明（当前仓库）

- 代码位置：`scripts/local-account-service/`。主要模块：
  - `schema.sql`：schema v3 DDL（含组织/个人额度与积分字段）、权限/系统角色种子与索引。
  - `admin-store.mjs`：管理员会话、RBAC、用户、组织、网关 token、审计、设置。
  - `model-config-store.mjs`：配置草稿/发布/回滚、推送分配与生效解析、Key 摘要。
  - `usage-store.mjs`：用量事件去重、按日聚合、筛选/导出与保留清理。
  - `client-store.mjs`：客户端设备在线记录、状态计算与设备封禁；`client-presence.mjs`：请求头/来源 IP 解析。
  - `admin-service.mjs`：管理业务规则、事务编排与审计写入。
  - `admin-auth.mjs` / `admin-server.mjs`：Cookie 会话、CSRF、Admin listener 与安全响应头。
  - `admin-api.mjs`：`/admin/api/*` JSON API；`admin-page-routes.mjs`、`admin-page-actions.mjs`：页面路由与表单写操作。
  - `admin-ui/`：管理端设计系统（`styles.css`）、服务端组件（`components.mjs`）、渐进增强脚本（`client.js`）、主题初始化（`theme.js`）与静态资源清单（`assets.mjs`）；`admin-layout.mjs`、`admin-pages.mjs`、`admin-pages-system.mjs`、`admin-pages-clients.mjs` 负责 9 个管理页面。
  - `gateway.mjs`：`/gateway/v1/*` OpenAI 兼容网关与 SSE 透传，含设备封禁拦截。
  - `client-api.mjs`：`/api/v1/me`、`/client/config`、`/gateway/token`、`/usage/report`，认证后按设备记录在线状态。
  - `secrets.mjs`：AES-256-GCM Key 加密；`quotas.mjs`：角色配额与 RPM 滑窗；`model-config-schema.mjs`：配置校验/客户端投影/模型路由。
  - `admin-runtime.mjs`：管理端 store/service/session/gateway 的运行时装配。
- 启动：`pnpm dev:local-account` 默认同时启动 Client API（4780）、Authorize（4743）和 Admin（4782，HTTPS 自签名）。`--no-admin` 可关闭管理端与网关；测试可用 `--admin-protocol http`。
- 管理页：`https://127.0.0.1:4782/admin`，服务端渲染 + 渐进增强，覆盖概览、用户、角色、组织、客户端、模型配置、用量、审计、设置；所有写操作都要求 CSRF 并写审计。静态资源由 `/admin/assets/*` 提供，CSP 允许同源脚本与同源 fetch。
- 模型配置：新建使用结构化表单；详情默认结构化编辑供应商/模型，JSON 仅作为高级模式（支持校验、格式化、应用到结构化视图）。结构化保存调用 `PATCH /admin/api/model-configs/:id`；发布、归档、回滚、推送、撤销和 Key 更新继续走页面表单。
- 首个管理员：`pnpm dev:local-account:user add --username admin --name "Admin" --role admin`。
- 内置 Provider：revision 45 起已从 `config/provider/zcode-builtin.json` 移除全部 Z.AI/BigModel 模板与固定账号 Provider（Coding Plan/Start/闲时/加速卡），避免客户端继续请求官方站点。模型应通过管理端 `model_configs` 推送，或由用户手工添加其他 Provider；CLI/桌面端的 Z.AI/BigModel 账号登录入口在该配置下不可用。
- 发布语义：`model_configs.config_json` 是工作副本；发布写入 `model_config_revisions` 并递增 revision。已发布配置再次编辑会变成草稿，客户端继续使用最近一次发布版本，直到重新发布。
- 推送语义：同一目标同时只有一条生效分配；重新推送自动撤销旧分配。解析顺序 user > organization > role > global，同层按 `priority` 降序、创建时间降序；归档配置会撤销全部推送。
- 网关：模型 ID 使用 `providerId/modelId`，也接受无歧义的纯 `modelId`（优先默认供应商）。未授权模型返回 403；无效/过期 gateway token 返回 401；RPM 或日 token 超限返回 429。流式结束从 SSE usage 读取计数，缺失时按字符数估算并标记 `estimated=true`。
- 管理端用量筛选与趋势按部署时区归类（`LOCAL_ACCOUNT_TIME_ZONE` > `TZ` > 系统时区），
  查询基于 `reported_at`；页面显式标注当前时区。`usage_daily` 的日额度仍按 UTC 日界，
  避免改变既有配额语义，配额卡单独标注「UTC 日界」。
- 上游 Key 默认保存在 `.local-account/admin-secret.key`（0600），也可用 `LOCAL_ACCOUNT_ADMIN_SECRET_KEY`（32 字节 base64url/hex）提供；管理 API 只返回 `secret_hint`。运行时按 `providerId` 查找 Key；配置里的 `upstreamSecretRef` 仅保留在管理端文档中，不参与查找。
- 保留策略：服务启动时以及每 24 小时按 `admin_settings.retention_days` 清理审计、用量、过期会话和 gateway token。
- 测试：
  - `node --test scripts/test/local-account-admin-unit.test.mjs`（纯函数，始终运行）。
  - `LOCAL_ACCOUNT_TEST_DATABASE_URL=... node --test scripts/test/local-account-admin-postgres.test.mjs`（管理 API + 网关 + 用量端到端）。
  - 现有 OAuth 测试与 PostgreSQL 账号测试保持通过。
- 尚未实现：可选网关 HTTPS。桌面端配置同步见 `local-account-model-sync`，客户端用量上报见 `local-account-usage-sync`（第 7 节）。管理端 UI/UX 已按[设计](./local-account-admin-ui-design.md)完成重构。后端接口已按第 9 节提供契约。
