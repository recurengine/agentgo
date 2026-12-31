#!/usr/bin/env bash
# dev-tart-vm.sh — 把当前开发构建快速刷新到已安装好的 Tart VM。
#
# 与 dev-desktop.sh 对应：重建 Daemon/CLI/桌面端，停旧进程，刷新 Daemon seed，
# 然后只替换 VM 内 app 的 app.asar + cli.js 并重启（必要时 ad-hoc 重签）。
# 前置条件：已运行过 ./install-tart-vm.sh，VM 正在运行且挂载了 agentgo-release 共享目录。
#
# ── 用法 ─────────────────────────────────────────────────────────────
#   ./dev-tart-vm.sh                 重建 Daemon/CLI/桌面端并替换（缓存命中约 15–60 秒）
#   ./dev-tart-vm.sh --cli-only      只重建 Daemon+CLI，只替换 cli.js（约 10–30 秒）
#   ./dev-tart-vm.sh --app-only      只重建桌面端，只替换 app.asar（约 40–70 秒）
#   ./dev-tart-vm.sh --skip-build    不构建，直接替换现有 release/desktop 产物（约 5–10 秒）
#   ./dev-tart-vm.sh --full-copy     整包拷贝 electron-builder --dir 产物（签名更稳，但慢）
#   ./dev-tart-vm.sh --reset-vm      先删除并重建 VM，再执行本次快速刷新（破坏性，需确认）
#
# 常用选项：
#   --vm NAME        专用 VM 名称（默认 agentgo-vm）
#   --reset-data     只删除 VM 内 ~/.agentgo 应用数据（破坏性）
#   --reset-vm       删除并重建整个 VM（破坏性；默认需确认，--yes 跳过）
#   --yes            配合 --reset-vm 跳过确认
#   --no-restart     只替换文件，不重启应用
#   --ssh-key PATH   隧道专用 SSH 私钥（默认 ~/.ssh/agentgo_tart_ed25519）
#   --dry-run        只打印将执行的命令
#   -h, --help       完整帮助
#
# 流程：
#   构建 Daemon seed → 构建 fat CLI → package:desktop → electron-vite build →
#   electron-builder --dir → 停应用/Daemon → 刷新 Daemon seed → 替换 app.asar/cli.js →
#   ad-hoc 重签 → 确保反向隧道 → 启动并验证 daemon status。
#
# 说明：
#   - 替换 app.asar/cli.js 会使原签名失效，所以每次都会在 VM 内执行
#     codesign --force --deep --sign - /Applications/agentgo.app。
#   - 载荷写入 release/desktop/dev-payload/<run-id>/，每次用新名字，避免 virtiofs
#     对同名覆盖文件的缓存问题。
#   - 替换后对 app.asar/cli.js 做 SHA-256 校验。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="${AGENTGO_TART_STATE_DIR:-$HOME/.agentgo-tart}"
SHARE_NAME="agentgo-release"
ARTIFACT_DIR="$ROOT/release/desktop"
PAYLOAD_DIR=""
RUN_ID=""
SCRIPT_STARTED=$SECONDS

VM="agentgo-vm"
SSH_KEY="$HOME/.ssh/agentgo_tart_ed25519"
CLI_ONLY=0
APP_ONLY=0
SKIP_BUILD=0
FULL_COPY=0
RESET_DATA=0
RESET_VM=0
NO_RESTART=0
YES=0
DRY_RUN=0

VM_IP=""
SSH_OPTS=()

source "$ROOT/scripts/lib/shell-common.sh"

usage() {
  cat <<'EOF'
用法：
  ./dev-tart-vm.sh [选项]

选项：
  --vm NAME        专用 VM 名称（默认 agentgo-vm）
  --cli-only       只重建 Daemon+CLI，只替换 cli.js（改 Daemon/CLI 时最快）
  --app-only       只重建桌面端，只替换 app.asar
  --skip-build     不构建，直接用现有 release/desktop 产物替换
  --full-copy      整包拷贝 electron-builder --dir 产物（签名更稳，但慢）
  --reset-data     只删除 VM 内 ~/.agentgo 应用数据（破坏性）
  --reset-vm       删除并重建整个 VM，再执行本次快速刷新（破坏性，默认需确认）
  --yes            配合 --reset-vm 跳过确认
  --no-restart     只替换文件，不重启应用
  --ssh-key PATH   隧道专用 SSH 私钥（默认 ~/.ssh/agentgo_tart_ed25519）
  --dry-run        只打印将执行的命令，不做任何操作
  -h, --help       显示本帮助

说明：
  - 需要先执行 ./install-tart-vm.sh 完成首次安装和隧道配置。
  - 替换 app.asar/cli.js 会使原签名失效，脚本会在 VM 内执行
    `codesign --force --deep --sign -` 做 ad-hoc 重签。
EOF
}

