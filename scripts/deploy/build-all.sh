#!/usr/bin/env bash
# 构建私有化 Web 产物 + 当前主机的桌面安装包。
# 跨平台安装包仍需在对应系统分别执行 build-desktop-*.sh。
#
# 用法：./scripts/deploy/build-all.sh [--arch arm64|x64] [其他 bundle:desktop 参数]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<'EOF'
用法: ./scripts/deploy/build-all.sh [--arch arm64|x64] [其他 bundle:desktop 参数]

构建 Web 产物 + 当前主机的桌面安装包；跨平台安装包需在对应系统分别执行
build-desktop-mac.sh / build-desktop-win.sh / build-desktop-linux.sh。
桌面安装包构建完成后会提示管理端上传与 LOCAL_ACCOUNT_CLIENT_* 更新配置。
EOF
  exit 0
fi

"$SCRIPT_DIR/build-web.sh"

case "$(uname -s)" in
  Darwin)
    "$SCRIPT_DIR/build-desktop-mac.sh" "$@"
    ;;
  Linux)
    "$SCRIPT_DIR/build-desktop-linux.sh" "$@"
    ;;
  MINGW* | MSYS* | CYGWIN*)
    "$SCRIPT_DIR/build-desktop-win.sh" "$@"
    ;;
  *)
    echo "当前系统不支持桌面安装包构建：$(uname -s)" >&2
    exit 1
    ;;
esac
