# 私有化客户端自动更新

状态：已实现。适用范围：`ZCODE_DEPLOYMENT_MODE=private` 且构建期显式设置 `ZCODE_AUTO_UPDATE=1`
的桌面安装包。官方构建继续使用服务端 manifest 更新链路，不受本文影响。

## 1. 目标与边界

目标：

- 客户端发现更高版本后在帮助菜单、Windows 标题栏菜单、标题栏更新按钮和设置页展示更新入口。
- 用户点击一次即完成「下载 → 校验 → 安装 → 重启」，不再二次确认。
- 重启进入新版本后展示本次更新日志；更新日志由管理端按版本维护，多平台共用。
- 更新流量只走自建控制面，不访问官方更新域名。

非目标：

- 不支持差分更新、灰度通道和按用户分批发布。
- Linux 只有 `.AppImage` 参与自更新；`deb` / `rpm` / `pacman` 仅用于首次安装。
- 本方案不生成签名证书；未签名构建不会启用自动更新（见第 5 节）。

## 2. 构建开关与产物要求

| 变量                          | 说明                                                               |
| ----------------------------- | ------------------------------------------------------------------ |
| `ZCODE_AUTO_UPDATE=1`         | 私有化构建启用自动更新；默认关闭                                   |
| `ZCODE_ENABLE_MAC_SIGN=1`     | macOS 构建启用签名；需同时提供 `APPLE_SIGNING_IDENTITY`/`CSC_NAME` |
| `ZCODE_ENABLE_WINDOWS_SIGN=1` | Windows 构建启用 Authenticode 签名                                 |

产物要求：

| 平台    | 自动更新产物 | feed 文件           | 说明                                            |
| ------- | ------------ | ------------------- | ----------------------------------------------- |
| macOS   | `.zip`       | `latest-mac.yml`    | Squirrel.Mac 不支持 `.dmg`；`.dmg` 只做首次分发 |
| Windows | NSIS `.exe`  | `latest.yml`        | 需要 Authenticode 签名                          |
| Linux   | `.AppImage`  | `latest-linux*.yml` | x64 为 `latest-linux.yml`，arm64/ia32 带后缀    |

`packages/desktop/electron-builder.config.js` 在启用私有化自动更新时执行签名 gate：macOS 未开启签名
或缺少身份、Windows 未开启签名时直接报错退出，避免产出「能提示更新、装不上」的安装包。

## 3. 自建 feed

客户端通过 `electron-updater` 的 generic provider 请求：

```text
${ZCODE_BASE_URL}/client-updates/<platform>-<arch>/<channelFile>
```

`ZCODE_BASE_URL` 为构建期编译进 Main 的自建控制面 origin，运行时忽略 `ZCODE_UPDATE_FEED_URL` 等
覆盖参数。`<platform>-<arch>` 使用 Node 风格命名（`darwin-arm64`、`win32-x64`、`linux-x64`）。

账号服务根据管理端配置生成 YAML：

```yaml
version: 4.2.0
files:
  - url: http://zcode.intranet:4780/client-packages/ZCode-4.2.0-arm64-mac.zip
    sha512: <base64>
    size: 123456789
path: http://zcode.intranet:4780/client-packages/ZCode-4.2.0-arm64-mac.zip
sha512: <base64>
size: 123456789
releaseDate: 2026-11-29T00:00:00.000Z
releaseName: ZCode 4.2.0
releaseNotes: |-
  ## 本次更新

  - 修复自动更新
```

- `url` 为 `${publicOrigin}/client-packages/<对象键>` 的绝对地址。
- `sha512` 必须以 base64 编码，`size` 为字节数；账号服务首次请求时从 MinIO 流式计算并缓存到
  `client_package_metadata`，管理端保存自动更新配置时也会提前计算。
- 平台未配置自动更新安装包、未填写最新版本或对象不存在时返回 404；对象存储未配置或校验值不可用时
  返回 503。客户端此时保持原状态，不会回退官方源。
- 响应带 `cache-control: no-store`，发布新版本后无需等待 CDN 缓存。

## 4. 管理端配置

管理端 `/admin/client-packages` 的「更新配置」新增「自动更新（electron-updater）」区块：

