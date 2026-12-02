# 网关模型繁忙度（Queue Occupancy）

Status: 已实现（2026-12-02）

## 背景

内网 AI 网关提供模型繁忙度探针，认证直接复用模型推理的 API Key：

```text
GET https://<gateway>/v1/models/{model}/occupancy
Authorization: Bearer <该 Provider 的模型 API Key>
```

返回该模型所有路由的实时占用：

```json
[
  {
    "routeId": "gpt-4o-prod:1",
    "routeName": "gpt-4o-prod",
    "model": "gpt-4o",
    "maxConcurrent": 50,
    "active": 32,
    "queued": 5,
    "activePercent": 64.0,
    "activePlusQueuedPercent": 74.0
  }
]
```

排队通知（`docs/design/v2/model/gateway-queue-notify.md`）解决的是**发送后**的真实排队位置；
本能力解决**发送前**的繁忙度预估，两者不能互相替代：

- 发送前：占用率探针 → 提示/二次确认；
- 发送后：SSE 排队事件 → 显示真实位置；
- 发送后进入排队态时，隐藏占用率提示，避免两个状态重复。

## 目标与非目标

目标：

- 模型选择器、输入区能看到当前模型的繁忙度；
- 拥堵时发送前二次确认，用户可继续发送或更换模型；
- 探针失败、无权限、接口不存在时静默降级，绝不阻塞发送；
- 认证复用 Provider 的模型 API Key，不新增独立凭据、不把 Key 写进日志或占用率快照。

非目标：

- 不自动切换模型；
- 不做全局常驻高频轮询；
- 不用占用率替代真实排队进度；
- 不为探针单独保存管理端 JWT。

## 接口契约

### 请求

- Method：`GET`
- Path：默认 `models/{model}/occupancy`，相对 Provider `api.baseUrl` 拼接，
  `{model}` 做 URL 编码。例如 `baseUrl=https://gateway.example.com/v1` →
  `https://gateway.example.com/v1/models/gpt-4o/occupancy`。
  以 `/` 开头的自定义 `path` 仍按 Provider origin 解析（如
  `/v1/models/{model}/occupancy`）。
- Origin：请求目标 origin 必须等于 Provider `api.baseUrl` 的 origin。
- 多 Provider：探针始终按 `providerId + modelId` 查询，使用该模型所属 Provider 自己的
  `baseUrl`、`queueOccupancy` 配置和 API Key；不存在“全局选一个网关 Provider”的逻辑。
  同一模型名出现在多个 Provider 时，各自独立探测、独立缓存、各自展示行内 badge。
- Header：
  - `Authorization: Bearer <模型 API Key>`
  - `Accept: application/json`
- 凭据来源：优先 `api.access.apiKey`（与模型推理同一个 Key）；缺失时回退
  `api.headers.Authorization` 的 Bearer 值；两者都没有则不探测。
- 超时：默认 2000ms，可在 Provider 配置覆盖。
- 代理/CA：复用 `network.httpProxy`、`network.noProxy`、`network.caCertFile` 和现有
  `createNetworkProxyFetch`，不能绕开统一出口。
- 重定向：`redirect: "error"`，避免 API Key 被带到其他 origin。

### 响应

逐路由数组，字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `routeId` | string | 路由唯一标识 |
| `routeName` | string | 路由展示名 |
| `model` | string | 模型名 |
| `maxConcurrent` | number | 最大并发 |
| `active` | number | 当前活跃请求数 |
| `queued` | number | 当前排队数 |
| `activePercent` | number | `active / maxConcurrent * 100` |
| `activePlusQueuedPercent` | number | `(active + queued) / maxConcurrent * 100` |

容错：`maxConcurrent <= 0` 的路由忽略；百分比缺失时由客户端计算；负数按 0 处理。

### 错误

