# local-account-quota-ui

设置页「使用统计」中的本地账号额度只读卡片与读取 hook。

不变量：

- 快照 `available=false` 时组件返回 null，不渲染空卡或零值占位。
- 卡片不参与鉴权；请求是否超限只由本地账号服务网关判定。
- 读取失败保留上一份快照并提示，不阻塞 App Usage 其他模块。
- 只依赖 `IUsageStatsService.getLocalAccountQuota` 的可选能力；官方 Z.ai/BigModel 环境不展示。
