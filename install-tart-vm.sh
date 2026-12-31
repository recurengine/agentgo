#!/usr/bin/env bash
# install-tart-vm.sh — 把 agentgo 桌面端安装到 Tart 管理的 macOS 虚拟机。
#
# 默认流程：构建安装包 -> 克隆/启动专用 VM -> 解压安装 -> 建立反向 SSH 隧道 -> 启动并验证。
# 同一脚本提供 status / stop / delete 动作；详细用法见 --help。
#
# ── 用法 ─────────────────────────────────────────────────────────────
#   ./install-tart-vm.sh                  首次完整安装（构建 + 克隆/启动 VM + 安装 + 隧道 + 验证）
#   ./install-tart-vm.sh --skip-build     复用 release/desktop 现有产物重装
#   ./install-tart-vm.sh status           查看 VM / 应用 / Daemon / 隧道 / 服务端状态
#   ./install-tart-vm.sh stop             退出应用、停 Daemon、停隧道、停 VM
#   ./install-tart-vm.sh delete [--yes]   删除专用 VM（不会删除 tahoe-base）
#
# 常用选项：
#   --vm NAME            专用 VM 名称（默认 agentgo-vm）
#   --source REF         克隆源（默认 ghcr.io/cirruslabs/macos-tahoe-base:latest）
#   --memory MB          VM 内存（默认：tahoe-base 运行中 4096，否则 8192）
#   --cpus N / --display WxH
#   --skip-build         跳过构建，直接用现有产物
#   --allow-dirty        允许用未提交的跟踪改动构建
#   --recreate           安装前删除同名 VM（破坏性，不额外确认）
#   --reset-vm           删除并从 --source 重建 VM（默认需确认，--yes 跳过）
#   --yes                跳过 --reset-vm / delete 的确认
#   --restart-vm         VM 已运行但缺共享目录时重启它
#   --no-tunnel          不建反向隧道（仅本地模式）
#   --ssh-key PATH       隧道专用 SSH 私钥（默认 ~/.ssh/agentgo_tart_ed25519）
#   --start-server       服务端不可达时执行 ./deploy-server.sh
#   --reset-app-data     删除 VM 内 ~/.agentgo 后再安装（破坏性）
#   --dry-run            只打印将执行的命令
#   -h, --help           完整帮助
#
# 典型流程：
#   ./install-tart-vm.sh                    # 首次安装（构建约 2–4 分钟，安装约 1 分钟）
#   ./dev-tart-vm.sh --cli-only             # 日常改 Daemon/CLI 后快速刷新（约 10–30 秒）
#   ./install-tart-vm.sh status             # 确认状态
#
# 说明：
#   - 桌面端 serverUrl 固定为 http://127.0.0.1:10000（UI 只读）；脚本用宿主机发起的
#     反向 SSH 隧道把 VM 的 127.0.0.1:10000 转发到宿主机的同端口。
#   - 安装包先复制成唯一文件名 agentgo-install-<时间戳>.zip 再共享给 VM，避免
#     virtiofs 对同名覆盖文件的缓存问题。
#   - 状态/日志：~/.agentgo-tart/{vm.log,tunnel.log,tunnel.pid,known_hosts,install-zip}
#   - 共享目录：release/desktop 只读挂载为 VM 的 /Volumes/My Shared Files/agentgo-release
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="${AGENTGO_TART_STATE_DIR:-$HOME/.agentgo-tart}"
BASE_VM="tahoe-base"
SHARE_NAME="agentgo-release"
ARTIFACT_DIR="$ROOT/release/desktop"

ACTION="install"
VM="agentgo-vm"
SOURCE="ghcr.io/cirruslabs/macos-tahoe-base:latest"
MEMORY=""
CPUS="4"
DISPLAY="1200x800"
SKIP_BUILD=0
ALLOW_DIRTY=0
RECREATE=0
RESET_VM=0
RESTART_VM=0
NO_TUNNEL=0
SSH_KEY="$HOME/.ssh/agentgo_tart_ed25519"
START_SERVER=0
RESET_APP_DATA=0
DRY_RUN=0
YES=0

