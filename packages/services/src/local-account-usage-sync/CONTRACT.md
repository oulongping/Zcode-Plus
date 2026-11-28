# Local Account Usage Sync

把本地 Agent 已完成的模型用量事件增量上报到本地账号服务（`POST /api/v1/usage/report`）。
网关用量（`source=gateway`）由网关在请求结束时自行写入；本模块只补
`source=client` 的本地 Agent 用量，管理端据此按来源拆分统计。

## 契约

- `createLocalAccountUsageSync(options)` 返回 `{ start, stop, trigger, sync }`。
- `start()` 立即上报一次，之后按 `intervalMs`（默认 5 分钟）兜底；`stop()` 释放定时器。
- `trigger()` 用于会话终态等事件触发；与定时上报共用同一在途 Promise，天然串行。
- `sync()` 返回 `applied` / `unchanged` / `skipped` / `unauthenticated` / `disposed`。

## 输入与边界

- `getModelUsageEvents`：Host 经 `v4/usage/modelEvents` 读取 CLI `model_usage`；
  只取 `status <> 'running'` 的行，按 `coalesce(completed_at, started_at)` + `id` 复合游标升序。
- `cursorStore`：游标持久化端口；文件实现见 `cursorStore.ts`（原子替换，0600）。
  上传成功后才推进并落盘，失败保留旧游标，下一轮重读重叠窗口。
- `loadZcodeJwtToken` / `resolveEndpointOrigin`：与其他本地账号同步一致；仅私有网络地址上报。
- `isLocalAccountManagedProviderId` 为真的 Provider（`local-gateway:*`）跳过：
  这些请求已经过网关，重复上报会双计。

## 幂等与重试

- 幂等键 `agent:<model_usage.id>`，服务端按 `idempotency_key` 唯一去重。
- Agent DB 本身是 outbox：崩溃、断网或 HTTP 失败只会让游标停在旧位置，
  下一轮重复读取的窗口由幂等键兜底，不会多计。

## 状态与事件顺序

1. 校验 JWT、endpoint（非私有地址跳过）与游标（缺失从 0 开始）。
2. 循环 `getModelUsageEvents`（每轮最多 5 页 × 200 条）。
3. 过滤托管 Provider 后 `POST /api/v1/usage/report`。
4. HTTP 成功后推进游标并落盘；`hasMore` 为真时继续下一页。

## 所有权

- `model_usage` 的唯一所有者仍是 CLI SQLite；本模块只读事件，不维护第二份用量事实。
- 上报游标是本模块唯一持久化状态，位于 `<appConfigDir>/runtime/local-account-usage-cursor.json`。
