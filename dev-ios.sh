#!/usr/bin/env bash
# 一键构建并安装 iOS Debug 包（模拟器或真机），连接 Metro 热更新，并校验本地服务端。
#
# 用法：
#   ./dev-ios.sh                          # 默认模拟器（优先已启动，否则 iPhone 17 Pro）
#   ./dev-ios.sh --simulator [名称|UDID]  # 指定模拟器
#   ./dev-ios.sh --device [名称|UDID]     # 真机；省略参数时自动选择唯一已连接设备
#   ./dev-ios.sh --no-build               # 跳过 xcodebuild，安装已有 .app
#   ./dev-ios.sh --no-metro               # 不启动/复用 Metro
#   ./dev-ios.sh --clear-data             # 安装前卸载 App，清空 SecureStore/SQLite/登录态
#   ./dev-ios.sh --prebuild               # 强制同步原生工程（expo prebuild + pod install）
#   ./dev-ios.sh --no-prebuild            # 跳过原生工程同步
#   ./dev-ios.sh --no-server-check        # 跳过本地服务端健康检查
#   ./dev-ios.sh --timeout <毫秒>         # 模拟器启动等待（默认 240000）
#   ./dev-ios.sh --list                   # 列出可用模拟器与已连接真机
#   ./dev-ios.sh --help
#
# 环境变量：
#   AGENTGO_IOS_SIMULATOR             默认模拟器名称
#   AGENTGO_IOS_TEAM_ID               Team ID（必填）
#   AGENTGO_IOS_PROVISIONING_PROFILE  真机描述文件名（默认 agentgo-dev）
#   AGENTGO_IOS_SHARE_PROVISIONING_PROFILE  分享扩展描述文件名（默认 agentgo-share-dev）
#   AGENTGO_IOS_SIGNING_IDENTITY      真机签名身份（默认 Apple Development）
#   AGENTGO_SERVER_HTTP_PORT          本地服务端端口（默认 10000）
#   AGENTGO_LAN_IP                    覆盖局域网地址
#   AGENTGO_METRO_PORT                Metro 端口（默认 8081）
#
# 本地环境：
#   1. 终端 A：./deploy-server.sh（Docker 服务端 + MySQL）
#   2. 终端 B：./dev-desktop.sh（本机 Daemon + 桌面端，默认注入局域网本地服务端地址）
#   3. 终端 C：./dev-ios.sh [--device]（本脚本）
#   iPhone 通过桌面端二维码/登录凭证接入同一本地服务端；修改 JS 由 Metro 热更新。
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$root"

module_dir="$root/apps/mobile"
ios_dir="$module_dir/ios"
workspace="$ios_dir/agentgo.xcworkspace"
scheme="agentgo"
derived_data="$ios_dir/build/agentgo-dev"
prebuild_stamp="$ios_dir/.agentgo-prebuild"

metro_port="${AGENTGO_METRO_PORT:-8081}"
target_kind=""
target_query=""
device_requested=0
simulator_requested=0
do_build=1
start_metro=1
clear_data=0
prebuild_mode="auto"
check_server=1
list_only=0
timeout_ms=240000
udid=""
target_name=""
is_device=0
metro_ready=0
metro_owned=0
metro_pid=""
metro_log=""
server_ready=0
server_lan_url=""
lan_ip=""
app_path=""

source "$root/scripts/lib/shell-common.sh"