VM_IP=""
ZIP_PATH=""
ZIP_NAME=""
VM_ZIP_NAME=""
APP_SRC=""
SSH_OPTS=()

source "$ROOT/scripts/lib/shell-common.sh"

usage() {
  cat <<'EOF'
用法：
  ./install-tart-vm.sh [install] [选项]   构建并把 agentgo 安装到 Tart VM
  ./install-tart-vm.sh status             查看 VM / 应用 / Daemon / 隧道 / 服务端状态
  ./install-tart-vm.sh stop               退出应用、停 Daemon、停隧道、停 VM
  ./install-tart-vm.sh delete [--yes]     删除专用 VM（不会删除 tahoe-base）

选项：
  --vm NAME            专用 VM 名称（默认 agentgo-vm）
  --source REF         克隆源（默认 ghcr.io/cirruslabs/macos-tahoe-base:latest）
  --memory MB          VM 内存（默认：base 运行中 4096，否则 8192）
  --cpus N             VM CPU 数（默认 4）
  --display WxH        显示分辨率（默认 1200x800）
  --skip-build         跳过构建，直接使用 release/desktop 现有产物
  --allow-dirty        允许用未提交的跟踪改动构建（默认拒绝）
  --recreate           安装前删除同名 VM（破坏性，不额外确认）
  --reset-vm           删除并从 --source 重建 VM（默认需确认，--yes 跳过）
  --yes                跳过 --reset-vm / delete 的确认
  --restart-vm         VM 已在运行但缺少共享目录时重启它
  --no-tunnel          不建立反向 SSH 隧道（仅本地模式）
  --ssh-key PATH       隧道专用 SSH 私钥（默认 ~/.ssh/agentgo_tart_ed25519）
  --start-server       宿主机服务端不可达时执行 ./deploy-server.sh
  --reset-app-data     删除 VM 内整个 ~/.agentgo 后再安装（破坏性）
  --dry-run            只打印将执行的命令，不做任何操作
  -h, --help           显示本帮助

说明：
  - VM 内的 agentgo 默认连接 http://127.0.0.1:10000；脚本通过宿主机发起的
    反向 SSH 隧道把它转到宿主机的同端口。
  - 首次完整安装请不带 --skip-build；日常开发迭代请用 ./dev-tart-vm.sh。
EOF
}

while (($#)); do
  case "$1" in
    install|status|stop|delete) ACTION="$1"; shift ;;
    --vm) VM="${2:?--vm 需要参数}"; shift 2 ;;
    --source) SOURCE="${2:?--source 需要参数}"; shift 2 ;;
    --memory) MEMORY="${2:?--memory 需要参数}"; shift 2 ;;
    --cpus) CPUS="${2:?--cpus 需要参数}"; shift 2 ;;
    --display) DISPLAY="${2:?--display 需要参数}"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --allow-dirty) ALLOW_DIRTY=1; shift ;;
    --recreate) RECREATE=1; shift ;;
    --reset-vm) RESET_VM=1; RECREATE=1; shift ;;
    --restart-vm) RESTART_VM=1; shift ;;
    --no-tunnel) NO_TUNNEL=1; shift ;;
    --ssh-key) SSH_KEY="${2:?--ssh-key 需要参数}"; shift 2 ;;
    --start-server) START_SERVER=1; shift ;;
    --reset-app-data) RESET_APP_DATA=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --yes) YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（见 --help）" ;;
  esac
done

print_dry_run() {
  case "$ACTION" in
    status)
      cat <<EOF
[dry-run] status vm=$VM
  tart list --format json   # 读取 $VM 状态
  tart exec $VM env ELECTRON_RUN_AS_NODE=1 /Applications/agentgo.app/Contents/MacOS/agentgo \\
    /Applications/agentgo.app/Contents/Resources/cli.js daemon status
  curl -fsS http://127.0.0.1:10000/healthz
