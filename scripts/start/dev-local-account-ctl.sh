#!/usr/bin/env bash
# 本地账号开发栈管理：启动 / 停止 / 重启 / 状态。
#
# 用法:
#   ./scripts/start/dev-local-account-ctl.sh start [desktop|web|service]
#   ./scripts/start/dev-local-account-ctl.sh stop
#   ./scripts/start/dev-local-account-ctl.sh restart [desktop|web|service]
#   ./scripts/start/dev-local-account-ctl.sh status
#
# start 会先停止由本脚本启动的实例以及占用固定端口的残留进程，再后台启动：
#   本地账号服务（4743/4780/4782）+ 客户端（desktop / web），或只启动本地账号服务（service）。
# 日志与 PID 位于 .local-account/。
# 启动前读取仓库根 .env → .env.local → .env.development.local（后者覆盖前者，显式环境变量优先）。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

RUN_DIR="$ROOT_DIR/.local-account"
PID_FILE="$RUN_DIR/dev-stack.pid"
TARGET_FILE="$RUN_DIR/dev-stack.target"
LOG_DIR="$RUN_DIR/logs"
ACCOUNT_PORTS=(4743 4780 4782)
CLIENT_PORTS=(5173 5174)

ACTION="${1:-}"
TARGET="${2:-desktop}"

usage() {
  cat <<'EOF'
用法: ./scripts/start/dev-local-account-ctl.sh <start|stop|restart|status> [desktop|web|service]

  start [desktop|web|service]
                         先停止运行中的实例，再后台启动本地账号服务 +
                         客户端（desktop / web，默认 desktop），或只启动账号服务（service）
  stop                   停止本地账号服务、客户端及占用固定端口的残留进程
  restart [desktop|web|service]  停止后重新启动
  status                 查看运行状态、端口与日志路径

配置文件（start/restart 时加载）:
  仓库根 .env → .env.local → .env.development.local（后者覆盖前者，显式环境变量优先）
EOF
}

require_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "找不到 node。请先安装并切换到 Node >=24（仓库 mise.toml 为 24.14.0）。" >&2
    echo "本机已有对应版本时，可在当前终端执行：" >&2
    echo "  export PATH=\"\$HOME/.node/24.14.0/bin:\$PATH\"" >&2
    exit 1
  fi
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [[ "${major:-0}" -lt 24 ]]; then
    echo "当前 Node $(node -v)，仓库要求 >=24。请先切换 Node 版本。" >&2
    exit 1
  fi
}

validate_target() {
  case "$TARGET" in
    desktop|web|service) ;;
    *)
      echo "未知客户端类型：$TARGET" >&2
      usage
      exit 1
      ;;
  esac
}

require_database_url() {
  if [[ -z "${LOCAL_ACCOUNT_DATABASE_URL:-}" ]]; then
    echo "缺少 LOCAL_ACCOUNT_DATABASE_URL：请写入 .env / .env.local / .env.development.local 或导出环境变量。" >&2
    exit 1
  fi
}

# 与账号服务内部一致地加载仓库根 dotenv；显式环境变量优先，启动的客户端与服务都会继承。
load_env_files() {
  local exports
  exports="$(node "$ROOT_DIR/scripts/local-account-service/env-file-exports.mjs" \
    "$ROOT_DIR/.env" "$ROOT_DIR/.env.local" "$ROOT_DIR/.env.development.local")"
  if [[ -n "$exports" ]]; then
    eval "$exports"
  fi
}

health_check() {
  node -e "fetch('http://127.0.0.1:4780/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1
}

port_owner_pids() {
  local port="$1"
  lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true
}

port_in_use() {
  [[ -n "$(port_owner_pids "$1")" ]]
}

stack_pid() {
  [[ -f "$PID_FILE" ]] && cat "$PID_FILE" 2>/dev/null || true
}

is_stack_running() {
  local pid
  pid="$(stack_pid)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

logs_path() {
  local target="${TARGET:-desktop}"
  echo "$LOG_DIR/dev-stack-${target}.log"
}

stop_pid_group() {
  local pid="$1"
  if ! kill -0 "$pid" 2>/dev/null; then
    return
  fi
  echo "  停止进程组 ${pid}..."
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 25); do
    if ! kill -0 "$pid" 2>/dev/null; then
      return
    fi
    sleep 0.2
  done
  kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
}

kill_port_owners() {
  local port pid command pids
  for port in "$@"; do
    pids="$(port_owner_pids "$port")"
    [[ -z "$pids" ]] && continue
    while IFS= read -r pid; do
      [[ -z "$pid" ]] && continue
      command="$(ps -o command= -p "$pid" 2>/dev/null || true)"
      echo "  停止占用端口 ${port} 的进程 ${pid}: ${command}"
      kill -TERM "$pid" 2>/dev/null || true
    done <<< "$pids"
  done
  sleep 1
  for port in "$@"; do
    pids="$(port_owner_pids "$port")"
    [[ -z "$pids" ]] && continue
    while IFS= read -r pid; do
      [[ -z "$pid" ]] && continue
      kill -KILL "$pid" 2>/dev/null || true
    done <<< "$pids"
  done
}