usage() {
  sed -n '2,31p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

ios_devices() { node "$root/scripts/ios-devices.mjs" "$@"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --device)
      device_requested=1
      if [ $# -ge 2 ] && [ "${2#-}" = "$2" ]; then
        target_query="$2"
        shift
      fi
      ;;
    --simulator)
      simulator_requested=1
      if [ $# -ge 2 ] && [ "${2#-}" = "$2" ]; then
        target_query="$2"
        shift
      fi
      ;;
    --no-build) do_build=0 ;;
    --no-metro) start_metro=0 ;;
    --clear-data) clear_data=1 ;;
    --prebuild)
      [ "$prebuild_mode" = "skip" ] && die "--prebuild 与 --no-prebuild 不能同时使用"
      prebuild_mode="force"
      ;;
    --no-prebuild)
      [ "$prebuild_mode" = "force" ] && die "--prebuild 与 --no-prebuild 不能同时使用"
      prebuild_mode="skip"
      ;;
    --no-server-check) check_server=0 ;;
    --list) list_only=1 ;;
    --timeout)
      [ $# -ge 2 ] || die "--timeout 需要毫秒数"
      timeout_ms="$2"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      die "未知参数：$1"
      ;;
  esac
  shift
done

case "$timeout_ms" in
  '' | *[!0-9]*) die "--timeout 需要毫秒数：$timeout_ms" ;;
esac

[ "$device_requested" = 1 ] && [ "$simulator_requested" = 1 ] &&
  die "--device 与 --simulator 不能同时使用"

command -v node >/dev/null 2>&1 || die "未找到 node"
command -v xcrun >/dev/null 2>&1 || die "未找到 xcrun；请安装 Xcode 并执行 xcode-select --switch"
command -v xcodebuild >/dev/null 2>&1 || die "未找到 xcodebuild；请安装 Xcode"

if [ "$list_only" = 1 ]; then
  log "iOS 模拟器："
  ios_devices list-simulators | awk -F'\t' '{ printf "  %s  %s（%s，%s）\n", $2, $1, $3, $4 }'
  log "已配对 iOS 真机："
  ios_devices list-devices | awk -F'\t' '{ printf "  %s  %s（%s，%s）\n", $2, $1, $3, $4 }'
  exit 0
fi

log_dir="${TMPDIR:-/tmp}"
log_dir="${log_dir%/}/agentgo-ios"
mkdir -p "$log_dir"

if [ "$do_build" = 1 ]; then
  log "生成 protobuf 代码"
  "$root/scripts/generate-proto.sh"
fi

# ---------- 应用元数据 ----------

bundle_id="$(
  node -e '
    const fs = require("node:fs");
    const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(String(config.expo?.ios?.bundleIdentifier ?? ""));
  ' "$module_dir/app.json"
)"
[ -n "$bundle_id" ] || die "app.json 缺少 expo.ios.bundleIdentifier"

team_id="$(
  AGENTGO_IOS_TEAM_ID="${AGENTGO_IOS_TEAM_ID:-}" node -e '
    const fs = require("node:fs");
    const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(process.env.AGENTGO_IOS_TEAM_ID || String(config.expo?.ios?.appleTeamId ?? ""));
  ' "$module_dir/app.json"
)"
profile_name="${AGENTGO_IOS_PROVISIONING_PROFILE:-agentgo-dev}"
share_profile_name="${AGENTGO_IOS_SHARE_PROVISIONING_PROFILE:-agentgo-share-dev}"
signing_identity="${AGENTGO_IOS_SIGNING_IDENTITY:-Apple Development}"

# ---------- 目标设备 ----------

if [ "$device_requested" = 1 ]; then
  is_device=1
  target_kind="真机"
  udid="$(ios_devices resolve-device ${target_query:+"$target_query"})" ||
    die "无法解析 iOS 真机${target_query:+ "$target_query"}"
elif [ "$simulator_requested" = 1 ]; then
  target_kind="模拟器"
  udid="$(ios_devices resolve-simulator ${target_query:+"$target_query"})" ||
    die "无法解析 iOS 模拟器${target_query:+ "$target_query"}"
else
  target_kind="模拟器"
  udid="$(ios_devices resolve-simulator)" || die "无法解析默认 iOS 模拟器"
fi

if [ "$is_device" = 1 ]; then
  target_name="$(ios_devices list-devices | awk -F'\t' -v u="$udid" '$1 == u { print $2; exit }')"