while (($#)); do
  case "$1" in
    --vm) VM="${2:?--vm 需要参数}"; shift 2 ;;
    --cli-only) CLI_ONLY=1; shift ;;
    --app-only) APP_ONLY=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --full-copy) FULL_COPY=1; shift ;;
    --reset-data) RESET_DATA=1; shift ;;
    --reset-vm) RESET_VM=1; shift ;;
    --yes) YES=1; shift ;;
    --no-restart) NO_RESTART=1; shift ;;
    --ssh-key) SSH_KEY="${2:?--ssh-key 需要参数}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（见 --help）" ;;
  esac
done

if ((CLI_ONLY && APP_ONLY)); then
  die "--cli-only 与 --app-only 不能同时使用"
fi
if ((FULL_COPY && CLI_ONLY)); then
  die "--full-copy 与 --cli-only 不能同时使用（全量 app 会覆盖桌面端资源）"
fi

print_dry_run() {
  cat <<EOF
[dry-run] vm=$VM cli_only=$CLI_ONLY app_only=$APP_ONLY skip_build=$SKIP_BUILD full_copy=$FULL_COPY reset_vm=$RESET_VM

将执行：
EOF
  if ((RESET_VM)); then
    printf '  %s/install-tart-vm.sh --reset-vm --vm %s ...  # 先删除并重建 VM\n' "$ROOT" "$VM"
  fi
  if ((SKIP_BUILD)); then
    printf '  （跳过构建，使用现有 release/desktop 产物）\n'
  else
    if (( ! APP_ONLY )); then
      printf '  cd %s && pnpm --filter @agentgo/daemon build\n' "$ROOT"
      printf '  cd %s && pnpm --filter @agentgo/cli build\n' "$ROOT"
      printf '  cd %s && pnpm package:desktop\n' "$ROOT"
    fi
    if (( ! CLI_ONLY )); then
      printf '  cd %s && pnpm --filter @agentgo/desktop build\n' "$ROOT"
      printf '  cd %s && CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --filter @agentgo/desktop exec \\\n' "$ROOT"
      printf '    electron-builder --config electron-builder.yml --dir\n'
    fi
  fi
  cat <<EOF
  tart exec $VM osascript -e 'quit app "agentgo"'
  tart exec $VM /bin/sh -c 'rm -rf "\$HOME/.agentgo/daemon/versions"'
EOF
  if ((FULL_COPY)); then
    cat <<EOF
  tart exec $VM /bin/sh -c 'rm -rf /Applications/agentgo.app'
  tart exec $VM ditto "/Volumes/My Shared Files/$SHARE_NAME/mac-arm64/agentgo.app" /Applications/agentgo.app
EOF
  else
    if (( ! CLI_ONLY )); then
      cat <<EOF
  tart exec $VM ditto "/Volumes/My Shared Files/$SHARE_NAME/dev-payload/<run-id>/app.asar" \\
    /Applications/agentgo.app/Contents/Resources/app.asar
EOF
    fi
    if (( ! APP_ONLY )); then
      cat <<EOF
  tart exec $VM ditto "/Volumes/My Shared Files/$SHARE_NAME/dev-payload/<run-id>/cli.js" \\
    /Applications/agentgo.app/Contents/Resources/cli.js
EOF
    fi
  fi
  cat <<EOF
  tart exec $VM codesign --force --deep --sign - /Applications/agentgo.app
  tart exec $VM open /Applications/agentgo.app
  tart exec $VM env ELECTRON_RUN_AS_NODE=1 /Applications/agentgo.app/Contents/MacOS/agentgo \\
    /Applications/agentgo.app/Contents/Resources/cli.js daemon status
EOF
}

if ((DRY_RUN)); then
  print_dry_run
  exit 0
fi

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
    fi
  fi
  rm -f "$pidfile"
}

ensure_ssh_key() {
  [[ -f "$SSH_KEY" && -f "$SSH_KEY.pub" ]] \
    || die "未找到隧道密钥 ${SSH_KEY}；请先运行 ./install-tart-vm.sh"
  SSH_OPTS=(
    -i "$SSH_KEY"
    -o IdentitiesOnly=yes
    -o BatchMode=yes
    -o StrictHostKeyChecking=accept-new
    -o UserKnownHostsFile="$STATE_DIR/known_hosts"
  )
}

