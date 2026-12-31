#!/usr/bin/env bash
# Shared Metro ownership/startup helpers for dev-ios.sh and dev-android.sh.
# Callers define metro_port, module_dir, log_dir, metro_log, metro_pid,
# metro_ready and metro_owned before calling these functions.

metro_listener_pid() {
  lsof -nP -iTCP:"$metro_port" -sTCP:LISTEN -t 2>/dev/null | sed -n '1p' || true
}

process_cwd() {
  [ -n "${1:-}" ] || return 0
  lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' || true
}

same_dir() {
  local left right
  left="$(cd "$1" 2>/dev/null && pwd -P)" || return 1
  right="$(cd "$2" 2>/dev/null && pwd -P)" || return 1
  [ "$left" = "$right" ]
}

# 停止 Metro 监听进程并等待端口释放。
stop_metro_listener() {
  local pid="$1" i
  if ! kill -TERM "$pid" 2>/dev/null; then
    die "无法停止 PID $pid；请手动停止后重试"
  fi
  i=0
  while [ "$i" -lt 100 ]; do
    if [ -z "$(metro_listener_pid)" ]; then
      break
    fi
    sleep 0.1
    i=$((i + 1))
  done
  if [ -n "$(metro_listener_pid)" ]; then
    die "PID $pid 在 10s 内未释放端口 ${metro_port}；请手动停止后重试"
  fi
}

start_metro() {
  local i state owner_pid owner_cwd
  [ -x "$module_dir/node_modules/.bin/expo" ] || die "未找到 expo CLI；先运行 pnpm install"
  metro_log="$log_dir/metro.log"
  : >"$metro_log"
  log "启动 Metro（端口 ${metro_port}）..."
  # 不能设置 CI=1：Expo 在 CI 模式下会关闭文件监听（热更新失效）。
  ( cd "$module_dir" && exec nohup env EXPO_NO_TELEMETRY=1 ./node_modules/.bin/expo start --port "$metro_port" ) </dev/null >"$metro_log" 2>&1 &
  metro_pid=$!
  printf '%s\n' "$metro_pid" >"$log_dir/metro.pid"
  i=0
  while [ "$i" -lt 90 ]; do
    state="$(curl -fsS --max-time 1 "http://127.0.0.1:${metro_port}/status" 2>/dev/null || true)"
    if [ "$state" = "packager-status:running" ]; then
      owner_pid="$(metro_listener_pid)"
      owner_cwd="$(process_cwd "$owner_pid")"
      if [ -n "$owner_pid" ] && same_dir "$owner_cwd" "$module_dir"; then
        log "Metro 已就绪：http://127.0.0.1:${metro_port}（PID ${owner_pid}）"
        if declare -F metro_lock_fingerprint >/dev/null 2>&1; then
          metro_lock_fingerprint >"$log_dir/metro.fingerprint"
        fi
        metro_ready=1
        metro_owned=1
        return 0
      fi
      tail -n 40 "$metro_log" >&2 || true
      die "Metro 已启动但 ${metro_port} 的监听者不是当前项目（PID ${owner_pid:-unknown}，目录 ${owner_cwd:-unknown}）"
    fi
    state="$(ps -p "$metro_pid" -o stat= 2>/dev/null || true)"
    case "$state" in
      '' | Z*)
        tail -n 40 "$metro_log" >&2 || true
        die "Metro 进程已退出；日志：$metro_log"
        ;;
    esac
    sleep 1
    i=$((i + 1))
  done
  tail -n 40 "$metro_log" >&2 || true
  die "Metro 在 90s 内未就绪（端口 ${metro_port} 可能被占用）；日志：$metro_log"
}
