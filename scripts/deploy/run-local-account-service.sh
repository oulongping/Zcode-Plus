#!/usr/bin/env bash
# 生产环境前台运行本地账号服务：Client API（4780）+ Authorize（4743）+ Admin（4782）。
# 供 systemd / pm2 等进程管理器托管；不要用 nohup 手工长期运行。
#
# 配置文件：
#   读取仓库根 .env → .env.local → .env.development.local（后者覆盖前者，显式环境变量优先）；
#   也可用 LOCAL_ACCOUNT_ENV_FILE=/etc/zcode/local-account.env 指定单个文件。
#   .env.development / .env.production 是构建期/前端配置，不会被账号服务读取。
#
# 必需环境变量：
#   LOCAL_ACCOUNT_DATABASE_URL   PostgreSQL 连接串
#   LOCAL_ACCOUNT_WEB_ORIGIN     Web 登录回调 origin，例如 http://zcode.intranet:8080
#
# 可选环境变量：
#   LOCAL_ACCOUNT_HOST                   监听地址，默认 127.0.0.1；局域网部署填可达 IP
#   LOCAL_ACCOUNT_CERT_DIR               证书与加密密钥目录，默认 <repo>/.local-account
#   LOCAL_ACCOUNT_ADMIN_SECRET_KEY       32 字节 base64url/hex；未设置则使用证书目录下 admin-secret.key
#   LOCAL_ACCOUNT_ALLOW_REGISTRATION=1   允许登录页网页注册；生产默认关闭
#   LOCAL_ACCOUNT_PUBLIC_ORIGIN          生成帮助/反馈/安装包链接的公开 origin；走反向代理时设为 Web 地址
#   LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR 包含 marketplace.json 与 assets/ 的内部插件市场目录
#   LOCAL_ACCOUNT_FORCE_UPDATE_MINIMAL_VERSION  客户端强制更新下限，如 4.0.0
#   LOCAL_ACCOUNT_CLIENT_LATEST_VERSION  客户端手动更新最新版本，如 4.2.0
#   LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY     MinIO 安装包对象键（通用）
#   LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_<PLATFORM>_<ARCH>  平台专属对象键，优先于通用键
#   LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL    外部安装包地址，优先于对象键
#   LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_<PLATFORM>_<ARCH> 平台专属外部地址
#   MINIO_ENDPOINT / MINIO_ACCESS_KEY / MINIO_SECRET_KEY / MINIO_BUCKET
#                                        安装包、插件包与反馈附件共用的对象存储
#
# 额外参数会透传给 scripts/dev-local-account-service.mjs，例如 --admin-port 4783。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/_common.sh"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<'EOF'
用法: ./scripts/deploy/run-local-account-service.sh [额外参数]

前台运行本地账号服务（API 4780 / Authorize 4743 / Admin 4782），用于 systemd/pm2。

配置文件:
  读取仓库根 .env → .env.local → .env.development.local（后者覆盖前者，显式环境变量优先）
  LOCAL_ACCOUNT_ENV_FILE          指定单个 env 文件，例如 /etc/zcode/local-account.env
  .env.development / .env.production 是构建期/前端配置，不注入账号服务

必需环境变量:
  LOCAL_ACCOUNT_DATABASE_URL   PostgreSQL 连接串
  LOCAL_ACCOUNT_WEB_ORIGIN     Web 登录回调 origin

可选环境变量:
  LOCAL_ACCOUNT_HOST                   监听地址，默认 127.0.0.1
  LOCAL_ACCOUNT_CERT_DIR               证书与密钥目录，默认 <repo>/.local-account
  LOCAL_ACCOUNT_ADMIN_SECRET_KEY       管理端加密密钥
  LOCAL_ACCOUNT_ALLOW_REGISTRATION=1   允许网页注册（默认关闭）
  LOCAL_ACCOUNT_PUBLIC_ORIGIN          生成帮助/反馈/安装包链接的公开 origin
  LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR 内部插件市场目录（marketplace.json + assets/）