install_pubkey() {
  log "同步 SSH 公钥到 VM"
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

ensure_tunnel() {
  if tunnel_alive; then
    log "反向隧道已在运行（pid $(tunnel_pid)）"
    return 0
  fi
  ensure_ssh_key
  install_pubkey
  wait_for_ssh || die "SSH 公钥登录 VM 失败；检查 VM 内 ~/.ssh/authorized_keys"
  start_tunnel
}

preflight() {
  need tart
  need node
  need ssh
  need curl
  [[ "$VM" =~ ^[A-Za-z0-9._-]+$ ]] || die "VM 名称包含非法字符"
  [[ "$(tart_vm_state "$VM")" == "running" ]] \
    || die "VM $VM 未运行；请先运行 ./install-tart-vm.sh 或启动 VM"
  VM_IP="$(tart ip "$VM" 2>/dev/null || true)"
  [[ -n "$VM_IP" ]] || die "无法获取 VM $VM 的 IP"
  tart exec "$VM" /bin/sh -c "test -d '/Volumes/My Shared Files/$SHARE_NAME'" >/dev/null 2>&1 \
    || die "VM 内未挂载共享目录 /Volumes/My Shared Files/${SHARE_NAME}；请用 install-tart-vm.sh 启动 VM"
  tart exec "$VM" /bin/test -d /Applications/agentgo.app >/dev/null 2>&1 \
    || die "/Applications/agentgo.app 不存在；请先运行 ./install-tart-vm.sh"
  mkdir -p "$STATE_DIR"
}

stop_app_in_vm() {
  log "停止 VM 内 agentgo / Daemon"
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
  warn "旧进程未在 10s 内完全退出，继续替换"
}

build_payload() {
  need pnpm
  log "生成 protobuf 代码"
  "$ROOT/scripts/generate-proto.sh"
  if ((APP_ONLY)); then
    log "跳过 Daemon/CLI 构建（--app-only）"
  else
    log "构建 Daemon seed"
    (cd "$ROOT" && pnpm --filter @agentgo/daemon build)
    log "构建 fat CLI"
    (cd "$ROOT" && pnpm --filter @agentgo/cli build)
    log "复制 cli.js 到桌面资源"
    (cd "$ROOT" && pnpm package:desktop)
  fi

  if ((CLI_ONLY)); then
    log "跳过桌面端构建（--cli-only）"
  else
    log "构建桌面端（electron-vite）"
    (cd "$ROOT" && pnpm --filter @agentgo/desktop build)
    if [[ ! -f "$ROOT/apps/desktop/resources/cli.js" ]]; then
      (cd "$ROOT" && pnpm package:desktop)
    fi
    log "生成未压缩 .app（electron-builder --dir，不生成 DMG/ZIP）"
    (cd "$ROOT" && CSC_IDENTITY_AUTO_DISCOVERY=false \
      pnpm --filter @agentgo/desktop exec electron-builder --config electron-builder.yml --dir)
  fi
}

stage_payload() {
  RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"
  PAYLOAD_DIR="$ARTIFACT_DIR/dev-payload/$RUN_ID"
  mkdir -p "$PAYLOAD_DIR"
  if (( ! CLI_ONLY )); then
    local asar="$ARTIFACT_DIR/mac-arm64/agentgo.app/Contents/Resources/app.asar"
    [[ -f "$asar" ]] || die "未找到 ${asar}；去掉 --skip-build 重新构建"
    ditto "$asar" "$PAYLOAD_DIR/app.asar"
  fi
  if (( ! APP_ONLY )); then
    local cli="$ROOT/apps/desktop/resources/cli.js"
    [[ -f "$cli" ]] || die "未找到 ${cli}；去掉 --skip-build 重新构建"
    ditto "$cli" "$PAYLOAD_DIR/cli.js"
  fi
  if ((FULL_COPY)); then
    [[ -d "$ARTIFACT_DIR/mac-arm64/agentgo.app" ]] \
      || die "未找到 $ARTIFACT_DIR/mac-arm64/agentgo.app；去掉 --skip-build 重新构建"
  fi
  local old
  if [[ -f "$STATE_DIR/dev-payload-run" ]]; then
    old="$(cat "$STATE_DIR/dev-payload-run" 2>/dev/null || true)"
    if [[ "$old" =~ ^[0-9]{8}-[0-9]{6}-[0-9]+$ ]]; then
      rm -rf -- "$ARTIFACT_DIR/dev-payload/$old"
    fi
  fi
  printf '%s\n' "$RUN_ID" >"$STATE_DIR/dev-payload-run"
  log "已准备替换载荷：$PAYLOAD_DIR"
}

verify_hash() {
  local src="$1" dest="$2" name="$3" expect actual
  expect="$(shasum -a 256 "$src" | awk '{print $1}')"
  actual="$(tart exec "$VM" /usr/bin/shasum -a 256 "$dest" | awk '{print $1}')"
  [[ "$expect" == "$actual" ]] || die "$name 校验失败：host=$expect vm=$actual"
  log "$name 校验通过"
}

reset_daemon_seed() {
  if ((RESET_DATA)); then
    log "删除 VM 内 ~/.agentgo（--reset-data）"
    tart exec "$VM" /bin/sh -c 'rm -rf "$HOME/.agentgo"'
    return 0
  fi
  if ((APP_ONLY)); then
    log "跳过 Daemon seed 刷新（--app-only）"
    return 0
  fi
  log "刷新 VM 内 Daemon seed 版本目录"
  tart exec "$VM" /bin/sh -c 'rm -rf "$HOME/.agentgo/daemon/versions"'
}

patch_app() {
  if ((FULL_COPY)); then
    log "整包拷贝 .app（--full-copy）"
    tart exec "$VM" /bin/sh -c 'rm -rf /Applications/agentgo.app 2>/dev/null || sudo -n rm -rf /Applications/agentgo.app'
    tart exec "$VM" /usr/bin/ditto "/Volumes/My Shared Files/$SHARE_NAME/mac-arm64/agentgo.app" \
      /Applications/agentgo.app
  else
    local resources="/Applications/agentgo.app/Contents/Resources"
    if (( ! CLI_ONLY )); then
      log "替换 app.asar"
      tart exec "$VM" /usr/bin/ditto "/Volumes/My Shared Files/$SHARE_NAME/dev-payload/$RUN_ID/app.asar" \
        "$resources/app.asar"
      verify_hash "$PAYLOAD_DIR/app.asar" "$resources/app.asar" "app.asar"
    fi
    if (( ! APP_ONLY )); then
      log "替换 cli.js"
      tart exec "$VM" /usr/bin/ditto "/Volumes/My Shared Files/$SHARE_NAME/dev-payload/$RUN_ID/cli.js" \
        "$resources/cli.js"
      tart exec "$VM" /bin/chmod 755 "$resources/cli.js"
      verify_hash "$PAYLOAD_DIR/cli.js" "$resources/cli.js" "cli.js"
    fi
  fi
  tart exec "$VM" /usr/bin/xattr -dr com.apple.quarantine /Applications/agentgo.app >/dev/null 2>&1 || true
}

resign_app() {
  log "ad-hoc 重签 app（替换资源后原签名已失效）"
  tart exec "$VM" /usr/bin/codesign --force --deep --sign - /Applications/agentgo.app
  tart exec "$VM" /usr/bin/codesign --verify --deep --strict /Applications/agentgo.app
}

launch_and_verify() {
  log "启动 agentgo"
  tart exec "$VM" /usr/bin/open /Applications/agentgo.app

  if ! wait_for_vm_file 'test -f "$HOME/.agentgo/endpoint.json"' 60; then
    die "Daemon 未在 60s 内就绪；可尝试 --reset-data，或查看 VM 内 ~/.agentgo/logs"
  fi

  local status_json
  status_json="$(tart exec "$VM" /usr/bin/env ELECTRON_RUN_AS_NODE=1 \
    /Applications/agentgo.app/Contents/MacOS/agentgo \
    /Applications/agentgo.app/Contents/Resources/cli.js daemon status 2>/dev/null || true)"
  printf '%s\n' "$status_json"
  [[ "$status_json" == *'"status":"running"'* ]] || die "Daemon 未运行；可尝试 --reset-data"
}

main() {
  preflight
  if ((SKIP_BUILD)); then
    log "跳过构建（--skip-build）"
  else
    build_payload
  fi
  stage_payload
  stop_app_in_vm
  reset_daemon_seed
  patch_app
  resign_app
  ensure_tunnel
  if ((NO_RESTART)); then
    log "已替换文件；按 --no-restart 不重启应用"
  else
    launch_and_verify
  fi
  log "完成（耗时 $((SECONDS - SCRIPT_STARTED))s）"
}

if ((RESET_VM)); then
  [[ -x "$ROOT/install-tart-vm.sh" ]] || die "未找到可执行的 $ROOT/install-tart-vm.sh"
  reset_args=(--reset-vm --vm "$VM" --ssh-key "$SSH_KEY")
  if ((YES)); then reset_args+=(--yes); fi
  if compgen -G "$ARTIFACT_DIR/agentgo-*-mac-arm64.zip" >/dev/null; then
    reset_args+=(--skip-build)
  fi
  log "重置 VM：$ROOT/install-tart-vm.sh ${reset_args[*]}"
  "$ROOT/install-tart-vm.sh" "${reset_args[@]}"
fi

main