| 状态 | 处理 |
| --- | --- |
| `401` / `403` | 标记该 Provider 繁忙度不可用，隐藏 UI，5 分钟内不重试；不弹登录、不刷新模型鉴权 |
| `404` / `501` | 接口不存在，隐藏 UI，5 分钟内不重试 |
| `429` | 退避 30 秒，不展示新数据，可继续用 60 秒内的旧快照 |
| `5xx` | 最多重试 1 次（500ms 退避），仍失败则保留旧快照 |
| 网络/超时 | 同 `5xx`，静默降级 |

## API Key 来源与安全

探针认证直接复用该 Provider 的模型 API Key，不再需要管理端 JWT：

```json
{
  "api": {
    "type": "openai-chat-completions",
    "baseUrl": "https://gateway.example.com/v1",
    "queueOccupancy": {
      "enabled": true,
      "path": "models/{model}/occupancy",
      "timeoutMs": 2000
    }
  }
}
```

规则：

- 只有 Provider 显式 `queueOccupancy.enabled=true` 才探测；默认关闭。
- 凭据来源与模型请求一致：优先 `api.access.apiKey`，缺失时回退
  `api.headers.Authorization` 的 Bearer 值；两者都没有则不探测。
- 不为 occupancy 另建凭据字段、不写会话文件、不写 localStorage；
  Key 只出现在 Agent 发出的请求头中。
- 请求目标 origin 必须等于 Provider `api.baseUrl` 的 origin；不一致直接拒绝。
- 禁止重定向；日志只记录 `providerId`、`model`、`status`、`durationMs`、`routeCount`，
  不记录 API Key、完整 URL query 或响应 body。
- API Key 失效或权限不足（401/403）时静默隐藏并冷却，不弹登录、不刷新模型鉴权。
- 若后续需要把探针权限从推理 Key 中拆出，可再新增独立的只读 token 配置；
  URL 和 UI 不变。

## 管理端推送（内置模型）

繁忙度与排队能力只服务管理端推送的内置模型；客户端自定义 Provider 不提供该配置入口，
也不在设置页展示。

1. 管理端在模型配置的 Provider 上维护 `queueOccupancy`：

```json
{
  "providerId": "corp-gateway",
  "upstreamBaseUrl": "https://gateway.example.com/v1",
  "models": ["gpt-4o"],
  "queueOccupancy": {
    "enabled": true,
    "path": "models/{model}/occupancy",
    "timeoutMs": 2000
  }
}
```

2. 管理端 `/api/v1/client/config` 将该字段随 Provider 一起下发；客户端同步后写入
   `local-gateway:<providerId>` 的 `api.queueOccupancy`，不额外保存凭据。
3. 客户端模型请求与探针都指向管理端网关 `<managementOrigin>/gateway/v1`。
   管理端网关新增只读代理：
   `GET /gateway/v1/models/{model}/occupancy`
   - 使用客户端已有的 gateway token 鉴权，并沿用设备禁用检查与模型授权解析；
   - 仅当该 Provider 在下发配置中 `queueOccupancy.enabled=true` 时转发，
     否则返回 `404`；
   - 使用管理端保存的上游 Key 请求
     `{upstreamBaseUrl}/models/{model}/occupancy`，不把上游 Key 返回客户端；
   - 不记录 usage、不占 RPM 配额，不写排队或任务状态；
   - 上游 4xx/5xx 原样透传状态码，网络失败/超时归一为 `502/504` 静默降级。
4. 管理端删除或关闭 `queueOccupancy` 后，下一次同步移除客户端配置，badge 随之隐藏。

## 聚合口径

同一模型可能有多条路由。客户端同时保留两种视图：

- 数字视图（tooltip/详情）：`Σ active`、`Σ maxConcurrent`、`Σ queued`。
- 状态视图（badge）：`max(route.activePlusQueuedPercent)`，按最忙路由判断，避免乐观展示。

