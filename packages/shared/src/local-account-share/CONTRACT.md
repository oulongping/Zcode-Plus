# shared-local-account-share

私有化部署的分享信息协议：部署地址、注册开关与邀请链接。

不变量：

- 只承载分享所需的只读事实，不包含邀请关系、奖励或账号状态。
- 注册链接是否可用只由服务端 `registration_enabled` 决定，客户端不得自行推断。
- 原始响应只在 Host 侧解析；UI 只消费 `LocalAccountShareInfo`。
