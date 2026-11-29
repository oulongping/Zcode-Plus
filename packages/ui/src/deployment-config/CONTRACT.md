# deployment-config-ui

自建控制面下发能力的 UI 投影：构建期能力表为默认值，运行时 `deploymentCapabilities` 逐项覆盖。

不变量：

- 服务端只下发自己确实提供的能力；未下发的键保持构建期默认值。
- 读取失败或未登录时继续使用构建期能力，不阻塞 UI。
- 该 hook 只提供展示层能力，不替代 Host / CLI 的强制拒绝。
- 分享、语音、远控、Sites、官方搜图、Coding Plan、Rewards、营销仍由构建期决定，不由运行时开启。