else
  target_name="$(ios_devices list-simulators | awk -F'\t' -v u="$udid" '$1 == u { print $2; exit }')"
fi
[ -n "$target_name" ] || target_name="$udid"
log "目标${target_kind}：${target_name}（${udid}）"

# ---------- 本地服务端 ----------

server_port="${AGENTGO_SERVER_HTTP_PORT:-10000}"
if command -v node >/dev/null 2>&1; then
  lan_ip="$(node "$root/scripts/lan-ip.mjs" 2>/dev/null || true)"
fi
if [ -z "$lan_ip" ] && [ -n "${AGENTGO_LAN_IP:-}" ]; then
  lan_ip="$AGENTGO_LAN_IP"
fi
[ -n "$lan_ip" ] || lan_ip="127.0.0.1"
server_lan_url="http://${lan_ip}:${server_port}"

if [ "$check_server" = 1 ]; then
  check_url="http://127.0.0.1:${server_port}"
  [ "$is_device" = 1 ] && check_url="$server_lan_url"
  if curl -fsS --max-time 3 "${check_url}/healthz" >/dev/null 2>&1; then
    server_ready=1
    log "本地服务端已就绪：${check_url}"
  else
    warn "本地服务端不可达（${check_url}）；先运行 ./deploy-server.sh"
  fi
fi

# ---------- 签名（仅真机） ----------

source "$root/scripts/lib/ios-signing.sh"

if [ "$is_device" = 1 ]; then
  [ -n "$team_id" ] || die "未配置 iOS Team ID：设置 AGENTGO_IOS_TEAM_ID"
  command -v plutil >/dev/null 2>&1 || die "未找到 plutil"
  profile_path="$(find_ios_signing_profile "$profile_name")" ||
    die "未找到描述文件 ${profile_name}；请安装到 ~/Library/MobileDevice/Provisioning Profiles 或用 AGENTGO_IOS_PROVISIONING_PROFILE 指定名称"
  find_ios_signing_profile "$share_profile_name" >/dev/null || die "未找到分享扩展描述文件 $share_profile_name"
  app_id="$(security cms -D -i "$profile_path" 2>/dev/null | plutil -extract Entitlements.application-identifier raw - 2>/dev/null || true)"
  case "$app_id" in
    *".$bundle_id") ;;
    *) die "描述文件 ${profile_name} 的 application-identifier（${app_id:-未知}）与 bundle id ${bundle_id} 不匹配" ;;
  esac
  identities="$(security find-identity -v -p codesigning 2>/dev/null || true)"
  case "$identities" in
    *"$signing_identity"*) ;;
    *) die "钥匙串中找不到签名身份 ${signing_identity}；请导入证书 .p12 或设置 AGENTGO_IOS_SIGNING_IDENTITY" ;;
  esac
fi

# ---------- 原生工程同步 ----------

prebuild_stamp_touch() { touch "$prebuild_stamp" 2>/dev/null || true; }

needs_prebuild=0
if [ "$prebuild_mode" = "force" ]; then
  needs_prebuild=1
elif [ "$prebuild_mode" = "skip" ]; then
  if [ "$do_build" = 1 ] && [ ! -d "$workspace" ]; then
    die "原生工程不存在且指定了 --no-prebuild；先运行 pnpm --filter @agentgo/mobile prebuild:ios"
  fi
elif [ "$do_build" = 1 ]; then
  if [ ! -d "$workspace" ]; then
    needs_prebuild=1
  elif [ -f "$prebuild_stamp" ]; then
    if [ "$module_dir/app.json" -nt "$prebuild_stamp" ] || [ "$module_dir/package.json" -nt "$prebuild_stamp" ]; then
      needs_prebuild=1
    fi
  elif [ "$module_dir/app.json" -nt "$workspace" ] || [ "$module_dir/package.json" -nt "$workspace" ]; then
    needs_prebuild=1
  fi
fi