- `latestVersion`：必填，semver；启用自动更新后客户端的版本比较基准。
- 各平台自动更新安装包：按扩展名过滤的下拉框（macOS `.zip`、Windows `.exe`、Linux `.AppImage`），
  保存时校验对象存在并计算 sha512/size。
- `releaseName`、`releaseDate`、`releaseNotes`：按版本一份、多平台共用；`releaseNotes` 为 Markdown，
  上限 64 KiB，重启后展示。
- 保存写入 `admin_settings.client_update`，下一次 feed 请求立即生效，无需重启账号服务。

未配置自动更新安装包时，原有手动更新链路（`clientUpdate` + `manualDownloadUrl`）继续工作；配置后
`shouldUseManualClientUpdate()` 自然为 false，避免两套入口同时出现。

## 5. 客户端状态流

```mermaid
sequenceDiagram
  participant U as 用户
  participant R as Renderer
  participant M as Desktop main
  participant S as 自建账号服务
  M->>S: 启动时立即检查，之后每 15min（发现更新后 2min）请求 feed
  S-->>M: latest-mac.yml
  alt 远端版本更高
    M->>R: update-available（帮助菜单/标题栏/设置页出现「发现新版本」）
    U->>R: 点击更新入口
    R->>M: DownloadUpdate { installAfterDownload: true }
    M->>S: 下载安装包并校验 sha512
    M->>M: 持久化本次更新日志
    M->>M: quitAndInstall(false, false)
    Note over M: 应用退出并由安装器重启
    M->>M: 启动后 hydrate pending release notes
    M->>R: PostUpdateReleaseNotes
    R->>U: 展示更新日志对话框
  else 版本不更高
    M->>M: 保持 idle，等待下一轮
  end
```

- 只有用户显式点击触发的下载会设置 `installAfterDownloadRequested`；后台下载或窗口内下载完成后
  仍保持 `update-downloaded`，由用户点击「重启以更新」。
- 安装前先把 `releaseName`/`releaseNotes`/`releaseDate`/版本写入待展示状态；重启后只有版本已提升才
  下发，避免下载未安装时提前展示。
- Renderer 仅在 `IS_PRIVATE_DEPLOYMENT && ZCODE_AUTO_UPDATE_ENABLED` 时弹更新日志对话框；官方
  构建保持原有静默 ack。
- 下载失败、取消或用户跳过版本时清除自动安装标记，下次点击重新下载。

## 6. 部署与验证

1. 构建：`ZCODE_AUTO_UPDATE=1`（并完成对应平台签名）执行 `./scripts/deploy/build-desktop-mac.sh`
   等脚本；未签名时构建会失败。
2. 上传产物：管理端上传 `.zip`（macOS）、`.exe`（Windows）、`.AppImage`（Linux），以及用于首次
   安装的 `.dmg`/`.exe` 等。
3. 配置：管理端填写最新版本、各平台自动更新安装包与更新日志。
4. 反向代理：nginx 除 `/client-packages/` 外还需转发 `/client-updates/` 到账号服务端口。
5. 验证：
   - 旧版本客户端启动后出现「发现新版本」；
   - 点击一次后自动下载、退出、安装并重启；
   - 重启后展示本次更新日志，关闭后不再重复展示；
   - 未配置自动更新产物的平台保持手动更新入口，不出现自动安装。

## 7. 验收清单

| ID     | 场景 / 断言                                                                            |
| ------ | -------------------------------------------------------------------------------------- |
| PAU-01 | `ZCODE_AUTO_UPDATE` 未设置 → 构建产物不初始化自动更新，手动更新链路可用                |
| PAU-02 | 私有化 + 自动更新 + macOS 未签名 → 构建失败，提示缺少签名身份                          |
| PAU-03 | feed 返回 YAML，`sha512` 为 base64、`size` 与对象一致，含 `releaseName`/`releaseNotes` |
| PAU-04 | 平台未配置自动更新安装包 → feed 404；对象存储未配置 → 503；客户端不回退官方源          |
| PAU-05 | 点击更新入口一次 → 自动下载完成后退出并重启，无需再次点击                              |
| PAU-06 | 重启后展示本次更新日志；关闭对话框后同版本不再展示                                     |
| PAU-07 | 管理端更新版本与更新日志 → 下一次检查即生效，无需重启账号服务                          |
| PAU-08 | 未配置自动更新安装包但配置了 `clientUpdate` → 旧客户端仍走手动下载提示                 |