EOF
      return 0
      ;;
    stop)
      cat <<EOF
[dry-run] stop vm=$VM
  tart exec $VM osascript -e 'quit app "agentgo"'
  tart exec $VM env ELECTRON_RUN_AS_NODE=1 /Applications/agentgo.app/Contents/MacOS/agentgo \\
    /Applications/agentgo.app/Contents/Resources/cli.js daemon stop
  kill \$(cat $STATE_DIR/tunnel.pid)
  tart stop $VM
EOF
      return 0
      ;;
    delete)
      cat <<EOF
[dry-run] delete vm=${VM}（先 stop，再 tart delete；会二次确认，--yes 跳过）
  tart stop $VM
  tart delete $VM
EOF
      return 0
      ;;
  esac

  cat <<EOF
[dry-run] action=$ACTION vm=$VM source=$SOURCE

将执行：
EOF
  if ((SKIP_BUILD)); then
    printf '  （跳过构建，使用现有 release/desktop 产物）\n'
  else
    printf '  cd %s && pnpm install --frozen-lockfile\n' "$ROOT"
    printf '  cd %s && pnpm package:desktop:installer\n' "$ROOT"
  fi
  cat <<EOF
  tart clone $SOURCE $VM
  tart set $VM --cpu $CPUS --memory ${MEMORY:-<auto>} --display $DISPLAY --random-mac
  tart run --dir=$SHARE_NAME:$ARTIFACT_DIR:ro $VM
  tart exec $VM rm -rf /Applications/agentgo.app
  tart exec $VM ditto -x -k "/Volumes/My Shared Files/$SHARE_NAME/<zip>" /Applications
  tart exec $VM codesign --force --deep --sign - /Applications/agentgo.app   # 仅在需要时
  ssh -i $SSH_KEY ... -R 127.0.0.1:10000:127.0.0.1:10000 admin@<vm-ip>
  tart exec $VM open /Applications/agentgo.app
  tart exec $VM env ELECTRON_RUN_AS_NODE=1 /Applications/agentgo.app/Contents/MacOS/agentgo \\
    /Applications/agentgo.app/Contents/Resources/cli.js daemon status
EOF
  if ((RESET_VM)); then printf '\nVM 重置：将先删除并重建 %s（默认需确认，--yes 跳过）\n' "$VM"; fi
  if ((NO_TUNNEL)); then printf '\n反向隧道：已禁用（--no-tunnel）\n'; fi
}

if ((DRY_RUN)); then
  print_dry_run
  exit 0
fi

preflight() {
  need tart
  need node
  need ssh
  need curl
  [[ "$(uname -m)" == "arm64" ]] || die "仅支持 Apple Silicon（arm64）宿主机"
  local major
  major="$(sw_vers -productVersion | cut -d. -f1)"
  (( major >= 13 )) || die "宿主机需要 macOS 13 或更高版本（Tart --dir 要求）"
  [[ "$VM" =~ ^[A-Za-z0-9._-]+$ ]] || die "VM 名称只能包含字母、数字、点、下划线和短横线"
  [[ "$VM" != "$BASE_VM" ]] || die "拒绝操作基镜像 VM '$BASE_VM'，请换一个 --vm 名称"
  mkdir -p "$STATE_DIR"
}

tart_vm_state() {
  tart list --format json 2>/dev/null | node -e '
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  try {
    const vms = JSON.parse(raw);
    const found = vms.find((vm) => vm.Name === process.argv[1]);
    if (found) process.stdout.write(String(found.State || ""));
  } catch {}
});
' "$1"
}

wait_for_vm_ip() {
  local deadline=$((SECONDS + 180)) ip=""
  while (( SECONDS < deadline )); do
    ip="$(tart ip "$VM" 2>/dev/null || true)"
    if [[ -n "$ip" ]]; then printf '%s' "$ip"; return 0; fi
    sleep 2
  done
  return 1
}