if [ "$needs_prebuild" = 1 ]; then
  command -v pod >/dev/null 2>&1 || die "需要 CocoaPods（未找到 pod）"
  prebuild_log="$log_dir/prebuild.log"
  log "同步原生工程（expo prebuild --no-install + pod install）..."
  if [ -d "$ios_dir" ] && [ ! -d "$workspace" ]; then
    rm -rf "$ios_dir"
  fi
  if ! (
    cd "$module_dir"
    CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1 \
      ./node_modules/.bin/expo prebuild --platform ios --no-install --no-clean
  ) 2>&1 | tee "$prebuild_log"; then
    die "expo prebuild 失败；日志：$prebuild_log"
  fi
  if ! ( cd "$ios_dir" && pod install ) 2>&1 | tee -a "$prebuild_log"; then
    die "pod install 失败；日志：$prebuild_log"
  fi
  prebuild_stamp_touch
  log "原生工程已同步"
elif [ "$do_build" = 1 ] && [ ! -d "$ios_dir/Pods" ]; then
  command -v pod >/dev/null 2>&1 || die "需要 CocoaPods（未找到 pod）"
  log "安装 CocoaPods 依赖..."
  ( cd "$ios_dir" && pod install ) || die "pod install 失败"
fi

# ---------- Metro（Debug 热更新） ----------

source "$root/scripts/lib/metro.sh"

ensure_metro() {
  local state i owner_pid owner_cwd
  state="$(curl -fsS --max-time 2 "http://127.0.0.1:${metro_port}/status" 2>/dev/null || true)"
  if [ "$state" = "packager-status:running" ]; then
    command -v lsof >/dev/null 2>&1 || die "端口 ${metro_port} 已被占用，但未找到 lsof，无法校验 Metro 归属；请先停止占用进程"
    owner_pid="$(metro_listener_pid)"
    owner_cwd="$(process_cwd "$owner_pid")"
    if [ -n "$owner_pid" ] && same_dir "$owner_cwd" "$module_dir"; then
      log "复用当前项目的 Metro：http://127.0.0.1:${metro_port}（PID ${owner_pid}）"
      if [ -f "$log_dir/metro.pid" ] && [ "$(cat "$log_dir/metro.pid" 2>/dev/null)" = "$owner_pid" ]; then
        metro_log="$log_dir/metro.log"
      fi
      metro_ready=1
      metro_owned=0
      return 0
    fi
    if [ "$start_metro" = 0 ]; then
      warn "端口 ${metro_port} 上运行的是另一个项目的 Metro（PID ${owner_pid:-unknown}，目录 ${owner_cwd:-unknown}）；--no-metro 下不会停止它"
      return 0
    fi
    if [ -z "$owner_pid" ] || [ -z "$owner_cwd" ]; then
      die "无法确认端口 ${metro_port} 上 Metro 的归属（PID ${owner_pid:-unknown}，目录 ${owner_cwd:-unknown}）；请手动停止后重试"
    fi
    log "端口 ${metro_port} 上的 Metro 属于另一个项目：${owner_cwd}（PID ${owner_pid}），正在停止..."
    if ! kill -TERM "$owner_pid" 2>/dev/null; then
      die "无法停止 PID ${owner_pid}；请手动停止后重试"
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
      die "PID ${owner_pid} 在 10s 内未释放端口 ${metro_port}；请手动停止后重试"
    fi
    log "端口 ${metro_port} 已释放，改用当前项目的 Metro"
    start_metro
    return 0
  fi
  if [ -n "$(metro_listener_pid)" ]; then
    die "端口 ${metro_port} 被非 Metro 进程占用（PID $(metro_listener_pid)）；请先停止后重试"
  fi
  if [ "$start_metro" = 0 ]; then
    warn "Metro 未运行且指定了 --no-metro；Debug App 将无法加载 JS"
    return 0
  fi
  start_metro
}

if [ "$start_metro" = 1 ]; then
  command -v curl >/dev/null 2>&1 || die "未找到 curl"
  ensure_metro