stop_stack() {
  local pid
  pid="$(stack_pid)"
  if [[ -n "$pid" ]]; then
    stop_pid_group "$pid"
    rm -f "$PID_FILE" "$TARGET_FILE"
  elif port_in_use 4780 || port_in_use 5174 || port_in_use 5173; then
    echo "未找到 PID 文件，按端口清理残留开发进程..."
  fi
  kill_port_owners "${ACCOUNT_PORTS[@]}" "${CLIENT_PORTS[@]}"
  echo "已停止。"
}

write_launcher() {
  local launcher="$RUN_DIR/launch-${TARGET}.sh"
  local client_command
  if [[ "$TARGET" == "service" ]]; then
    # 只启动账号服务：保持 launcher 存活并等待账号服务退出，stop 时按进程组结束。
    client_command='wait "$account_pid"'
  elif [[ "$TARGET" == "desktop" ]]; then
    client_command="pnpm dev:desktop:test:local-account"
  else
    client_command="pnpm dev:web:local-account"
  fi
  cat > "$launcher" <<EOF
#!/usr/bin/env bash
set -euo pipefail
cd "$ROOT_DIR"
node scripts/dev-local-account-service.mjs &
account_pid=\$!
cleanup() {
  kill "\$account_pid" 2>/dev/null || true
  wait "\$account_pid" 2>/dev/null || true
}
trap cleanup EXIT INT TERM
for _ in \$(seq 1 120); do
  if node -e "fetch('http://127.0.0.1:4780/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "\$account_pid" 2>/dev/null; then
    echo "本地账号服务启动失败，请检查上方日志。" >&2
    exit 1
  fi
  sleep 0.5
done
$client_command
EOF
  chmod +x "$launcher"
  echo "$launcher"
}

start_stack() {
  validate_target
  require_node
  load_env_files

  if is_stack_running || port_in_use 4780 || port_in_use 4743 || port_in_use 4782; then
    echo "检测到运行中的开发栈，先停止..."
    stop_stack
  fi

  require_database_url
  mkdir -p "$LOG_DIR" "$RUN_DIR"
  LOG_FILE="$(logs_path)"

  echo "初始化数据库 schema..."
  pnpm dev:local-account:db:init

  if [[ "$TARGET" == "service" ]]; then
    echo "后台启动：本地账号服务（不启动客户端）..."
  else
    echo "后台启动：本地账号服务 + $TARGET ..."
  fi
  echo "===== $(date '+%Y-%m-%d %H:%M:%S') start $TARGET =====" >> "$LOG_FILE"
  local launcher
  launcher="$(write_launcher)"

  # set -m 让后台任务成为独立进程组，stop 时可按组终止 pnpm/concurrently/node。
  set -m
  nohup "$launcher" >> "$LOG_FILE" 2>&1 &
  local pid=$!
  set +m
  echo "$pid" > "$PID_FILE"
  echo "$TARGET" > "$TARGET_FILE"

  local ready=0
  for _ in $(seq 1 120); do
    if health_check; then
      ready=1
      break
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      break
    fi
    sleep 0.5
  done

  if [[ "$ready" -ne 1 ]]; then
    echo "启动失败，最近日志：" >&2
    tail -40 "$LOG_FILE" >&2 || true
    stop_stack >/dev/null 2>&1 || true
    exit 1
  fi

  if [[ "$TARGET" == "service" ]]; then
    echo "已启动：本地账号服务（后台，未启动客户端）"
  else
    echo "已启动：${TARGET}（后台）"
  fi
  echo "  API:       http://127.0.0.1:4780"
  echo "  Authorize: https://127.0.0.1:4743"
  echo "  Admin:     https://127.0.0.1:4782/admin"
  echo "  Gateway:   http://127.0.0.1:4780/gateway/v1"
  echo "  日志:      ${LOG_FILE#"$ROOT_DIR"/}"
  echo "  停止:      pnpm dev:stack:stop"
}

show_status() {
  local pid target
  pid="$(stack_pid)"
  target="$(cat "$TARGET_FILE" 2>/dev/null || echo "未知")"
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    echo "状态: 运行中 (pid=$pid, target=$target)"
  else
    echo "状态: 未运行"
  fi
  for port in "${ACCOUNT_PORTS[@]}" "${CLIENT_PORTS[@]}"; do
    local owners
    owners="$(port_owner_pids "$port" | tr '\n' ' ' | sed 's/ $//')"
    if [[ -n "$owners" ]]; then
      echo "  端口 $port: 占用 (pid: $owners)"
    else
      echo "  端口 $port: 空闲"
    fi
  done
  if health_check; then
    echo "  健康检查: ok"
  else
    echo "  健康检查: 未就绪"
  fi
  echo "  日志目录: .local-account/logs/"
}

case "$ACTION" in
  start)
    start_stack
    ;;
  stop)
    require_node
    stop_stack
    ;;
  restart)
    validate_target
    require_node
    stop_stack
    start_stack
    ;;
  status)
    require_node
    show_status
    ;;
  ""|-h|--help|help)
    usage
    ;;
  *)
    echo "未知命令：$ACTION" >&2
    usage
    exit 1
    ;;
esac
