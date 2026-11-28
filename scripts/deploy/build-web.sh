#!/usr/bin/env bash
# 构建私有化 Web 产物（普通 Web UI、/remote/v4 与分享落地页）。
#
# 环境变量：
#   ZCODE_BASE_URL                     自建控制面公开 origin（必填，或写入 config/private/build-defaults.json）
#   ZCODE_ALLOW_INSECURE_AUTHORIZE=1   允许 HTTP 授权页（可选）
#   ZCODE_ENV                          默认 production
#   ZCODE_DEPLOYMENT_MODE              默认 private
#
# 用法：./scripts/deploy/build-web.sh
# 产物：packages/web/dist
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/_common.sh"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<'EOF'
用法: ./scripts/deploy/build-web.sh

环境变量:
  ZCODE_BASE_URL                    自建控制面公开 origin（必填，或写入 config/private/build-defaults.json）
  ZCODE_ALLOW_INSECURE_AUTHORIZE=1  允许 HTTP 授权页（可选）
  ZCODE_ENV                         默认 production
  ZCODE_DEPLOYMENT_MODE             默认 private

产物: packages/web/dist
EOF
  exit 0
fi

deploy_preflight

echo "[deploy] building web assets..."
pnpm --filter @zcode/web build
echo "[deploy] web output: packages/web/dist"
