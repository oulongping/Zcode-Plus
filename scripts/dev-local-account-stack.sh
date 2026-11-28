#!/usr/bin/env bash
# 一键启动本地账号服务 + 客户端（desktop/web）。
# 顺序：db:init -> 本地账号服务 -> 健康检查 -> 客户端；Ctrl+C 会同时停止。
# 用法: ./scripts/dev-local-account-stack.sh [desktop|web]
set -euo pipefail

if ! command -v node >/dev/null 2>&1; then
  echo "找不到 node。请先安装并切换到 Node >=24（仓库 mise.toml 为 24.14.0）。" >&2
  echo "本机已有对应版本时，可在当前终端执行：" >&2
  echo "  export PATH=\"\$HOME/.node/24.14.0/bin:\$PATH\"" >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [[ "${NODE_MAJOR:-0}" -lt 24 ]]; then
  echo "当前 Node $(node -v)，仓库要求 >=24。请先切换 Node 版本。" >&2
  echo "本机已有对应版本时，可在当前终端执行：" >&2
  echo "  export PATH=\"\$HOME/.node/24.14.0/bin:\$PATH\"" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

TARGET="${1:-desktop}"
case "$TARGET" in
  desktop|web) ;;
  *)
    echo "用法: $0 [desktop|web]" >&2
    exit 1
    ;;
esac

if [[ -z "${LOCAL_ACCOUNT_DATABASE_URL:-}" ]] && ! grep -q '^LOCAL_ACCOUNT_DATABASE_URL=' .env.development.local 2>/dev/null; then
  echo "缺少 LOCAL_ACCOUNT_DATABASE_URL：请写入 .env.development.local 或导出环境变量。" >&2
  exit 1
fi

health_check() {
  node -e "fetch('http://127.0.0.1:4780/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1
}

echo "[1/3] 初始化数据库 schema..."
pnpm dev:local-account:db:init

echo "[2/3] 启动本地账号服务（API 4780 / Authorize 4743 / Admin 4782）..."
node scripts/dev-local-account-service.mjs &
ACCOUNT_PID=$!

cleanup() {
  if kill -0 "$ACCOUNT_PID" 2>/dev/null; then
    kill "$ACCOUNT_PID" 2>/dev/null || true
    wait "$ACCOUNT_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM

for _ in $(seq 1 60); do
  if health_check; then
    break
  fi
  if ! kill -0 "$ACCOUNT_PID" 2>/dev/null; then
    echo "本地账号服务启动失败，请检查上方日志。" >&2
    exit 1
  fi
  sleep 0.5
done
if ! health_check; then
  echo "等待本地账号服务健康检查超时。" >&2
  exit 1
fi

echo "  Admin:   https://127.0.0.1:4782/admin"
echo "  Gateway: http://127.0.0.1:4780/gateway/v1"
echo "[3/3] 启动客户端：$TARGET（Ctrl+C 同时停止）..."

if [[ "$TARGET" == "desktop" ]]; then
  pnpm dev:desktop:test:local-account
else
  pnpm dev:web:local-account
fi
