# shared-local-account-quota

本地账号服务额度协议：账号/组织额度、周期窗口与用量的唯一类型与运行时校验来源。

不变量：

- `available=false` 时不带任何额度事实；UI 不得用缺省值推断“不限”。
- 组织额度是个人额度的硬上限；`effective` 已由服务端合并，客户端不再二次推导。
- 原始响应只在 Host 侧解析，不持久化；客户端快照不包含 JWT、endpoint 或上游 Key。

与其它模块的交集：

- Host 侧 `local-account-model-sync` 的额度 provider 使用本协议解析响应。
- UI 侧 `local-account-quota-ui` 只依赖本模块的 `LocalAccountQuotaSnapshot`。
