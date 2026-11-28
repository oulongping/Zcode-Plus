#!/usr/bin/env bash
# 生产环境前台运行本地账号服务：Client API（4780）+ Authorize（4743）+ Admin（4782）。
# 供 systemd / pm2 等进程管理器托管；不要用 nohup 手工长期运行。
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
#
# 额外参数会透传给 scripts/dev-local-account-service.mjs，例如 --admin-port 4783。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/_common.sh"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<'EOF'
用法: ./scripts/deploy/run-local-account-service.sh [额外参数]

前台运行本地账号服务（API 4780 / Authorize 4743 / Admin 4782），用于 systemd/pm2。

必需环境变量:
  LOCAL_ACCOUNT_DATABASE_URL   PostgreSQL 连接串
  LOCAL_ACCOUNT_WEB_ORIGIN     Web 登录回调 origin

可选环境变量:
  LOCAL_ACCOUNT_HOST                   监听地址，默认 127.0.0.1
  LOCAL_ACCOUNT_CERT_DIR               证书与密钥目录，默认 <repo>/.local-account
  LOCAL_ACCOUNT_ADMIN_SECRET_KEY       管理端加密密钥
  LOCAL_ACCOUNT_ALLOW_REGISTRATION=1   允许网页注册（默认关闭）

管理端: https://<LOCAL_ACCOUNT_HOST>:4782/admin
EOF
  exit 0
fi

require_node

if [[ -z "${LOCAL_ACCOUNT_DATABASE_URL:-}" ]]; then
  echo "缺少 LOCAL_ACCOUNT_DATABASE_URL：请通过环境变量或 systemd EnvironmentFile 提供。" >&2
  exit 1
fi
if [[ -z "${LOCAL_ACCOUNT_WEB_ORIGIN:-}" ]]; then
  echo "缺少 LOCAL_ACCOUNT_WEB_ORIGIN：Web 登录完成后需要跳回该 origin。" >&2
  exit 1
fi

LOCAL_ACCOUNT_HOST="${LOCAL_ACCOUNT_HOST:-127.0.0.1}"
LOCAL_ACCOUNT_CERT_DIR="${LOCAL_ACCOUNT_CERT_DIR:-$ROOT_DIR/.local-account}"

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
