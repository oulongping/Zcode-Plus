# Local Account Model Sync

本地账号管理端推送的模型配置同步到客户端个人供应商 `local-gateway:<providerId>`，
每个管理端供应商对应一个只读 Provider，名称使用管理端 `displayName`。
ID 前缀由 `@zcode/shared` 的 `LOCAL_ACCOUNT_MANAGED_PROVIDER_ID` 定义；
模型设置页据此把它们归入只读的「内置模型」分组，隐藏改名、删除、模型增删改与端点编辑。
旧版单 `local-gateway` Provider 会在升级后的首次同步中被移除并迁移默认选择。

## 契约

- `createLocalAccountModelConfigSync(options)` 返回 `{ start, stop, sync }`。
- `start()` 立即同步一次，之后按 `intervalMs`（默认 60 秒）轮询；`stop()` 释放定时器。
- `sync()` 返回 `applied` / `unchanged` / `skipped` / `unauthenticated` / `disposed`。

## 输入与边界

- `apiClient`：项目统一 HTTP 适配器；只访问 `GET /api/v1/client/config` 与 `POST /api/v1/gateway/token`。
- `resolveEndpointOrigin`：当前 Environment 的 ZCode 服务地址；只有私有网络地址才会发起请求，避免向公网生产环境额外轮询。
- `loadZcodeJwtToken`：读取 `zcodejwttoken`，缺失时返回 `unauthenticated`。
- `personalRepository`：唯一写入端口，负责原子写与跨进程轮询；模块不直接操作文件。
- `refreshProviders`：写入后通知 Provider Registry 重新构建模型目录。
- 管理端 Provider 下发的 `queueOccupancy`（仅 `enabled=true`）写入对应
  `local-gateway:<providerId>` 的 `api.queueOccupancy`，用于内置模型的繁忙度探针；
  字段关闭或删除时随 Provider 重建一并移除。

## 状态与事件顺序

1. 读取 JWT 与 endpoint，非私有地址或无 JWT 时跳过。
2. 拉取客户端配置；404 标记为不支持并停止后续请求。
3. 需要时换取 gateway token（进程内缓存，提前刷新）。
4. 读取 personal 配置，按 revision + token + 托管 Provider/名称/模型签名判断是否变化。
5. 变化时为每个管理端供应商写入 `local-gateway:<providerId>` 的名称、模型列表、Key 与默认选择，删除已下线供应商，然后刷新 Registry。
6. 管理端撤销（`managed=false`）或空模型时清空全部托管 Provider 的模型列表与默认选择。

## 所有权

- Personal Provider Config 的唯一所有者仍是 `NodePersonalProviderConfigRepository`；本模块只是按管理端 revision 写入的同步器。
- 不拥有模型选择 UI 状态，不缓存第二份模型事实。
