# 私有化客户端手动更新提示

状态：已实现。适用范围：`ZCODE_DEPLOYMENT_MODE=private` 且未启用
`ZCODE_AUTO_UPDATE` 的桌面安装包。私有化构建默认关闭 `electron-updater` 自动更新，本规格提供
“发现新版本 → 打开下载地址 → 用户手动安装”的最小更新链路。启用自动更新后的行为见
[私有化客户端自动更新](private-auto-update.md)。

## 1. 目标与非目标

目标：

- 自建控制面能通过一个公开接口告知桌面客户端最新版本与安装包下载地址。
- 客户端启动后与定时轮询检查；发现更高版本时弹原生对话框，用户选择后由系统浏览器打开下载地址。
- “帮助 → 检查更新”在自动更新关闭时仍然可用，并给出明确结果。

非目标：

- 不做自动下载、静默安装、差分更新、灰度通道与安装包签名校验。
- 不改变官方构建的 `electron-updater` / manifest 更新链路。
- 不做 Web 产物的版本提示；Web 刷新页面即加载最新静态资源。
- 不持久化“稍后”状态；同一进程内同一版本只提示一次。

## 2. 服务端接口

复用公开接口 `GET /api/v1/client/configs?app_version=<version>&platform=<platform>`，在
`data.configs` 下新增可选字段：

```json
{
  "code": 0,
  "data": {
    "configs": {
      "clientUpdate": {
        "latestVersion": "4.2.0",
        "downloadUrl": "https://releases.internal/zcode/ZCode-4.2.0-arm64.dmg"
      }
    }
  }
}
```

生成规则（local-account-service）：

- 最新版本（管理端配置或 `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION`）必须是合法 semver，且能解析到
  可用下载来源时才下发；任一条件不满足时整个字段省略，客户端保持静默。
- 下载来源按优先级解析，平台取自请求的 `platform` 参数并把 `-` 替换为 `_` 后大写
  （如 `darwin-arm64` → `DARWIN_ARM64`）：
  1. `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_<PLATFORM>_<ARCH>`；
  2. `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL`；
  3. `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_<PLATFORM>_<ARCH>`；
  4. `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY`。
- 前两项是显式 HTTP(S) 地址；对象键会映射为账号服务的
  `${publicOrigin}/client-packages/<key>` 下载地址，由账号服务从 MinIO 流式代理，客户端不直接
  访问 MinIO。对象键只允许 `client-packages/` 前缀与安装包扩展名（`.dmg`、`.exe`、`.msi`、
  `.pkg`、`.AppImage`、`.deb`、`.rpm`、`.zip`、`.tar.gz`、`.tgz`）。
- 服务端不比较版本，也不读取客户端版本；版本比较与提示完全由客户端完成。

管理端可在 `/admin/client-packages` 的「更新配置」中编辑最新版本、通用/平台安装包与下载地址，
写入 `admin_settings.client_update`。安装包对象键只能从页面下方已上传的列表中选择，保存时会
再次校验对象存在，避免引用被删除的安装包。解析时逐字段合并：同一层级（平台专属或通用）内管理端
配置优先于环境变量，下载来源仍保持「平台专属 > 通用」「显式 URL > 对象键」；空字段回退环境变量，
保存后下一次 `/api/v1/client/configs` 立即生效，不需要重启账号服务。写操作需要
`client_packages.manage` 权限，并记录 `client_update.config.update` 审计日志。

平台参数只接受 `[a-z0-9]+-<arm64|x64|ia32>` 形式，其他值只使用通用配置。

安装包可通过管理端「客户端安装包」页上传，也可直接写入 MinIO 的 `client-packages/` 前缀；
管理端单文件上限 500MB。上传完成后把对象键填入「更新配置」表单或上面的环境变量。

## 3. 客户端行为

状态所有者：Desktop main 的 `client-update-notice` 模块。Renderer、Host、会话运行时都不参与。

启用条件（`shouldUseManualClientUpdate()`）：

```text
IS_PRIVATE_DEPLOYMENT === true
  && ZCODE_PRODUCT_FLAVOR === "production"
  && ZCODE_AUTO_UPDATE_ENABLED === false
```

私有化默认构建满足该条件；启用自动更新（`ZCODE_AUTO_UPDATE=1` 且已签名）后
`ZCODE_AUTO_UPDATE_ENABLED === true`，本检查不注册，由 feed 自动更新接管。官方构建（包括未开启
自动更新的官方构建）同样不注册本检查，继续使用原有更新器与“检查更新”回执。

- 启动后延迟 5 秒首次检查，之后每 4 小时轮询一次；定时器 `unref`，不阻止退出。
- 只有发现严格更高的 semver 且存在可用窗口时才弹窗；同一进程内同一版本只提示一次。
- 弹窗按钮：`下载更新`（`shell.openExternal(downloadUrl)`）与 `稍后`。
- 发现更高版本时同时把 `{ latestVersion, downloadUrl }` 保存在 main 内存，并通过现有
  `UpdateStateChanged` 广播给 renderer：
  - 帮助菜单、Windows 标题栏菜单和托盘菜单显示「发现新版本 vX」，点击直接打开下载地址；
  - 标题栏更新按钮显示下载入口，点击打开同一地址；
  - 设置 → 通用显示「发现新版本 vX」与下载按钮。
