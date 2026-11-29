# desktop-update

UI 侧读取桌面更新状态的唯一入口：自动更新与私有化手动更新共用 main 发布的 `UpdateStatePayload`。

不变量：

- main 是唯一状态所有者；本模块只订阅 `GetUpdateState` / `UpdateStateChanged`，不自行请求控制面、不比较版本。
- `manualDownloadUrl` 只由私有化手动更新状态携带；入口点击必须走系统浏览器打开该地址，不能进入自动更新下载/安装流程。
- Preview 身份隐藏更新入口；production 才显示。
- 帮助菜单、Windows 标题栏菜单、标题栏按钮和设置页共用同一份状态与文案。
