# local-account-share-ui

私有化部署分享面板：邀请同事与分享当前任务。

不变量：

- 不加载官方奖励网页，不依赖官方 OAuth。
- 邀请信息不可用时只保留任务分享入口，不渲染空白邀请区块。
- 分享不写服务端状态；注册链接是否展示由服务端 `registrationEnabled` 决定。
- 任务分享复用现有 `openShare(taskId)`，不维护第二套分享状态。
