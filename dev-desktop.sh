#!/usr/bin/env bash
# 用法：在仓库根目录执行 ./dev-desktop.sh [--clear-data]（前台运行，Ctrl+C 退出）。
#
# 参数：
#   --clear-data  启动前清空开发版本地 daemon 数据（$AGENTGO_DEV_HOME/daemon/state.db 及 WAL/SHM，
#                 含本地会话、项目等记录），随后由 daemon 重建空库；登录凭据与桌面设置保留。
#                 默认不清除。
#
# 脚本会依次：
#   1. 生成 protobuf 代码，构建 daemon seed 与 CLI
#   2. 停止已有桌面开发进程与 daemon，校验本地 SQLite schema（不匹配时先备份原库为
#      $AGENTGO_DEV_HOME/daemon/state.db.bak-<YYYYMMDD-HHMMSS>，再重置本地库）
#   3. 重新安装当前版本 daemon seed 并启动 daemon
#   4. 探测局域网地址设置 VITE_AGENTGO_SERVER_URL，启动桌面端开发模式
#
# 可选环境变量：
#   AGENTGO_DEV_HOME            开发版本地数据目录，默认 ~/.agentgo-dev（与正式包的 ~/.agentgo 隔离）
#   AGENTGO_LAN_IP              手动指定局域网地址（未设置时自动探测）
#   VITE_AGENTGO_SERVER_URL     手动指定桌面端服务端地址，跳过局域网探测
#   AGENTGO_SERVER_URL          服务端地址，用于推导端口（配合 AGENTGO_SERVER_HTTP_PORT）
#   AGENTGO_SERVER_HTTP_PORT    服务端端口，默认 10000
#
# 服务端需先通过 ./deploy-server.sh 启动；不可达时脚本只提示警告，不阻止启动。
set -euo pipefail

clear_data=0
while [ $# -gt 0 ]; do
  case "$1" in
    --clear-data) clear_data=1 ;;
    *)
      echo "未知参数：$1（用法见脚本顶部注释）" >&2
      exit 2
      ;;
  esac
  shift
done

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$root"

# 固定使用独立 dev home，不继承 shell 里的 AGENTGO_HOME，避免指回正式包的 ~/.agentgo。
export AGENTGO_HOME="${AGENTGO_DEV_HOME:-$HOME/.agentgo-dev}"
export AGENTGO_CLI_PATH="$root/apps/cli/dist/cli.js"
# 强制使用 CLI 内嵌的新 seed，避免外部 seed 路径干扰。
unset AGENTGO_DAEMON_SEED

source "$root/scripts/lib/shell-common.sh"

log "dev home: $AGENTGO_HOME"

desktop_dev_pids() {
  pgrep -f 'electron-vite/bin/electron-vite.js dev' 2>/dev/null | while read -r pid; do
    if ps -ww -p "$pid" -o command= 2>/dev/null | grep -Fq -- "$root"; then
      printf '%s\n' "$pid"
    fi
  done
}

stop_desktop_dev() {
  local pids pid child electron_pids="" remaining waited
  pids="$(desktop_dev_pids || true)"
  if [ -z "$pids" ]; then
    log 'no running desktop dev process'
    return 0
  fi
  log "stopping desktop dev process(es): $(printf '%s ' $pids)"
  for pid in $pids; do
    for child in $(pgrep -P "$pid" 2>/dev/null || true); do
      if ps -ww -p "$child" -o command= 2>/dev/null | grep -Fq 'Electron.app/Contents/MacOS/Electron'; then
        electron_pids="$electron_pids $child"
        kill -TERM "$child" 2>/dev/null || true
      fi
    done
  done
  # Electron 退出后 electron-vite 会 process.exit，进而让上层 pnpm/sh 退出。
  waited=0
  while :; do
    remaining=""
    for pid in $pids; do
      if kill -0 "$pid" 2>/dev/null; then
        remaining="$remaining $pid"
      fi
    done
    [ -z "$remaining" ] && break
    [ "$waited" -ge 50 ] && break
    sleep 0.1
    waited=$((waited + 1))
  done
  # 兜底：强制结束残留进程。
  for child in $electron_pids; do
    kill -KILL "$child" 2>/dev/null || true
  done
  for pid in $pids; do
    kill -KILL "$pid" 2>/dev/null || true
  done
  log 'desktop dev stopped'
}

# Daemon 先移除 endpoint.json，再关闭 DB 并删除 daemon.lock；等锁释放后再检查数据库。
wait_for_daemon_lock_release() {
  local lock="$AGENTGO_HOME/daemon.lock" pid waited=0
  while [ -e "$lock" ]; do
    pid=""
    IFS= read -r pid <"$lock" 2>/dev/null || true
    case "$pid" in
      '' | *[!0-9]*)
        log 'daemon lock has no valid pid; assuming stale'
        return 0
        ;;
    esac
    if ! kill -0 "$pid" 2>/dev/null; then
      log 'daemon lock is stale; continuing'
      return 0
    fi
    if [ "$waited" -ge 50 ]; then
      echo "daemon pid $pid still holds $lock after 5s; refusing to touch the database" >&2
      return 1
    fi
    sleep 0.1
    waited=$((waited + 1))
  done
}

# schema 不一致重置前备份现有数据库：优先生成自洽的单文件快照，
# 损坏库回退为原样拷贝（含 -wal/-shm 旁路文件）。备份失败时不删除原库。
backup_daemon_database() {
  local db_path="$AGENTGO_HOME/daemon/state.db"
  local backup_path="$db_path.bak-$(date +%Y%m%d-%H%M%S)"
  if ! node "$root/scripts/backup-daemon-db.mjs" --db "$db_path" --out "$backup_path"; then
    echo "failed to back up local daemon database $db_path; database left untouched" >&2
    return 1
  fi
  log "backed up local daemon database to $backup_path"
}