- 新窗口或 renderer 刷新后通过 `GetUpdateState` 补发同一状态；已是最新或未配置时清除入口，
  检查失败保留上一次已知更新。
- 不阻塞主界面创建，不改变 Host / Agent / 会话状态；检查失败只写日志。
- 手动入口：帮助菜单 / 托盘 / Windows 标题栏菜单的“检查更新”在自动更新关闭时调用同一检查。
  - 有更新：与启动检查相同的弹窗。
  - 无更新：提示“已是最新版本”。
  - 控制面未配置：提示“未配置更新源，请联系管理员”。
  - 请求失败：提示“检查更新失败，请稍后重试”。
- 强制更新门禁仍先执行；强更弹窗的“手动升级”优先打开 `clientUpdate.downloadUrl`，未配置时保留
  原有 `${origin}/cn|/en` 行为。

## 4. 时序

```mermaid
sequenceDiagram
  participant M as Desktop main
  participant W as 主窗口
  participant S as 自建账号服务
  participant B as 系统浏览器
  M->>W: 创建主窗口
  M->>M: 启动后延迟 5s（之后每 4h）
  M->>S: GET /api/v1/client/configs?app_version&platform
  S-->>M: data.configs.clientUpdate
  alt 没有配置或版本不更高
    M->>M: 静默结束，等待下一轮
  else 发现更高版本
    M->>W: 以主窗口为 parent 弹原生对话框
    alt 用户点击“下载更新”
      M->>B: shell.openExternal(downloadUrl)
    else 用户点击“稍后”
      M->>M: 本进程不再提示该版本
    end
  end
```

## 5. 并发与幂等

- `started` 保证启动检查与轮询只注册一次。
- `checkInFlight` 保证同一时刻只有一个请求；手动检查与轮询重叠时复用在飞结果。
- `lastPromptedVersion` 只记录已提示过的版本，避免轮询重复弹窗；不写磁盘。
- 响应解析失败、`code != 0`、版本非法或下载地址非法都视为“未配置”，不作负面缓存，下一轮可重试。
- 检查请求超时 10 秒、响应体上限 1 MiB，沿用 `forceUpdateGuard` 的请求实现。

## 6. 安全边界

- 只接受 `http:` / `https:` 绝对地址；服务端与客户端双重校验。
- 使用对象键时只允许 `client-packages/` 前缀与安装包扩展名，拒绝路径穿越；客户端始终访问账号服务，
  不接触 MinIO 地址与凭据。
- 不自动下载或执行安装包；下载动作交给系统浏览器，安装由用户完成。
- 内网分发仍需自行保证安装包可信：macOS 需要 Developer ID 签名与公证，Windows 需要
  Authenticode 签名，否则 Gatekeeper / SmartScreen 会拦截。
- 不向官方域名发请求：接口 origin 来自现有 `resolveZCodeEndpointOrigin` 的解析结果。

## 7. 验收

| ID     | 场景 / 断言                                                                                                                       |
| ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| MCU-01 | 未配置 `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION` → 启动与手动检查均不弹更新提示，日志无错误                                           |
| MCU-02 | 配置更高版本与 `darwin-arm64` 专属地址 → 弹窗；点击“下载更新”打开该地址                                                           |
| MCU-03 | 配置版本等于或低于当前版本 → 启动静默；手动检查提示“已是最新版本”                                                                 |
| MCU-04 | 平台专属地址缺失 → 回退 `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL`                                                                       |
| MCU-05 | 版本非法或下载地址非 HTTP(S) → 服务端省略 `clientUpdate`；客户端解析时同样丢弃                                                    |
| MCU-06 | 同时配置 `forceUpdate.minimalVersion` → 先执行强更门禁；手动升级优先打开 `clientUpdate.downloadUrl`                               |
| MCU-07 | 官方构建（`IS_PRIVATE_DEPLOYMENT=false`，无论自动更新是否开启）→ 不注册手动检查，不产生额外请求                                   |
| MCU-08 | 同一进程轮询多轮 → 同一版本最多弹窗一次；点击“稍后”不写持久化状态                                                                 |
| MCU-09 | 配置 `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY` → `clientUpdate.downloadUrl` 指向账号服务 `/client-packages/*`；下载返回 MinIO 中的安装包 |
| MCU-10 | 管理端保存最新版本与对象键 → 不重启账号服务，下一次 `/client/configs` 返回新配置；清空字段回退环境变量                            |
| MCU-11 | 管理端只能从已上传列表选择对象键；引用已删除的安装包时页面提示，保存被拒绝                                                        |
| MCU-12 | 发现更新后帮助菜单显示「发现新版本 vX」，标题栏/设置入口可见；点击均打开下载地址，清除后恢复「检查更新」                          |
