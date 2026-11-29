# shared-deployment-capabilities

部署形态能力表的唯一来源。存在的意图：把「官方构建 / 私有化构建分别有哪些入口」从 UI 和 Host 的散点判断收口成一份只读配置。

不变量：

- 能力表是纯数据，不读取网络、不读写磁盘、不持有 React/Zustand 状态。
- 官方构建保持现有能力全开；私有化默认关闭依赖官方云端的入口。
- `resolveRuntime()` 只认 `ZCODE_DEPLOYMENT_MODE=private`，缺失时按官方构建处理。
- 调用方只消费能力表，不再自行判断 `IS_PRIVATE_DEPLOYMENT` 来决定单个入口。

与其它模块的交集：

- UI 入口通过 `DEPLOYMENT_CAPABILITIES` 读取编译期部署形态。
- Host / CLI 通过 `resolveRuntimeDeploymentCapabilities(process.env)` 读取运行时部署形态。