```text
loadPercent = Σactive / max(ΣmaxConcurrent, 1) * 100
pressurePercent = (Σactive + Σqueued) / max(ΣmaxConcurrent, 1) * 100
worstPercent = max(route.activePlusQueuedPercent)
```

状态阈值：

状态阈值与小人密度：

| 状态 | 条件 | UI |
| --- | --- | --- |
| 空闲 | `worstPercent < 60` | 1~5 个绿色小人 + “空闲”文字 |
| 较忙 | `60 <= worstPercent < 85` | 6~8 个黄色小人 + “较忙”文字 |
| 拥堵 | `85 <= worstPercent < 100` 或 `queued > 0` | 9~10 个橙色小人 + “拥堵”文字 |
| 排队 | `worstPercent >= 100` | 10 个红色小人 + “排队 N”文字 |
| 未知 | 请求失败/无权限/未启用 | 不占位，不显示 |

小人数量按 10% 一档：

```text
count = clamp(ceil(worstPercent / 10), 1, 10)
```

即 0~10% 显示 1 个，60% 显示 6 个，100% 及以上固定显示 10 个。
颜色按状态档位统一作用于这一排小人，不做每个小人的渐变。

颜色只作用于以下三个地方的小人图标，不上整行、不上模型名、不上输入框背景或发送按钮：

- 模型选择器模型行右侧的繁忙度小人；
- 输入区当前模型名旁的小人（紧凑形态，见下）；
- 发送前二次确认框里的繁忙度小人。

文字标签保持主题的次级文本色，颜色不能作为唯一状态信号；色值取 `DESIGN.md` 的
success / warning / danger 语义 token，不写死十六进制。

布局约束：

- 选择器行给小人预留固定宽度槽位（最多 10 个），未填满时留空，避免行高和模型名位置跳动；
- 模型名过长时优先省略模型名，不压缩小人排；
- 小人用同一套 inline SVG，尺寸 8~10px，间距 2px，不引图片资源；
- 只有“拥堵/排队”时让最后一个小人做轻微呼吸；不要 10 个一起动；
- 无障碍：容器带 `aria-label="繁忙度 64%，7/10"`，文字标签保留。

紧凑形态：

- 输入区模型触发器只显示 1 个小人图标 + `7/10`（或 `64%`）数字，宽度固定，避免工具栏跳动；
- hover/focus/长按展示完整 10 人排和聚合数字；
- 手机选择器行默认用紧凑形态，底部详情 sheet 展示完整小人排；
- 桌面选择器行展示完整小人排。

阈值提取为常量，后续可按用户反馈调整。

## 刷新与缓存

- 缓存键：`providerId + modelId`。
- 新鲜期：5 秒；可用期：60 秒；过期后按未知处理。
- 同一键的并发请求合并，只发一次。
- 模型选择器打开：立即查询当前选中模型；其余模型在 hover/focus（桌面）或进入视口
  （手机）时懒加载。
- 切换模型：查询新模型。
- 点击发送前：缓存超过 15 秒则刷新一次，短超时 1.5 秒；失败按旧快照或未知处理，
  不阻塞发送。
- 选择器打开期间：每 15 秒刷新已加载的模型。
- 关闭选择器/切走页面：停止刷新。

## 客户端交互

### 1. 模型选择器

`ComposerProviderMenu` 的模型行右侧增加繁忙度 badge：

- 空闲、较忙、拥堵、排队四态；
- 未知状态不占位，避免列表跳动；
- hover/focus 显示 tooltip：
  `并发 32/50 · 排队 5 · 8 秒前更新`；
- 手机端用紧凑形态（1 个小人 + `7/10`），点击行内详情或底部 sheet 展示完整小人排和数字。

### 2. 输入区模型触发器

当前模型处于“拥堵/排队”时，模型名旁显示紧凑小人 + `9/10` 或短文案；不改变工具栏高度。
点击可展开详情或直接打开模型选择器。

### 3. 发送前二次确认

用户确认：**拥堵时二次确认**。触发条件：

