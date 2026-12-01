# 内网 AI 网关排队通知

Status: 设计已确认，待实现

> 发送前的模型繁忙度探针（管理端 occupancy 接口）见
> [网关模型繁忙度](./gateway-queue-occupancy.md)。两者关系：occupancy 负责发送前预估，
> 排队事件负责发送后的真实位置；进入排队态后占用率提示让位给真实排队位置。

## 背景

内网 AI 网关在容量不足时会把模型请求放进服务端队列。客户端可以主动声明需要排队进度；
网关按 OpenAI Chat / Responses 和 Anthropic 两套协议下发排队进度、排队失败错误和正常响应。

ZCode 现有链路把模型 SSE 原样交给 AI SDK，并已有 provider business error、retry-after 和
`ModelNetworkStatusEvent` 基础设施。本次适配只扩展 adapter 的 fetch 边界和运行态投影，不修改
AI SDK，也不为网关新增原始响应旁路。

## 配置

`~/.zcode/cli/config.json` 新增全局开关，默认开启：

```json
{
  "modelStream": {
    "queueNotify": true
  }
}
```

- `true`：每个模型请求在 fetch 边界补 `x-queue-notify: true`，并解析排队进度和排队失败报文。
- `false`：不补头，也不安装 SSE 排队帧处理；请求行为与旧版本一致。
- Provider `api.headers` 显式配置同名头（大小写不敏感）时以配置值为准，即使配置为 `false`
  也不覆盖；网关侧总开关关闭时带头无效，由服务端决定。
- 该值在模型 adapter 构造时读取，修改后需要新建 agent/runtime 才会生效。

## 请求头

`x-queue-notify: true` 由 gateway queue fetch 在发送前合并，不进入
`createModelRequestAttributionHeaders`，也不写入请求归因日志；现有 `api.headers` 和 SDK
默认头优先，未被覆盖时才补。

## 响应报文

### 排队进度

任何 SSE frame，只要 `data` JSON 顶层带 `queue` 字段，就是排队进度：

```text
data: {"choices":[{"index":0,"delta":{"content":""},"finish_reason":null}],
       "queue":{"position":37,"status":"queued","max_wait_seconds":600}}
```

```text
event: ping
data: {"type":"ping","queue":{"position":37,"status":"queued","max_wait_seconds":600}}
```

处理规则：

- 先判 `queue` 再判内容：带 `queue` 的 frame 一律视为进度，不从 `delta.content` 为空推导空回复。
- 排队 frame 在协议边界被消费，不交给 AI SDK，避免空 delta、无 `type` 的 Responses 占位
  chunk 或 Anthropic ping 干扰后续空 completion 判定。
- `finish_reason: null` 是排队占位，不是结束标记。
- 位置更新或状态变化时发布 `model_request_queue_wait`；相同位置的心跳在 runner 侧去重。
- 第一条非排队、非注释的数据 frame 到达时，发布一次 `queue: null`，表示排队结束、正式开始响应。
- 每个排队进度帧都重置 `modelStream.idleTimeoutMs` 的 SSE idle 计时：排队帧不进入 AI SDK，
  不重置的话单次排队超过默认 600s 会被误判成断流。
- SSE 注释行（`: queued 37`）原样透传，标准解析器会忽略；注释不触发排队结束。
- 非 JSON frame、`data: [DONE]` 和其他 frame 原样透传，不改变 frame 顺序。

### 排队失败

```text
event: error
data: {"error":{"type":"server_busy","code":"queue_saturated",
       "message":"...","retry_after":5,
       "queue":{"position":128,"capacity":300,"max_wait_seconds":600}}}
```

或同构 JSON body（HTTP 503 / 499）。处理规则：

- `queue_full`、`queue_saturated`、`queue_timeout` 归为可重试失败：
  `queue_full` / `queue_saturated` → `provider_overloaded`，`queue_timeout` → `timeout`。
- `error.retry_after`（秒）或 `error.retry_after_ms`（毫秒）进入
  `ProviderBusinessError.retryAfterMs`，优先于响应头 `retry-after`；仍受现有
  「5 分钟或短于当前指数退避」上限约束，避免异常值造成不可控等待。
- 其他业务 code 的既有分类不变。HTTP 499 只在命中队列 code 时变为可重试，不扩散到通用 499。
- 收到失败帧即结束本轮流；客户端不继续等待 chunk。

## 运行态与 UI

新增状态事件：

```ts
interface ModelRequestQueueWaitStatusEvent {
  type: "model_request_queue_wait";
  queue: {
    position: number | null;
    status?: string;
    capacity?: number;
    maxWaitSeconds?: number;
  } | null;
}
```

- runner 在每次 attempt 解析出 resolved model 后，把进度回调挂到该 attempt 的
  `streamTiming`；fetch 层只负责上报，不直接访问 session。
- 事件经既有 `ModelStatusSink` 进入 `SessionEventType.ModelNetworkStatus`，和其他模型网络
  状态共享 trace/attempt/requestId。
- V4 投影把它写入 `control.modelQueue`；`queue: null`、`model_request_started`、
  `model_retry_scheduled`、`model_request_completed` 和非可重试 `model_request_failed`
  都清空该运行态。
- 桌面和手机 V4 时间线在运行轮底部的加载位显示「排队中，前方 N 个请求」；有 retry 状态时
  仍优先显示 retry。`position` 缺失时只显示「排队中」。
- 旧 `session_info_update._meta.zcode.apiRetry` 链路不改：排队位置是 V4 运行态，
  不写入持久化会话或旧任务投影。

## 日志

- 每次进度只写 debug：`event=model.gateway.queue`，包含 `providerId`、`position`、
  `status`、`capacity`、`maxWaitSeconds`，不记录 URL、header 或正文。
- 排队失败沿用现有 `model_request_failed` / `model_retry_scheduled` 日志，`retryAfterMs`
  进入既有诊断字段。

## 验收场景

- 默认配置下，OpenAI-compatible 流请求带 `x-queue-notify: true`；配置关闭或 provider
  显式配置同名头时不覆盖。
- OpenAI Chat 排队 chunk 被消费，空 `delta.content` 不产生空回复、不触发 empty completion retry，
  后续正文正常输出。
- Anthropic `event: ping` 带 `queue` 时被消费；普通 ping 原样透传。
- 注释行 `: queued N` 不打断流，也不提前结束排队状态。
- 排队位置变化发布 `model_request_queue_wait`；同一位置心跳不重复发布；首个正文 frame 前发布
  `queue: null`。
- 排队进度持续到达时 SSE idle timeout 不触发；排队静默超过 idle timeout 仍按既有
  `model_stream_stalled` 处理。
- SSE `event: error` 和 HTTP 503/499 同构 JSON 的 `queue_saturated` 被识别为可重试，
  `retry_after: 5` 转成 `retryAfterMs = 5000`；`queue_timeout` 归类为 timeout。
- 非队列业务 code 的 499 仍保持原终止语义。
- V4 投影写入和清理 `control.modelQueue`，`conversationSnapshotSchema` 解析通过。
- UI 只在 live turn 的加载位显示排队位置，历史 turn 不显示。

## 测试覆盖

- adapter：`packages/adapters/tests/gateway-queue-notify.test.ts` 覆盖头注入、帧消费、
  注释行、排队结束、SSE 与 JSON body 的 `retry_after`、queue code 分类。
- bootstrap：`packages/bootstrap/tests/product-projection.test.ts` 覆盖
  `model_request_queue_wait` 的写入、清理和 schema。
- 配置：`packages/adapters/tests/config.test.ts` 覆盖 `modelStream.queueNotify` 默认值和显式关闭。