# 按 AGENTS.md 的本地重置流程核对 SQLite schema；不一致时先备份再删除 state.db 及 WAL 旁路文件。
check_daemon_schema() {
  local db_path="$AGENTGO_HOME/daemon/state.db"
  local schema_dir migration_file check_status
  if [ ! -f "$db_path" ]; then
    # 主库已不存在时，残留的 WAL/SHM 无意义，清掉避免 Daemon 新建库时误恢复旧 WAL。
    rm -f -- "${AGENTGO_HOME:?}/daemon/state.db-wal" \
      "${AGENTGO_HOME:?}/daemon/state.db-shm"
    log 'daemon database not found; skipping schema check'
    return 0
  fi
  schema_dir="$root/apps/daemon/dist/seed/schema"
  migration_file="$schema_dir/0001_init.sql"
  log "checking daemon database schema: $db_path"
  if node "$root/scripts/check-daemon-schema.mjs" \
    --db "$db_path" --migration "$migration_file"; then
    log 'daemon database schema matches'
    return 0
  else
    check_status=$?
  fi
  case "$check_status" in
    2)
      log 'daemon database schema mismatch; resetting local database'
      backup_daemon_database || return 1
      rm -f -- "${AGENTGO_HOME:?}/daemon/state.db" \
        "${AGENTGO_HOME:?}/daemon/state.db-wal" \
        "${AGENTGO_HOME:?}/daemon/state.db-shm"
      log 'local daemon database reset'
      ;;
    *)
      echo "daemon database schema check failed (exit $check_status); database left untouched" >&2
      return "$check_status"
      ;;
  esac
}

log '生成 protobuf 代码'
"$root/scripts/generate-proto.sh"

log 'building daemon seed'
pnpm --filter @agentgo/daemon build

log 'building fat CLI'
pnpm --filter @agentgo/cli build

stop_desktop_dev

log 'stopping daemon'
node "$AGENTGO_CLI_PATH" daemon stop

seed_version="$(
  SEED_PKG="$root/apps/daemon/dist/seed/package.json" node -e '
    const fs = require("node:fs");
    process.stdout.write(JSON.parse(fs.readFileSync(process.env.SEED_PKG, "utf8")).version);
  '
)"
case "$seed_version" in
  '' | */*)
    echo "invalid daemon seed version: '$seed_version'" >&2
    exit 1
    ;;
esac
current_version="$(cat "$AGENTGO_HOME/daemon/current" 2>/dev/null || true)"

wait_for_daemon_lock_release
if [ "$clear_data" -eq 1 ]; then
  log 'clearing local daemon data'
  rm -f -- "${AGENTGO_HOME:?}/daemon/state.db" \
    "${AGENTGO_HOME:?}/daemon/state.db-wal" \
    "${AGENTGO_HOME:?}/daemon/state.db-shm"
fi
check_daemon_schema

# 同版本 seed 会按 buildId 自动刷新；current 指向其他版本时移除已安装目录，
# 避免安装器的“永不降级”检查继续复用旧版本。
log "refreshing installed daemon seed $seed_version"
rm -rf "${AGENTGO_HOME:?}/daemon/versions/$seed_version"
if [ -n "$current_version" ] && [ "$current_version" != "$seed_version" ]; then
  case "$current_version" in
    */*) ;;
    *) rm -rf "${AGENTGO_HOME:?}/daemon/versions/$current_version" ;;
  esac
fi

log 'installing and starting daemon'
node "$AGENTGO_CLI_PATH" daemon ensure
node "$AGENTGO_CLI_PATH" daemon status

log 'starting desktop dev'

# Dev-only: point the renderer at the host LAN address so the phone QR/login
# credential carries a reachable URL. Packaged builds never set this.
if [ -z "${VITE_AGENTGO_SERVER_URL:-}" ]; then
  lan_ip=""
  if command -v node >/dev/null 2>&1; then
    lan_ip="$(node "$root/scripts/lan-ip.mjs" 2>/dev/null || true)"
  fi
  if [ -z "$lan_ip" ] && [ -n "${AGENTGO_LAN_IP:-}" ]; then
    lan_ip="$AGENTGO_LAN_IP"
  fi
  server_port="${AGENTGO_SERVER_HTTP_PORT:-10000}"
  if [ -n "${AGENTGO_SERVER_URL:-}" ]; then
    parsed_port="$(
      node -e 'try { const u = new URL(process.argv[1]); if (u.port) process.stdout.write(u.port); } catch {}' \
        "$AGENTGO_SERVER_URL" 2>/dev/null || true
    )"
    [ -n "$parsed_port" ] && server_port="$parsed_port"
  fi
  if [ -n "$lan_ip" ] && [ "$lan_ip" != "127.0.0.1" ]; then
    export VITE_AGENTGO_SERVER_URL="http://${lan_ip}:${server_port}"
  else
    warn "未检测到局域网地址，桌面端保持默认 http://127.0.0.1:${server_port}；可设置 AGENTGO_LAN_IP 或 VITE_AGENTGO_SERVER_URL"
  fi
fi
if [ -n "${VITE_AGENTGO_SERVER_URL:-}" ]; then
  log "desktop server URL: ${VITE_AGENTGO_SERVER_URL}"
  if command -v curl >/dev/null 2>&1 &&
    ! curl -fsS --max-time 2 "${VITE_AGENTGO_SERVER_URL}/healthz" >/dev/null 2>&1; then
    warn "服务端在 ${VITE_AGENTGO_SERVER_URL} 不可达；先运行 ./deploy-server.sh，或检查 AGENTGO_SERVER_BIND_IP"
  fi
fi

exec pnpm dev:desktop