wait_for_guest_agent() {
  local deadline=$((SECONDS + 180))
  while (( SECONDS < deadline )); do
    if tart exec "$VM" /usr/bin/sw_vers >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

wait_for_share() {
  local deadline=$((SECONDS + 60))
  while (( SECONDS < deadline )); do
    if tart exec "$VM" /bin/sh -c "test -d '/Volumes/My Shared Files/$SHARE_NAME'" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

wait_for_vm_file() {
  local expr="$1"
  local timeout="${2:-60}"
  local deadline=$((SECONDS + timeout))
  while (( SECONDS < deadline )); do
    if tart exec "$VM" /bin/sh -c "$expr" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

default_memory() {
  local host_bytes host_gb base_state
  host_bytes="$(sysctl -n hw.memsize)"
  host_gb=$(( host_bytes / 1073741824 ))
  base_state="$(tart_vm_state "$BASE_VM")"
  if [[ "$base_state" == "running" && "$host_gb" -le 18 ]]; then
    printf '4096'
  else
    printf '8192'
  fi
}

tunnel_pid() { cat "$STATE_DIR/tunnel.pid" 2>/dev/null || true; }

tunnel_alive() {
  local pid
  pid="$(tunnel_pid)"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

kill_tunnel() {
  local pidfile="$STATE_DIR/tunnel.pid" pid
  [[ -f "$pidfile" ]] || return 0
  pid="$(cat "$pidfile" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    if ps -p "$pid" -o command= 2>/dev/null | grep -Fq -- '-R 127.0.0.1:10000'; then
      kill "$pid" 2>/dev/null || true
      sleep 0.3
      kill -9 "$pid" 2>/dev/null || true
    else
      warn "隧道 pidfile 指向的进程不是本脚本启动的 ssh，忽略"
    fi
  fi
  rm -f "$pidfile"
}

ensure_ssh_key() {
  local dir
  dir="$(dirname "$SSH_KEY")"
  mkdir -p "$dir"
  if [[ ! -f "$SSH_KEY" ]]; then
    log "生成隧道专用 SSH 密钥：$SSH_KEY"
    ssh-keygen -q -t ed25519 -N '' -C 'agentgo-tart' -f "$SSH_KEY"
  fi
  if [[ ! -f "$SSH_KEY.pub" ]]; then
    ssh-keygen -y -f "$SSH_KEY" >"$SSH_KEY.pub"
  fi
  SSH_OPTS=(
    -i "$SSH_KEY"
    -o IdentitiesOnly=yes
    -o BatchMode=yes
    -o StrictHostKeyChecking=accept-new
    -o UserKnownHostsFile="$STATE_DIR/known_hosts"
  )
}

install_pubkey() {
  log "向 VM 写入 SSH 公钥（幂等）"
  printf '%s\n' "$(cat "$SSH_KEY.pub")" | tart exec -i "$VM" /bin/sh -c '
    set -e
    mkdir -p "$HOME/.ssh"
    chmod 700 "$HOME/.ssh"
    touch "$HOME/.ssh/authorized_keys"
    chmod 600 "$HOME/.ssh/authorized_keys"
    tmp="$(mktemp)"
    cat > "$tmp"
    if ! grep -qxF "$(cat "$tmp")" "$HOME/.ssh/authorized_keys"; then
      cat "$tmp" >> "$HOME/.ssh/authorized_keys"
    fi
    rm -f "$tmp"
  '
}

wait_for_ssh() {
  local deadline=$((SECONDS + 60))
  while (( SECONDS < deadline )); do
    if ssh "${SSH_OPTS[@]}" "admin@$VM_IP" true >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

server_health() {
  curl -fsS --max-time 3 http://127.0.0.1:10000/healthz >/dev/null 2>&1
}

start_tunnel() {
  kill_tunnel
  log "建立反向隧道：VM 127.0.0.1:10000 -> 宿主机 127.0.0.1:10000"
  nohup ssh -N \
    -o ExitOnForwardFailure=yes \
    -o ServerAliveInterval=15 \
    -o ServerAliveCountMax=3 \
    "${SSH_OPTS[@]}" \
    -R 127.0.0.1:10000:127.0.0.1:10000 \
    "admin@$VM_IP" >"$STATE_DIR/tunnel.log" 2>&1 &
  echo "$!" >"$STATE_DIR/tunnel.pid"

  local deadline=$((SECONDS + 15))
  while (( SECONDS < deadline )); do
    if tart exec "$VM" /usr/bin/curl -fsS --max-time 2 http://127.0.0.1:10000/healthz >/dev/null 2>&1; then
      log "反向隧道已就绪"
      return 0
    fi
    sleep 1
  done
  warn "隧道进程已启动，但 VM 内 127.0.0.1:10000/healthz 不通（宿主机服务端可能未运行）"
  return 0
}

setup_tunnel() {
  if ((NO_TUNNEL)); then
    warn "已跳过反向隧道（--no-tunnel）；登录/组织/远端环境/手机接入不可用"
    return 0
  fi
  ensure_ssh_key
  install_pubkey
  VM_IP="${VM_IP:-$(wait_for_vm_ip || true)}"
  [[ -n "$VM_IP" ]] || die "无法获取 VM IP，不能建立隧道"
  wait_for_ssh || die "SSH 公钥登录 VM 失败；检查 VM 内 ~/.ssh/authorized_keys 与 sshd 配置"
  if tunnel_alive; then
    log "反向隧道已在运行（pid $(tunnel_pid)）"
    return 0
  fi
  start_tunnel
}

start_vm() {
  mkdir -p "$STATE_DIR"
  log "启动 VM ${VM}（共享 ${ARTIFACT_DIR}，只读）"
  nohup tart run --dir="$SHARE_NAME:$ARTIFACT_DIR:ro" "$VM" >"$STATE_DIR/vm.log" 2>&1 &
  echo "$!" >"$STATE_DIR/vm.pid"
}

stop_vm() {
  if [[ "$(tart_vm_state "$VM")" == "running" ]]; then
    log "停止 VM $VM"
    tart stop "$VM" >/dev/null 2>&1 || true
    local deadline=$((SECONDS + 60))
    while (( SECONDS < deadline )); do
      [[ "$(tart_vm_state "$VM")" != "running" ]] && break
      sleep 1
    done
  fi
  rm -f "$STATE_DIR/vm.pid"
}

start_and_wait_vm() {
  start_vm
  VM_IP="$(wait_for_vm_ip)" || die "VM 启动后 180s 内未获得 IP；见 $STATE_DIR/vm.log"
  wait_for_guest_agent || die "Tart guest agent 未就绪；确认镜像不是 vanilla 版本"
  log "VM $VM 已就绪：$VM_IP"
}

do_build() {
  need pnpm
  local dirty
  dirty="$(git -C "$ROOT" status --porcelain --untracked-files=no 2>/dev/null || true)"
  if [[ -n "$dirty" ]]; then
    printf '%s\n' "$dirty" >&2
    if ((ALLOW_DIRTY)); then
      warn "工作区有未提交改动，按 --allow-dirty 继续构建"
    else
      die "工作区有未提交改动；确认要构建请加 --allow-dirty"
    fi
  fi
  log "安装依赖（pnpm install --frozen-lockfile）"
  (cd "$ROOT" && pnpm install --frozen-lockfile)
  log "构建桌面安装包（pnpm package:desktop:installer）"
  (cd "$ROOT" && pnpm package:desktop:installer)
}

resolve_artifacts() {
  ZIP_PATH="$(ls -t "$ARTIFACT_DIR"/agentgo-*-mac-arm64.zip 2>/dev/null | head -n1 || true)"
  APP_SRC="$ARTIFACT_DIR/mac-arm64/agentgo.app"
  [[ -n "$ZIP_PATH" && -f "$ZIP_PATH" ]] || die "未找到 release/desktop/agentgo-*-mac-arm64.zip；请先构建或去掉 --skip-build"
  [[ -d "$APP_SRC" ]] || die "未找到 ${APP_SRC}；请先构建或去掉 --skip-build"
  ZIP_NAME="$(basename "$ZIP_PATH")"
  log "使用安装包：$ZIP_NAME"
}

host_app_valid() {
  codesign --verify --deep --strict "$APP_SRC" >/dev/null 2>&1
}

stage_install_zip() {
  local run_id old
  run_id="$(date +%Y%m%d-%H%M%S)-$$"
  VM_ZIP_NAME="agentgo-install-${run_id}.zip"
  cp "$ZIP_PATH" "$ARTIFACT_DIR/$VM_ZIP_NAME"
  # 清理上一次生成的唯一副本，避免 release/desktop 越积越大。
  if [[ -f "$STATE_DIR/install-zip" ]]; then
    old="$(cat "$STATE_DIR/install-zip" 2>/dev/null || true)"
    if [[ "$old" =~ ^agentgo-install-[0-9]{8}-[0-9]{6}-[0-9]+\.zip$ ]]; then
      rm -f -- "$ARTIFACT_DIR/$old"
    fi
  fi
  printf '%s\n' "$VM_ZIP_NAME" >"$STATE_DIR/install-zip"
  log "已准备 VM 安装副本：$VM_ZIP_NAME"
}

prepare_server() {
  if server_health; then
    log "宿主机服务端在线：http://127.0.0.1:10000"
    return 0
  fi
  if ((START_SERVER)); then
    log "服务端不可达，执行 ./deploy-server.sh"
    (cd "$ROOT" && ./deploy-server.sh)
    server_health || die "服务端启动后 /healthz 仍不可达"
  else
    warn "宿主机 http://127.0.0.1:10000 不可达；本地模式仍可用。需要账号/远端能力时先运行 ./deploy-server.sh，或加 --start-server"
  fi
}

prepare_vm() {
  local state
  state="$(tart_vm_state "$VM")"

  if [[ -n "$state" && $RECREATE -eq 1 ]]; then
    local reason="--recreate"
    if ((RESET_VM)); then reason="--reset-vm"; fi
    log "删除已存在的 VM ${VM}（${reason}）"
    kill_tunnel
    stop_vm
    tart delete "$VM"
    state=""
  fi

  if [[ -z "$state" ]]; then
    log "克隆 VM ${VM}（源：${SOURCE}）"
    if ! tart clone "$SOURCE" "$VM"; then
      die "克隆失败。可先执行 tart pull \"$SOURCE\" 后重试；若要从本地 $BASE_VM 克隆，请先停止它（脚本不会自动停止）。"
    fi
    log "配置 VM：${CPUS} CPU / ${MEMORY} MB / ${DISPLAY} / 随机 MAC"
    tart set "$VM" --cpu "$CPUS" --memory "$MEMORY" --display "$DISPLAY" --random-mac
  else
    log "复用已存在的 VM ${VM}（${state}）"
  fi

  if [[ "$(tart_vm_state "$VM")" != "running" ]]; then
    start_and_wait_vm
  else
    VM_IP="$(wait_for_vm_ip)" || die "VM 在运行但 180s 内未获得 IP"
    wait_for_guest_agent || die "Tart guest agent 未就绪"
    log "VM $VM 已就绪：$VM_IP"
  fi

  if ! wait_for_share; then
    if ((RESTART_VM)); then
      log "共享目录未挂载，按 --restart-vm 重启 VM"
      stop_vm
      start_and_wait_vm
      wait_for_share || die "重启后仍看不到 /Volumes/My Shared Files/$SHARE_NAME"
    else
      die "VM 已运行但未挂载共享目录。请加 --restart-vm（会重启 VM），或手动停止 VM 后重跑。"
    fi
  fi

  tart exec "$VM" /bin/sh -c "test -f '/Volumes/My Shared Files/$SHARE_NAME/$VM_ZIP_NAME'" >/dev/null 2>&1 \
    || die "VM 内看不到安装副本 ${VM_ZIP_NAME}；确认共享目录指向 $ARTIFACT_DIR"
}

stop_app_in_vm() {
  log "停止 VM 内旧 agentgo / Daemon"
  tart exec "$VM" /usr/bin/osascript -e 'quit app "agentgo"' >/dev/null 2>&1 || true
  tart exec "$VM" /usr/bin/env ELECTRON_RUN_AS_NODE=1 \
    /Applications/agentgo.app/Contents/MacOS/agentgo \
    /Applications/agentgo.app/Contents/Resources/cli.js daemon stop >/dev/null 2>&1 || true
  tart exec "$VM" /usr/bin/pkill -f "/Applications/agentgo.app/Contents/MacOS/agentgo" >/dev/null 2>&1 || true

  local deadline=$((SECONDS + 10))
  while (( SECONDS < deadline )); do
    if ! tart exec "$VM" /usr/bin/pgrep -f "/Applications/agentgo.app/Contents/MacOS/agentgo" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  warn "旧进程未在 10s 内完全退出，继续安装"
}

reset_seed_in_vm() {
  if ((RESET_APP_DATA)); then
    log "删除 VM 内 ~/.agentgo（--reset-app-data）"
    tart exec "$VM" /bin/sh -c 'rm -rf "$HOME/.agentgo"'
  else
    log "刷新 VM 内 Daemon seed 版本目录"
    tart exec "$VM" /bin/sh -c 'rm -rf "$HOME/.agentgo/daemon/versions"'
  fi
}

install_app_in_vm() {
  log "解压安装包到 /Applications"
  tart exec "$VM" /bin/sh -c 'rm -rf /Applications/agentgo.app 2>/dev/null || sudo -n rm -rf /Applications/agentgo.app'
  tart exec "$VM" /usr/bin/ditto -x -k "/Volumes/My Shared Files/$SHARE_NAME/$VM_ZIP_NAME" /Applications
  tart exec "$VM" /usr/bin/xattr -dr com.apple.quarantine /Applications/agentgo.app >/dev/null 2>&1 || true
  tart exec "$VM" /bin/test -f /Applications/agentgo.app/Contents/Resources/cli.js \
    || die "安装后缺少 /Applications/agentgo.app/Contents/Resources/cli.js"

  if host_app_valid; then
    tart exec "$VM" /usr/bin/codesign --verify --deep --strict /Applications/agentgo.app \
      || warn "安装后的 app 签名校验失败；如启动异常可重跑并手动 ad-hoc 重签"
  else
    log "宿主机产物未通过签名校验，VM 内 ad-hoc 重签"
    tart exec "$VM" /usr/bin/codesign --force --deep --sign - /Applications/agentgo.app
    tart exec "$VM" /usr/bin/codesign --verify --deep --strict /Applications/agentgo.app
  fi
}

launch_and_verify() {
  log "启动 agentgo"
  tart exec "$VM" /usr/bin/open /Applications/agentgo.app

  if ! wait_for_vm_file 'test -f "$HOME/.agentgo/endpoint.json"' 60; then
    die "Daemon 未在 60s 内就绪；查看 VM 内 ~/.agentgo/logs，或加 --reset-app-data 重试"
  fi

  local status_json
  status_json="$(tart exec "$VM" /usr/bin/env ELECTRON_RUN_AS_NODE=1 \
    /Applications/agentgo.app/Contents/MacOS/agentgo \
    /Applications/agentgo.app/Contents/Resources/cli.js daemon status 2>/dev/null || true)"
  printf '%s\n' "$status_json"
  [[ "$status_json" == *'"status":"running"'* ]] || die "Daemon 未运行；可尝试 --reset-app-data 或检查 ~/.agentgo/logs"
}

print_summary() {
  local tunnel_state server_state
  if tunnel_alive; then
    tunnel_state="运行中（pid $(tunnel_pid)，日志 $STATE_DIR/tunnel.log）"
  elif ((NO_TUNNEL)); then
    tunnel_state="已禁用（--no-tunnel）"
  else
    tunnel_state="未运行"
  fi
  if server_health; then
    server_state="在线（http://127.0.0.1:10000）"
  else
    server_state="不可达（本地模式可用）"
  fi
  cat <<EOF

==> 安装完成
VM:        $VM ($VM_IP)
应用:      /Applications/agentgo.app
安装包:    $ZIP_NAME
Daemon:    VM 内 ~/.agentgo/daemon
反向隧道:  $tunnel_state
宿主机服务端: $server_state

开发快速迭代：./dev-tart-vm.sh
EOF
}

confirm_reset_vm() {
  ((RESET_VM)) || return 0
  local state
  state="$(tart_vm_state "$VM")"
  [[ -n "$state" ]] || return 0
  if ((YES)); then return 0; fi
  printf '将删除 VM %s 及其全部磁盘数据，并从 %s 重新克隆。确认？[y/N] ' "$VM" "$SOURCE"
  local answer=""
  read -r answer || true
  case "$answer" in
    y|Y|yes|YES) ;;
    *) die "已取消" ;;
  esac
}

do_install() {
  preflight
  confirm_reset_vm
  if ((SKIP_BUILD)); then
    log "跳过构建（--skip-build）"
  else
    do_build
  fi
  resolve_artifacts
  stage_install_zip
  MEMORY="${MEMORY:-$(default_memory)}"
  prepare_vm
  prepare_server
  stop_app_in_vm
  reset_seed_in_vm
  install_app_in_vm
  setup_tunnel
  launch_and_verify
  print_summary
}

do_status() {
  preflight
  local state
  state="$(tart_vm_state "$VM")"
  printf 'VM:       %s (%s)\n' "$VM" "${state:-missing}"
  if [[ "$state" == "running" ]]; then
    VM_IP="$(tart ip "$VM" 2>/dev/null || true)"
    printf 'IP:       %s\n' "${VM_IP:-unknown}"
    if tart exec "$VM" /bin/test -d /Applications/agentgo.app >/dev/null 2>&1; then
      printf '应用:     installed\n'
      local status_json
      status_json="$(tart exec "$VM" /usr/bin/env ELECTRON_RUN_AS_NODE=1 \
        /Applications/agentgo.app/Contents/MacOS/agentgo \
        /Applications/agentgo.app/Contents/Resources/cli.js daemon status 2>/dev/null || true)"
      printf 'Daemon:   %s\n' "${status_json:-unknown}"
    else
      printf '应用:     not installed\n'
    fi
  fi
  if tunnel_alive; then
    printf '隧道:     running (pid %s, log %s)\n' "$(tunnel_pid)" "$STATE_DIR/tunnel.log"
  else
    printf '隧道:     stopped\n'
  fi
  if server_health; then
    printf '服务端:   online (http://127.0.0.1:10000)\n'
  else
    printf '服务端:   offline\n'
  fi
}

do_stop() {
  preflight
  local state
  state="$(tart_vm_state "$VM")"
  if [[ "$state" == "running" ]]; then
    stop_app_in_vm
  fi
  kill_tunnel
  if [[ "$state" == "running" ]]; then
    stop_vm
  fi
  rm -f "$STATE_DIR/vm.pid"
  log "已停止 $VM"
}

do_delete() {
  preflight
  [[ "$VM" != "$BASE_VM" ]] || die "拒绝删除基镜像 VM '$BASE_VM'"
  local state
  state="$(tart_vm_state "$VM")"
  if [[ -z "$state" ]]; then
    log "VM $VM 不存在"
    return 0
  fi
  if (( ! YES )); then
    printf '将删除 VM %s 及其磁盘数据，确认？[y/N] ' "$VM"
    local answer=""
    read -r answer || true
    case "$answer" in
      y|Y|yes|YES) ;;
      *) die "已取消" ;;
    esac
  fi
  do_stop
  tart delete "$VM"
  log "已删除 VM $VM"
}

case "$ACTION" in
  install) do_install ;;
  status) do_status ;;
  stop) do_stop ;;
  delete) do_delete ;;
  *) die "未知动作：$ACTION" ;;
esac
