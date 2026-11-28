#!/usr/bin/env bash
# 私有化构建脚本公共逻辑：定位仓库根目录、校验 Node/pnpm、准备部署环境变量。
# 由 scripts/deploy/build-*.sh source，不单独执行。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

DEPLOY_DEFAULTS_FILE="$ROOT_DIR/config/private/build-defaults.json"

require_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "找不到 node。请先安装并切换到 Node >=24（仓库 mise.toml 为 24.14.0）。" >&2
    exit 1
  fi
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [[ "${major:-0}" -lt 24 ]]; then
    echo "当前 Node $(node -v)，仓库要求 >=24。请先切换 Node 版本。" >&2
    exit 1
  fi
}

require_pnpm() {
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "找不到 pnpm。请先启用 corepack 或安装 pnpm@10。" >&2
    exit 1
  fi
}

# 所有部署构建共用：默认 production + private，允许调用方显式覆盖。
deploy_preflight() {
  require_node
  require_pnpm

  : "${ZCODE_ENV:=production}"
  : "${ZCODE_DEPLOYMENT_MODE:=private}"
  export ZCODE_ENV ZCODE_DEPLOYMENT_MODE

  if [[ "$ZCODE_DEPLOYMENT_MODE" == "private" ]]; then
    if [[ -z "${ZCODE_BASE_URL:-}" ]] && [[ ! -f "$DEPLOY_DEFAULTS_FILE" ]]; then
      echo "缺少 ZCODE_BASE_URL：私有化构建必须指定自建控制面公开地址。" >&2
      echo "示例：ZCODE_BASE_URL=http://zcode.intranet:8080 $0" >&2
      echo "也可以写入 config/private/build-defaults.json（仅内部仓库）。" >&2
      exit 1
    fi
    echo "[deploy] mode=private env=$ZCODE_ENV base=${ZCODE_BASE_URL:-<config/private/build-defaults.json>} insecure_authorize=${ZCODE_ALLOW_INSECURE_AUTHORIZE:-0}"
  else
    echo "[deploy] mode=$ZCODE_DEPLOYMENT_MODE env=$ZCODE_ENV"
  fi
}