fi

metro_host="127.0.0.1"
if [ "$is_device" = 1 ]; then
  metro_host="$lan_ip"
fi
if [ "$is_device" = 1 ] && [ "$metro_ready" = 1 ] && [ "$metro_host" = "127.0.0.1" ]; then
  warn "未检测到局域网地址；真机无法连接 Metro，请设置 AGENTGO_LAN_IP"
fi

# ---------- 构建 ----------

products_dir="$derived_data/Build/Products/Debug-iphonesimulator"
destination="platform=iOS Simulator,id=$udid"
if [ "$is_device" = 1 ]; then
  products_dir="$derived_data/Build/Products/Debug-iphoneos"
  destination="id=$udid"
fi
app_path="$products_dir/${scheme}.app"

if [ "$do_build" = 1 ]; then
  build_log="$log_dir/build.log"
  log "构建 iOS Debug（${target_kind}）..."
  if [ "$is_device" = 1 ]; then
    if ! xcodebuild \
      -workspace "$workspace" \
      -scheme "$scheme" \
      -configuration Debug \
      -destination "$destination" \
      -derivedDataPath "$derived_data" \
      DEVELOPMENT_TEAM="$team_id" \
      CODE_SIGN_STYLE=Manual \
      CODE_SIGN_IDENTITY="$signing_identity" \
      AGENTGO_APP_PROFILE="$profile_name" \
      AGENTGO_SHARE_PROFILE="$share_profile_name" \
      build 2>&1 | tee "$build_log"; then
      die "iOS 构建失败；日志：$build_log"
    fi
  else
    # 不要禁用签名（CODE_SIGNING_ALLOWED=NO）：未签名 App 写 Keychain 会报 -34018，
    # 导致模拟器登录成功后无法保存会话。默认 "Sign to Run Locally" 即可。
    if ! xcodebuild \
      -workspace "$workspace" \
      -scheme "$scheme" \
      -configuration Debug \
      -destination "$destination" \
      -derivedDataPath "$derived_data" \
      build 2>&1 | tee "$build_log"; then
      die "iOS 构建失败；日志：$build_log"
    fi
  fi
  [ -d "$app_path" ] || die "构建完成但未找到 App：$app_path"
  log "构建完成：$app_path"
elif [ ! -d "$app_path" ]; then
  die "App 不存在：${app_path}（去掉 --no-build 重新构建）"
fi

# ---------- 模拟器启动 ----------

simulator_state() {
  xcrun simctl list devices 2>/dev/null | grep -F "($udid)" | sed -n '1p' || true
}

wait_for_simulator_boot() {
  local i=0 limit
  limit=$((timeout_ms / 1000))
  [ "$limit" -ge 1 ] || limit=1
  while [ "$i" -lt "$limit" ]; do
    if simulator_state | grep -F '(Booted)' >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
    i=$((i + 1))
  done
  return 1
}

open_simulator_ui() {
  if open -a Simulator >/dev/null 2>&1; then
    return 0
  fi
  # Xcode 27 起 Simulator 由 DeviceHub 承载；DeviceHub 位于
  # $DEVELOPER_DIR/../Applications/DeviceHub.app。
  local xcode_dev devicehub
  xcode_dev="$(xcode-select -p 2>/dev/null || true)"
  for devicehub in \
    "$xcode_dev/../Applications/DeviceHub.app" \
    "/Applications/Xcode.app/Contents/Applications/DeviceHub.app"; do
    if [ -d "$devicehub" ]; then
      open "$devicehub" >/dev/null 2>&1 && return 0
    fi
  done
  return 1
}