```text
queued > 0 || pressurePercent >= 90 || worstPercent >= 90
```

且快照在 60 秒内有效。确认内容：

> 当前模型繁忙：并发 32/50，排队 5。发送后可能需要等待。
> [更换模型] [仍然发送]

行为：

- “更换模型”打开模型选择器并保持草稿；
- “仍然发送”立即提交，并在内存中记住
  `providerId + modelId` 5 分钟，期间不再重复确认；
- 数据未知/过期/接口不可用时不确认，直接发送；
- 确认框不获取焦点锁，不阻塞输入，Esc 关闭等同“仍然发送”还是取消由现有交互规范决定
  （默认关闭并保持草稿，不自动发送）。

### 4. 发送后

- 进入真实排队：显示已有 `modelQueue` 的“排队中... 前方 N 个请求”，隐藏占用率提示。
- 请求完成/失败：按现有逻辑清理；后台可选刷新一次占用率。

### 5. 移动端

- 选择器行用紧凑形态（1 个小人 + 数字）；
- 发送前确认使用底部 sheet，按钮顺序与桌面一致；
- 不展示多路由明细，只展示聚合数字。

### 6. 国际化

新增 key（中/英/日/俄/韩）：

- `chat.modelOccupancy.idle`
- `chat.modelOccupancy.busy`
- `chat.modelOccupancy.congested`
- `chat.modelOccupancy.queued`
- `chat.modelOccupancy.tooltip`
- `chat.modelOccupancy.confirmTitle`
- `chat.modelOccupancy.confirmBody`
- `chat.modelOccupancy.switchModel`
- `chat.modelOccupancy.sendAnyway`

## 架构与改动落点

```text
UI (badge / composer hint / confirm)
  → useModelQueueOccupancy hook + 进程内缓存
  → Host/Service RPC: readModelQueueOccupancy(providerId, modelId)
  → CLI adapter: createQueueOccupancyProbe
  → createNetworkProxyFetch
  → GET {providerBaseUrl}/models/{model}/occupancy
```

- `packages/contracts`：`QueueOccupancyRoute`、`QueueOccupancySnapshot`、
  `QueueOccupancyState`（idle/busy/congested/queued/unknown）与查询端口。
- `packages/provider`：Provider `api.queueOccupancy` 配置 schema
  （enabled/path/timeoutMs），`provider-api-data-schema` 同步；未配置时默认关闭。
- `apps/zcode-cli/packages/adapters/src/model/queue-occupancy.ts`：
  URL/origin 校验、复用模型 API Key 的 Bearer 头、代理/CA、超时、错误分类、聚合与缓存。
- `apps/zcode-cli/packages/bootstrap`：Host/Service 查询方法，按 `providerId + modelId`
  返回快照；不把 API Key 或原始响应放进协议 payload。
- `packages/ui`：`useModelQueueOccupancy`、选择器 badge、输入区提示、发送前确认、
  i18n；仅通过 hook 访问服务，不直接 fetch。
- 不改 `gateway-queue-notify` 的 SSE 排队链路；两者在 UI 层互斥展示。

当前实现落点：

| 层 | 文件 |
| --- | --- |
| Provider 配置 | `packages/provider/src/config/provider-data-schema.ts`、`provider-config.ts`、`resolver.ts` |
| 契约 | `apps/zcode-cli/packages/contracts/src/model/index.ts`（`QueueOccupancyRoute/Snapshot/State`） |
| 协议 | `packages/shared/src/zcode-protocol/index.ts`（`provider/readQueueOccupancy`） |
| Agent 探针 | `apps/zcode-cli/packages/adapters/src/model/queue-occupancy.ts` |
| Agent 装配 | `apps/zcode-cli/packages/bootstrap/src/zcode-protocol-entrypoint.ts`、`zcode-protocol/workspace-model-runtime.ts` |
| Host/Service | `packages/services/src/zcode-agent/zcodeAgentService.ts`、`model-provider/providerFacadeServices.ts`、`node.ts` |
| 管理端配置与下发 | `scripts/local-account-service/model-config-schema.mjs`、`admin-ui/client.js`、`client-api.mjs` |
| 管理端网关代理 | `scripts/local-account-service/gateway.mjs` |
| 客户端同步 | `packages/services/src/local-account-model-sync/sync.ts` |
| UI | `packages/ui/src/hooks/useModelQueueOccupancy.ts`、`chat-input-toolbar/ModelQueueOccupancyBadge.tsx`、`ModelConfigSelect.tsx`、`v4/composer/V4ComposerToolbar.tsx`、`v4/ConversationComposer.tsx` |

