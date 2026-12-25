#!/usr/bin/env bash
#
# 局域网快传：桌面启动器使用的后台启动脚本。
# 双击桌面图标 -> 若服务未运行则后台启动，然后打开浏览器。

set -u

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR" || exit 1

PORT="${PORT:-8787}"
# 快传数据默认保存在当前用户的数据目录；可用 DATA_DIR 环境变量覆盖。
DATA_DIR="${DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/lan-drop}"
LOG_FILE="$DATA_DIR/server.log"
PID_FILE="$DATA_DIR/server.pid"
LOCK_FILE="$DATA_DIR/launcher.lock"
URL="http://127.0.0.1:${PORT}/"

show_message() {
  local kind="$1"
  local title="$2"
  local message="$3"

  if [ -n "${DISPLAY:-}" ] && command -v zenity >/dev/null 2>&1; then
    zenity "--${kind}" --title="$title" --width=460 --text="$message" 9>&- 2>/dev/null
  elif [ -n "${DISPLAY:-}" ] && command -v xmessage >/dev/null 2>&1; then
    xmessage -center "$message" 9>&- >/dev/null 2>&1
  else
    printf '%s: %s\n' "$title" "$message" >&2
  fi
}

show_error() {
  show_message "error" "局域网快传" "$1"
}

open_browser() {
  if [ "${LAN_DROP_NO_BROWSER:-0}" = "1" ]; then
    return 0
  fi
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" 9>&- >/dev/null 2>&1 &
  elif [ -n "${BROWSER:-}" ]; then
    "$BROWSER" "$URL" 9>&- >/dev/null 2>&1 &
  fi
}

server_is_up() {
  command -v curl >/dev/null 2>&1 &&
    curl -fsS --max-time 1 "${URL}api/info" >/dev/null 2>&1
}

port_has_other_service() {
  command -v curl >/dev/null 2>&1 &&
    curl -sS --max-time 1 -o /dev/null "$URL" 2>/dev/null
}

is_our_server() {
  local pid="$1"
  local cwd
  local -a args=()
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null || true)"
  [ "$cwd" = "$APP_DIR" ] || return 1
  mapfile -d '' -t args <"/proc/$pid/cmdline" 2>/dev/null || return 1
  (( ${#args[@]} >= 2 )) || return 1
  [[ "${args[0]##*/}" == "node" ]] || return 1
  [[ "${args[1]##*/}" == "server.js" ]]
}

stop_pid() {
  local pid="$1"
  kill "$pid" 2>/dev/null || return 0
  for _ in {1..30}; do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -9 "$pid" 2>/dev/null || true
}

stop_server() {
  local pid=""
  local stopped=0
  local candidate

  if [ -f "$PID_FILE" ]; then
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  fi

  if is_our_server "$pid"; then
    stop_pid "$pid"
    stopped=1
  fi

  # PID 文件丢失（例如手动启动）时，按工作目录和命令行兜底查找。
  if [ "$stopped" = "0" ]; then
    for candidate in /proc/[0-9]*; do
      candidate="${candidate##*/}"
      if is_our_server "$candidate"; then
        stop_pid "$candidate"
        stopped=1
      fi
    done
  fi

  rm -f "$PID_FILE"
  if [ "$stopped" = "1" ]; then
    show_message "info" "局域网快传" "服务已停止。"
  else
    show_message "info" "局域网快传" "服务当前没有在运行。"
  fi
}

if [ "${1:-}" = "--stop" ]; then
  stop_server
  exit 0
fi

mkdir -p "$DATA_DIR" || {
  show_error "无法创建数据目录：${DATA_DIR}"
  exit 1
}

if ! command -v node >/dev/null 2>&1; then
  show_error "未找到 Node.js。请先安装 Node.js 18 或更高版本。"
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  show_error "未找到 curl，无法检查服务状态。请安装 curl 后重试。"
  exit 1
fi

# 已经运行：直接打开页面，不重复启动。
if server_is_up; then
  open_browser
  exit 0
fi

# 防止快速双击产生两个启动进程。
exec 9>"$LOCK_FILE"
if command -v flock >/dev/null 2>&1 && ! flock -n 9; then
  for _ in {1..50}; do
    if server_is_up; then
      open_browser
      exit 0
    fi
    sleep 0.2
  done
  show_error "另一个启动过程正在进行，请稍后再试。"
  exit 1
fi

# 获取锁后再次检查，避免两个进程同时通过检查。
if server_is_up; then
  open_browser
  exit 0
fi

if port_has_other_service; then
  show_error "端口 ${PORT} 已被其他程序占用。请关闭占用程序，或通过 PORT 环境变量修改端口。"
  exit 1
fi

# 日志过大时保留一份旧日志。
if [ -f "$LOG_FILE" ] && [ "$(stat -c%s "$LOG_FILE" 2>/dev/null || echo 0)" -gt 5242880 ]; then
  mv -f "$LOG_FILE" "${LOG_FILE}.1"
fi

{
  echo ""
  echo "===== $(date '+%Y-%m-%d %H:%M:%S') 启动 ====="
} >>"$LOG_FILE"

nohup node server.js >>"$LOG_FILE" 2>&1 </dev/null 9>&- &
SERVER_PID=$!
echo "$SERVER_PID" >"$PID_FILE"

for _ in {1..60}; do
  if server_is_up; then
    open_browser
    exit 0
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    break
  fi
  sleep 0.2
done

ERROR_LOG="$(tail -n 10 "$LOG_FILE" 2>/dev/null || true)"
rm -f "$PID_FILE"
show_error "启动失败。请查看日志：

${LOG_FILE}

${ERROR_LOG}"
exit 1
