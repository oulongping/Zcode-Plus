#!/usr/bin/env bash
# 构建私有化 macOS 桌面安装包（默认 arm64）。
#
# 环境变量：
#   ZCODE_BASE_URL                     自建控制面公开 origin（必填，或写入 config/private/build-defaults.json）
#   ZCODE_ALLOW_INSECURE_AUTHORIZE=1   允许 HTTP 授权页（可选）
#   ZCODE_AUTO_UPDATE=1                启用自建 feed 自动更新（需同时开启 macOS 签名）
#   ZCODE_ENABLE_MAC_SIGN=1            启用 Developer ID 签名（自动更新必需）
#   APPLE_SIGNING_IDENTITY / CSC_NAME  签名身份
#   ZCODE_ENV                          默认 production
#   ZCODE_DEPLOYMENT_MODE              默认 private
#
# 构建后：在管理端 /admin/client-packages 上传安装包并配置更新（见 README 6.1）。
#
# 用法：./scripts/deploy/build-desktop-mac.sh [--arch arm64|x64] [其他 bundle:desktop 参数]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/_common.sh"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<'EOF'
用法: ./scripts/deploy/build-desktop-mac.sh [--arch arm64|x64] [其他 bundle:desktop 参数]

环境变量:
  ZCODE_BASE_URL                    自建控制面公开 origin（必填，或写入 config/private/build-defaults.json）
  ZCODE_ALLOW_INSECURE_AUTHORIZE=1  允许 HTTP 授权页（可选）
  ZCODE_AUTO_UPDATE=1               启用自建 feed 自动更新（需 ZCODE_ENABLE_MAC_SIGN=1 与签名身份）
  ZCODE_ENABLE_MAC_SIGN=1           启用 Developer ID 签名
  APPLE_SIGNING_IDENTITY / CSC_NAME 签名身份
  ZCODE_ENV                         默认 production
  ZCODE_DEPLOYMENT_MODE             默认 private

构建后发布:
  管理端 /admin/client-packages 上传安装包，配置更新来源；
  手动更新见 scripts/deploy/README.md 6.1，自动更新见 docs/desktop/private-auto-update.md。

默认架构: arm64
EOF
  exit 0
fi

deploy_preflight

if [[ $# -eq 0 ]]; then
  set -- --arch arm64
fi

echo "[deploy] building macOS desktop installer..."
pnpm bundle:desktop -- --os mac "$@"
print_client_update_hint_after_build "$@"