if [ "$is_device" = 0 ]; then
  if ! simulator_state | grep -F '(Booted)' >/dev/null 2>&1; then
    log "启动模拟器 ${target_name} ..."
    xcrun simctl boot "$udid" >/dev/null 2>&1 || true
  fi
  if ! open_simulator_ui; then
    warn "无法打开 Simulator/DeviceHub；模拟器仍会以无窗口方式运行"
  fi
  wait_for_simulator_boot || die "模拟器 ${target_name} 未在 ${timeout_ms}ms 内完成启动"
  log "模拟器已就绪"
fi

# ---------- 安装并启动 ----------

if [ "$clear_data" = 1 ]; then
  log "卸载 ${bundle_id}（清空 App 数据）..."
  if [ "$is_device" = 1 ]; then
    xcrun devicectl device uninstall app --device "$udid" --quiet "$bundle_id" >/dev/null 2>&1 || true
  else
    xcrun simctl uninstall "$udid" "$bundle_id" >/dev/null 2>&1 || true
  fi
fi

if [ "$is_device" = 1 ]; then
  log "安装到真机 ${target_name} ..."
  if ! install_output="$(xcrun devicectl device install app --device "$udid" "$app_path" 2>&1)"; then
    printf '%s\n' "$install_output" >&2
    case "$install_output" in
      *[Ss]ignature* | *[Pp]rovision* | *[Pp]rofile* | *CodeSign*)
        die "安装失败（签名或描述文件不匹配）；尝试 ./dev-ios.sh --clear-data，或检查描述文件 ${profile_name}"
        ;;
      *)
        die "devicectl 安装失败"
        ;;
    esac
  fi
else
  log "安装到模拟器 ..."
  xcrun simctl install "$udid" "$app_path" || die "simctl 安装失败"
fi

log "启动 ${bundle_id} ..."
if [ "$is_device" = 1 ]; then
  if [ "$metro_ready" = 1 ]; then
    xcrun devicectl device process launch --device "$udid" --terminate-existing --quiet "$bundle_id" \
      -- -RCT_jsLocation "$metro_host:$metro_port" >/dev/null 2>&1 ||
      warn "启动 App 失败；请在 iPhone 上手动打开 agentgo"
  else
    xcrun devicectl device process launch --device "$udid" --terminate-existing --quiet "$bundle_id" >/dev/null 2>&1 ||
      warn "启动 App 失败；请在 iPhone 上手动打开 agentgo"
  fi
else
  if [ "$metro_ready" = 1 ]; then
    xcrun simctl launch --terminate-running-process "$udid" "$bundle_id" \
      -RCT_jsLocation "127.0.0.1:$metro_port" >/dev/null 2>&1 ||
      warn "启动 App 失败；请在模拟器中手动打开 agentgo"
  else
    xcrun simctl launch --terminate-running-process "$udid" "$bundle_id" >/dev/null 2>&1 ||
      warn "启动 App 失败；请在模拟器中手动打开 agentgo"
  fi
fi

# ---------- 汇总 ----------

log "完成"
printf '  target: %s（%s）\n' "$target_name" "$target_kind"
printf '  udid:   %s\n' "$udid"
printf '  app:    %s\n' "$app_path"
if [ "$metro_ready" = 1 ]; then
  printf '  metro:  http://%s:%s\n' "$metro_host" "$metro_port"
  if [ -n "$metro_log" ]; then
    printf '          log: %s\n' "$metro_log"
  fi
  if [ "$metro_owned" = 1 ]; then
    printf '          stop: kill %s\n' "$metro_pid"
  fi
else
  printf '  metro:  未运行（--no-metro）\n'
fi
if [ "$check_server" = 0 ]; then
  printf '  server: 未检查（--no-server-check）\n'
elif [ "$server_ready" = 1 ]; then
  printf '  server: %s\n' "$server_lan_url"
else
  printf '  server: 未就绪（先运行 ./deploy-server.sh）\n'
fi
printf '  login:  在桌面端生成手机登录凭证/二维码；手机也可手动输入 %s\n' "$server_lan_url"
printf '          JS 热更新由 Metro 提供；原生代码/依赖变化需重新运行本脚本\n'
