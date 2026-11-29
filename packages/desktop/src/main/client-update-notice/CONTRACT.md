# client-update-notice

私有化构建在构建期关闭 `electron-updater` 后，唯一的手动更新提示入口。

不变量：

- 只有 `IS_PRIVATE_DEPLOYMENT && ZCODE_PRODUCT_FLAVOR === "production" && !ZCODE_AUTO_UPDATE_ENABLED`
  时启用；官方构建不注册定时器、不发起额外请求。
- 只读取 `/api/v1/client/configs` 的 `clientUpdate`；请求失败、字段缺失或版本不更高时静默，不阻塞主界面。
- 同一进程内同一版本最多自动提示一次；手动检查始终给出“有更新 / 已是最新 / 未配置 / 失败”之一。
- 发现更新时把 `{ latestVersion, downloadUrl }` 保存在主进程内存并广播给 renderer；帮助菜单、Windows
  标题栏菜单、标题栏更新按钮和设置页据此展示常驻入口，点击直接打开下载地址。检查失败保留上一次已知
  更新，避免入口闪烁；已是最新或未配置时清除。
- 只打开 HTTP(S) 下载地址，不自动下载、不执行安装包，也不写持久化状态。
- 不持有会话、Host、Agent 或 workspace 状态；窗口只作为原生对话框的 parent。

与其它模块的交集：Desktop main 在创建主窗口后调用 `startClientUpdateNotice`；`desktopCommandHandlers`
的「检查更新」在自动更新关闭时调用 `checkClientUpdateManually`。协议、时序与验收见
`docs/desktop/manual-client-update.md`。