## 可观测性

- debug：每次探测的 `providerId`、`model`、`status`、`durationMs`、`routeCount`。
- info：首次失败、API Key 缺失、origin 不匹配，每个 Provider 5 分钟最多一次。
- 禁止记录 API Key、完整 URL query、响应 body、用户信息。
- 探针失败不能触发模型请求的重试、鉴权刷新或登录弹窗。

## 验收场景

- `api.queueOccupancy.enabled=true` 且 Provider 有 API Key 时，请求带
  `Authorization: Bearer <模型 API Key>`，URL origin 与 Provider baseURL 一致。
- 未启用、没有可用 API Key、Provider 不存在时，不发请求，UI 不显示 badge。
- API Key 只发往 Provider origin；构造不同 origin 的配置时请求被拒绝。
- 返回多条路由：badge 取最忙路由，tooltip 显示聚合 active/max/queued。
- `worstPercent=59` 显示空闲；`worstPercent=60` 起较忙、64 显示 7 个黄色小人；
  `85`→拥堵；`queued=1`→拥堵；`worstPercent=100`→排队。
- 401/403/404 后 5 分钟内不重复请求，UI 隐藏，发送不受影响。
- 429 退避 30 秒；5xx 重试一次；超时保留 60 秒内旧快照。
- 排队中发送：真实 `modelQueue` 优先，占用率提示隐藏。
- 拥堵时发送弹二次确认；“仍然发送”后 5 分钟内同一模型不再弹。
- 选择器打开按需加载并 15 秒刷新；关闭后停止。
- 桌面与手机布局、深浅主题、五种语言文案正常。
- 日志和状态事件中不出现 API Key、响应 body。

## 已确认决策

1. occupancy 认证直接复用该 Provider 的模型 API Key；优先 `api.access.apiKey`，
   缺失时复用该 Provider `api.headers.Authorization` 的 Bearer 值，不新增管理端 JWT。
2. API Key 失效（401/403）时静默隐藏繁忙度并冷却 5 分钟，不弹登录、不刷新模型鉴权；
   更新 Provider API Key 后随 Registry 刷新恢复。
3. 发送前二次确认的“仍然发送”在内存中按 `providerId + modelId` 记忆 5 分钟。
4. 允许一个客户端配置多个内部网关 Provider，每个 Provider 独立 `queueOccupancy` 配置，
   使用各自的模型 API Key 和 baseUrl。

## 已知缺口（后续迭代）

- 手机选择器行已用紧凑形态；底部详情 sheet 尚未实现，完整数字暂通过 title/aria 与桌面整排查看。
- 繁忙度配置只由管理端下发，客户端设置页不提供自定义 Provider 的专用表单；
  内置模型的管理端字段与网关代理见「管理端推送（内置模型）」。

## 实施顺序

1. Provider `api.queueOccupancy` schema（enabled/path/timeoutMs）与配置校验。
2. contracts 快照类型 + adapter `queue-occupancy.ts` 客户端与测试。
3. bootstrap Host 查询方法与测试。
4. UI hook、小人 badge、输入区紧凑形态、发送前确认与 i18n。
5. 浏览器验收、typecheck、lint、架构检查。