客户端更新:
  LOCAL_ACCOUNT_FORCE_UPDATE_MINIMAL_VERSION  强制更新下限，如 4.0.0
  LOCAL_ACCOUNT_CLIENT_LATEST_VERSION         手动更新最新版本，如 4.2.0
  LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY            MinIO 安装包对象键（通用）
  LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_<PLATFORM>_<ARCH>  平台专属对象键，优先
  LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL           外部安装包地址，优先于对象键
  LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_<PLATFORM>_<ARCH> 平台专属外部地址
  MINIO_ENDPOINT / MINIO_ACCESS_KEY / MINIO_SECRET_KEY / MINIO_BUCKET
                                              安装包、插件包与反馈附件对象存储

管理端: https://<LOCAL_ACCOUNT_HOST>:4782/admin
安装包上传: https://<LOCAL_ACCOUNT_HOST>:4782/admin/client-packages
EOF
  exit 0
fi

require_node

# 先加载配置文件，再校验必需变量；进程环境变量优先于文件值。
ENV_EXPORTS_SCRIPT="$ROOT_DIR/scripts/local-account-service/env-file-exports.mjs"
if [[ -n "${LOCAL_ACCOUNT_ENV_FILE:-}" ]]; then
  if [[ ! -f "$LOCAL_ACCOUNT_ENV_FILE" ]]; then
    echo "LOCAL_ACCOUNT_ENV_FILE 不存在：$LOCAL_ACCOUNT_ENV_FILE" >&2
    exit 1
  fi
  env_exports="$(node "$ENV_EXPORTS_SCRIPT" "$LOCAL_ACCOUNT_ENV_FILE")"
  echo "[deploy] env file: $LOCAL_ACCOUNT_ENV_FILE"
else
  env_exports="$(node "$ENV_EXPORTS_SCRIPT" \
    "$ROOT_DIR/.env" "$ROOT_DIR/.env.local" "$ROOT_DIR/.env.development.local")"
  echo "[deploy] env files: repo .env / .env.local / .env.development.local (if present)"
fi
if [[ -n "$env_exports" ]]; then
  eval "$env_exports"
fi

if [[ -z "${LOCAL_ACCOUNT_DATABASE_URL:-}" ]]; then
  echo "缺少 LOCAL_ACCOUNT_DATABASE_URL：请通过环境变量、配置文件或 systemd EnvironmentFile 提供。" >&2
  exit 1
fi
if [[ -z "${LOCAL_ACCOUNT_WEB_ORIGIN:-}" ]]; then
  echo "缺少 LOCAL_ACCOUNT_WEB_ORIGIN：Web 登录完成后需要跳回该 origin。" >&2
  exit 1
fi

LOCAL_ACCOUNT_HOST="${LOCAL_ACCOUNT_HOST:-127.0.0.1}"
LOCAL_ACCOUNT_CERT_DIR="${LOCAL_ACCOUNT_CERT_DIR:-$ROOT_DIR/.local-account}"

# 版本配了但没有任何下载来源时，客户端会一直静默；启动阶段给出明确提示。
has_client_update_source=0
if [[ -n "${LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY:-}" || -n "${LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL:-}" ]]; then
  has_client_update_source=1
else
  while IFS= read -r name; do
    case "$name" in
      LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_* | LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_*)
        has_client_update_source=1
        break
        ;;
    esac
  done < <(compgen -e)
fi
if [[ -n "${LOCAL_ACCOUNT_CLIENT_LATEST_VERSION:-}" && "$has_client_update_source" != "1" ]]; then
  echo "[deploy] 警告：已配置 LOCAL_ACCOUNT_CLIENT_LATEST_VERSION，但未配置安装包对象键或下载地址；客户端不会收到更新提示。" >&2
fi

args=(
  --host "$LOCAL_ACCOUNT_HOST"
  --database-url "$LOCAL_ACCOUNT_DATABASE_URL"
  --cert-dir "$LOCAL_ACCOUNT_CERT_DIR"
  --web-dev-origin "$LOCAL_ACCOUNT_WEB_ORIGIN"
)
if [[ "${LOCAL_ACCOUNT_ALLOW_REGISTRATION:-0}" != "1" ]]; then
  args+=(--no-registration)
fi

echo "[deploy] starting local account service host=$LOCAL_ACCOUNT_HOST cert_dir=$LOCAL_ACCOUNT_CERT_DIR"
exec node scripts/dev-local-account-service.mjs "${args[@]}" "$@"
