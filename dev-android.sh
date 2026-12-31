#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
module_dir="$root/apps/mobile"
android_dir="$module_dir/android"
package_name="com.recurrengine.agentgo"
main_activity="$package_name/.MainActivity"
default_avd="${AGENTGO_ANDROID_AVD:-Pixel_10_Pro}"

mode="debug"
device_requested=0
device_serial=""
avd="$default_avd"
avd_set=0
headless=0
headless_set=0
do_build=1
apk=""
start_metro=1
prebuild_mode="auto"
check_server=1
clear_data=0
timeout_ms=240000
metro_port=8081

emu_pid=""
emu_boot_log=""
metro_pid=""
metro_log=""
metro_owned=0
metro_ready=0
serial=""
server_ready=0
data_cleared=0

source "$root/scripts/lib/shell-common.sh"

usage() {
  cat <<'EOF'
Usage: ./dev-android.sh [options]

启动/复用 Android 模拟器，用当前工作区代码构建移动端 APK 并安装启动。

默认构建 debug APK 并启动 Metro（支持热更新）；--release 构建自包含 release APK。
debug 模式会校验 8081 上 Metro 是否属于当前工作区；属于其他项目时会停止它并用当前项目重启。

Options:
  --debug                 使用 debug APK + Metro（默认）
  --release               构建/安装 release APK（不依赖 Metro）
  --device [serial]       安装到 adb 设备（真机或已运行的模拟器）；省略 serial 时
                          自动选择唯一的非模拟器设备
  --avd <name>            模拟器 AVD（默认 $AGENTGO_ANDROID_AVD 或 Pixel_10_Pro）
  --headless              无窗口启动模拟器
  --no-build              跳过构建，安装已有 APK
  --apk <path>            安装指定 APK（隐含 --no-build）
  --no-metro              debug 模式下不启动 Metro
  --prebuild              强制同步原生工程（expo prebuild --no-clean）
  --no-prebuild           跳过原生工程同步
  --no-server-check       跳过本地服务端健康检查
  --clear-data            安装后清理 App 所有数据再启动（模拟器 pm clear；真机卸载后重装）
  --timeout <ms>          模拟器/设备启动等待（默认 240000）
  -h, --help              显示帮助

环境变量:
  AGENTGO_ANDROID_AVD     默认 AVD
  AGENTGO_SERVER_URL      服务端地址（默认 http://127.0.0.1:10000）
  AGENTGO_ADB             adb 路径
  AGENTGO_EMULATOR        emulator 路径

示例:
  ./dev-android.sh
  ./dev-android.sh --release
  ./dev-android.sh --device
  ./dev-android.sh --device R58M1234567 --release
  ./dev-android.sh --headless --no-server-check
  ./dev-android.sh --clear-data
  ./dev-android.sh --release --no-build --clear-data
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --debug) mode="debug" ;;
    --release) mode="release" ;;
    --device)
      device_requested=1
      if [ $# -ge 2 ] && [ "${2#-}" = "$2" ]; then
        device_serial="$2"
        shift
      fi
      ;;
    --avd)
      [ $# -ge 2 ] || die "--avd 需要一个名称"
      avd="$2"
      avd_set=1
      shift
      ;;
    --headless)
      headless=1
      headless_set=1
      ;;
    --no-build) do_build=0 ;;
    --apk)
      [ $# -ge 2 ] || die "--apk 需要一个路径"
      apk="$2"
      do_build=0
      shift
      ;;
    --no-metro) start_metro=0 ;;
    --prebuild)
      [ "$prebuild_mode" = "skip" ] && die "--prebuild 与 --no-prebuild 不能同时使用"
      prebuild_mode="force"
      ;;
    --no-prebuild)
      [ "$prebuild_mode" = "force" ] && die "--prebuild 与 --no-prebuild 不能同时使用"
      prebuild_mode="skip"
      ;;
    --no-server-check) check_server=0 ;;
    --clear-data) clear_data=1 ;;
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
      printf 'error: 未知参数：%s\n' "$1" >&2
      exit 2
      ;;
  esac
  shift
done

case "$timeout_ms" in
  '' | *[!0-9]*) die "--timeout 需要毫秒数：$timeout_ms" ;;
esac

# --apk 的相对路径按调用者目录解析，避免 cd 到仓库根后含义改变。
if [ -n "$apk" ]; then
  case "$apk" in
    /*) ;;
    *)
      apk_dir="$(cd "$(dirname "$apk")" 2>/dev/null && pwd)" || die "APK 目录不存在：$(dirname "$apk")"
      apk="$apk_dir/$(basename "$apk")"
      ;;
  esac
fi

cd "$root"

# ---------- 环境 ----------

sdk=""
for candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
  [ -n "$candidate" ] || continue
  if [ -x "$candidate/emulator/emulator" ] || [ -x "$candidate/platform-tools/adb" ]; then
    sdk="$candidate"
    break
  fi
done
if [ -z "$sdk" ]; then
  for candidate in "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
    if [ -d "$candidate" ]; then
      sdk="$candidate"
      break
    fi
  done
fi
[ -n "$sdk" ] || die "未找到 Android SDK；设置 ANDROID_HOME"
export ANDROID_HOME="$sdk"
export ANDROID_SDK_ROOT="$sdk"

adb="${AGENTGO_ADB:-$sdk/platform-tools/adb}"
if [ ! -x "$adb" ]; then
  adb="$(command -v adb || true)"
fi
[ -n "$adb" ] && [ -x "$adb" ] || die "未找到 adb；设置 ANDROID_HOME 或 AGENTGO_ADB"

command -v node >/dev/null 2>&1 || die "未找到 node"
if [ "$do_build" = 1 ]; then
  command -v pnpm >/dev/null 2>&1 || die "未找到 pnpm"
  [ -d "$module_dir/node_modules" ] || die "apps/mobile/node_modules 缺失；先运行 pnpm install"
  [ -d "$sdk" ] || die "Android SDK 不存在：$sdk"
fi
if [ "$check_server" = 1 ] || [ "$mode" = "debug" ]; then
  command -v curl >/dev/null 2>&1 || die "未找到 curl"
fi

if [ "$do_build" = 1 ]; then
  log "生成 protobuf 代码"
  "$root/scripts/generate-proto.sh"
fi

log_dir="${TMPDIR:-/tmp}"
log_dir="${log_dir%/}/agentgo-android"
mkdir -p "$log_dir"

adb_devices() { "$adb" devices; }

# emulator-5554 的 console 端口固定为 5554，可据此定位模拟器宿主进程。
emulator_host_pid() {
  local target="$1" port pid
  case "$target" in
    emulator-*) port="${target#emulator-}" ;;
    *) return 1 ;;
  esac
  command -v lsof >/dev/null 2>&1 || return 1
  pid="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | sed -n '1p' || true)"
  [ -n "$pid" ] || return 1
  printf '%s\n' "$pid"
}

# 无窗口启动的模拟器（如 E2E harness 启动的）无法在桌面上看到，默认模式下需要替换。
emulator_is_headless() {
  local target="$1" pid cmd
  pid="$(emulator_host_pid "$target")" || return 1
  cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  [ -n "$cmd" ] || return 1
  case "$cmd" in
    *-no-window* | *qemu-system-*-headless*) return 0 ;;
  esac
  return 1
}

stop_emulator() {
  local target="$1" i pid
  pid="$(emulator_host_pid "$target" || true)"
  log "停止模拟器 $target ..."
  "$adb" -s "$target" emu kill >/dev/null 2>&1 || true
  i=0
  while [ "$i" -lt 100 ]; do
    if ! adb_devices | awk -v s="$target" '$1 == s { found = 1 } END { exit !found }'; then
      return 0
    fi
    sleep 0.2
    i=$((i + 1))
  done
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null || true
  fi
  i=0
  while [ "$i" -lt 100 ]; do
    if ! adb_devices | awk -v s="$target" '$1 == s { found = 1 } END { exit !found }'; then
      return 0
    fi
    sleep 0.2
    i=$((i + 1))
  done
  die "模拟器 $target 未能停止；请手动执行：$adb -s $target emu kill"
}

# ---------- 服务端 ----------

server_url="${AGENTGO_SERVER_URL:-http://127.0.0.1:10000}"
server_url="${server_url%/}"
server_port="${server_url##*:}"
server_port="${server_port%%/*}"
case "$server_port" in
  '' | *[!0-9]*) server_port=10000 ;;
esac
if [ "$check_server" = 1 ]; then
  if curl -fsS --max-time 3 "$server_url/healthz" >/dev/null 2>&1; then
    server_ready=1
    log "本地服务端已就绪：$server_url"
  else
    warn "本地服务端不可达（${server_url}）；先运行 ./deploy-server.sh"
  fi
fi

# ---------- APK 路径 ----------

if [ -z "$apk" ]; then
  if [ "$mode" = "release" ]; then
    apk="$android_dir/app/build/outputs/apk/release/app-release.apk"
  else
    apk="$android_dir/app/build/outputs/apk/debug/app-debug.apk"
  fi
fi
if [ "$do_build" = 0 ] && [ ! -f "$apk" ]; then
  die "APK 不存在：${apk}（去掉 --no-build 重新构建，或用 --apk 指定）"
fi

# ---------- 目标设备 ----------

if [ "$device_requested" = 1 ]; then
  if [ "$avd_set" = 1 ] || [ "$headless_set" = 1 ]; then
    warn "--device 模式下 --avd/--headless 会被忽略"
  fi
  devices_output="$(adb_devices)"
  if [ -z "$device_serial" ]; then
    physical_serials="$(printf '%s\n' "$devices_output" | awk 'NR > 1 && $2 == "device" && $1 !~ /^emulator-/ { print $1 }')"
    count=0
    last_serial=""
    for candidate in $physical_serials; do
      count=$((count + 1))
      last_serial="$candidate"
    done
    if [ "$count" -eq 0 ]; then
      printf '%s\n' "$devices_output" >&2
      die "没有已连接的真机；用 --device <serial> 指定设备"
    fi
    if [ "$count" -gt 1 ]; then
      printf '%s\n' "$devices_output" >&2
      die "检测到多台设备；用 --device <serial> 指定"
    fi
    device_serial="$last_serial"
  fi
  state="$(printf '%s\n' "$devices_output" | awk -v s="$device_serial" '$1 == s { print $2; found = 1 }')"
  case "$state" in
    device) ;;
    unauthorized) die "设备 $device_serial 未授权；在手机上确认 USB 调试授权" ;;
    '')
      printf '%s\n' "$devices_output" >&2
      die "设备 $device_serial 未连接"
      ;;
    *) die "设备 $device_serial 状态为 $state" ;;
  esac
  serial="$device_serial"
  log "目标设备：$serial"
else
  devices_output="$(adb_devices)"
  serial="$(printf '%s\n' "$devices_output" | awk 'NR > 1 && $2 == "device" && $1 ~ /^emulator-/ && !found { print $1; found = 1 }')"
  if [ -n "$serial" ] && [ "$headless" = 0 ] && emulator_is_headless "$serial"; then
    running_avd="$("$adb" -s "$serial" emu avd name 2>/dev/null | tr -d '\r' | sed -n '1p' || true)"
    case "$running_avd" in
      '' | *[[:space:]]*) running_avd="" ;;
    esac
    if [ "$avd_set" = 0 ] && [ -n "$running_avd" ]; then
      avd="$running_avd"
    fi
    log "运行中的模拟器 $serial 是无窗口（headless）模式；切换为可见窗口..."
    stop_emulator "$serial"
    serial=""
  fi
  if [ -n "$serial" ]; then
    log "复用已运行的模拟器：$serial"
    if [ "$avd_set" = 1 ] || [ "$headless_set" = 1 ]; then
      warn "模拟器已在运行，--avd/--headless 不会生效"
    fi
  else
    log "启动模拟器 $avd ..."
    emu_boot_log="$log_dir/emulator-boot.log"
    : >"$emu_boot_log"
    set -- --no-reuse --avd "$avd" --timeout "$timeout_ms"
    if [ "$headless" = 1 ]; then
      set -- "$@" --headless
    fi
    ( cd "$root" && exec node scripts/android-emulator.mjs "$@" ) </dev/null >"$emu_boot_log" 2>&1 &
    emu_pid=$!
    sleep 1
    emu_state="$(ps -p "$emu_pid" -o stat= 2>/dev/null || true)"
    case "$emu_state" in
      '' | Z*)
        wait "$emu_pid" || true
        tail -n 40 "$emu_boot_log" >&2 || true
        die "模拟器启动失败；日志：$emu_boot_log"
        ;;
    esac
  fi
fi

# ---------- 原生工程同步 ----------

prebuild_stamp="$android_dir/.agentgo-prebuild"
needs_prebuild=0
if [ "$prebuild_mode" = "force" ]; then
  needs_prebuild=1
elif [ "$prebuild_mode" = "skip" ]; then
  if [ "$do_build" = 1 ] && [ ! -f "$android_dir/app/build.gradle" ]; then
    die "原生工程不存在且指定了 --no-prebuild；先运行 pnpm --filter @agentgo/mobile prebuild"
  fi
elif [ "$do_build" = 1 ]; then
  if [ ! -f "$android_dir/app/build.gradle" ]; then
    needs_prebuild=1
  elif [ -f "$prebuild_stamp" ]; then
    if [ "$module_dir/app.json" -nt "$prebuild_stamp" ] || [ "$module_dir/package.json" -nt "$prebuild_stamp" ]; then
      needs_prebuild=1
    fi
  elif [ "$module_dir/app.json" -nt "$android_dir/app/build.gradle" ] || [ "$module_dir/package.json" -nt "$android_dir/app/build.gradle" ]; then
    needs_prebuild=1
  fi
fi
if [ "$prebuild_mode" = "force" ] && [ "$do_build" = 0 ]; then
  warn "--prebuild 与 --no-build 同时使用：已安装的 APK 不会包含新的原生改动"
fi
if [ "$needs_prebuild" = 1 ]; then
  [ -x "$module_dir/node_modules/.bin/expo" ] || die "未找到 expo CLI；先运行 pnpm install"
  prebuild_log="$log_dir/prebuild.log"
  log "同步原生工程（expo prebuild --no-clean）..."
  if [ -d "$android_dir" ] && [ ! -f "$android_dir/app/build.gradle" ]; then
    rm -rf "$android_dir"
  fi
  if ! ( cd "$module_dir" && CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1 ./node_modules/.bin/expo prebuild --platform android --no-install --no-clean ) 2>&1 | tee "$prebuild_log"; then
    if grep -q "Failed to resolve plugin for module" "$prebuild_log" 2>/dev/null; then
      die "原生工程依赖未安装或已过期（缺少 expo 插件模块）；先运行 pnpm install，再重试"
    fi
    die "expo prebuild 失败；日志：$prebuild_log"
  fi
  [ -f "$android_dir/app/build.gradle" ] || die "expo prebuild 未生成 android 工程"
  if [ ! -f "$android_dir/local.properties" ]; then
    printf 'sdk.dir=%s\n' "$sdk" >"$android_dir/local.properties"
  fi
  touch "$prebuild_stamp"
  log "原生工程已同步"
fi

# ---------- Metro（仅 debug） ----------

source "$root/scripts/lib/metro.sh"

# 依赖安装指纹：pnpm-lock.yaml 变化意味着 node_modules 中的包路径可能已整体更换，
# 旧 Metro 进程内存里缓存的包绝对路径会失效（例如 metro-runtime 升级后目录被删除）。
metro_lock_fingerprint() {
  local lock="$root/pnpm-lock.yaml"
  [ -f "$lock" ] || return 0
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$lock" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$lock" | awk '{print $1}'
  else
    cksum "$lock" | awk '{print $1 "-" $2}'
  fi
}

ensure_metro() {
  local status owner_pid owner_cwd fingerprint recorded
  status="$(curl -fsS --max-time 2 "http://127.0.0.1:$metro_port/status" 2>/dev/null || true)"
  if [ "$status" = "packager-status:running" ]; then
    command -v lsof >/dev/null 2>&1 || die "端口 $metro_port 已被占用，但未找到 lsof，无法校验 Metro 归属；请先停止占用进程"
    owner_pid="$(metro_listener_pid)"
    owner_cwd="$(process_cwd "$owner_pid")"
    if [ -n "$owner_pid" ] && same_dir "$owner_cwd" "$module_dir"; then
      fingerprint="$(metro_lock_fingerprint)"
      recorded="$(cat "$log_dir/metro.fingerprint" 2>/dev/null || true)"
      if [ -n "$recorded" ] && [ -n "$fingerprint" ] && [ "$recorded" != "$fingerprint" ]; then
        if [ "$start_metro" = 0 ]; then
          warn "依赖已变化（pnpm-lock.yaml 指纹不一致），但指定了 --no-metro；继续复用可能失效的 Metro（PID ${owner_pid}）"
        else
          log "依赖已变化（pnpm-lock.yaml 指纹不一致），重启 Metro（PID ${owner_pid}）..."
          stop_metro_listener "$owner_pid"
          start_metro
          return 0
        fi
      fi
      log "复用当前项目的 Metro：http://127.0.0.1:${metro_port}（PID ${owner_pid}）"
      metro_ready=1
      metro_owned=0
      return 0
    fi
    if [ "$start_metro" = 0 ]; then
      warn "端口 $metro_port 上运行的是另一个项目的 Metro（PID ${owner_pid:-unknown}，目录 ${owner_cwd:-unknown}）；--no-metro 下不会停止它，debug App 将加载该项目的 JS"
      return 0
    fi
    if [ -z "$owner_pid" ] || [ -z "$owner_cwd" ]; then
      die "无法确认端口 $metro_port 上 Metro 的归属（PID ${owner_pid:-unknown}，目录 ${owner_cwd:-unknown}）；请手动停止后重试"
    fi
    log "端口 ${metro_port} 上的 Metro 属于另一个项目：${owner_cwd}（PID ${owner_pid}），正在停止..."
    stop_metro_listener "$owner_pid"
    log "端口 $metro_port 已释放，改用当前项目的 Metro"
    start_metro
    return 0
  fi
  if [ -n "$(metro_listener_pid)" ]; then
    die "端口 $metro_port 被非 Metro 进程占用（PID $(metro_listener_pid)）；请先停止后重试"
  fi
  if [ "$start_metro" = 0 ]; then
    warn "Metro 未运行且指定了 --no-metro；debug App 将无法加载 JS"
    return 0
  fi
  start_metro
}

if [ "$mode" = "debug" ]; then
  ensure_metro
fi

# ---------- 构建 ----------

if [ "$do_build" = 1 ]; then
  if [ "$mode" = "release" ]; then
    build_task="build:android"
  else
    build_task="build:android:debug"
  fi
  build_log="$log_dir/build.log"
  log "构建 ${mode} APK（pnpm --filter @agentgo/mobile ${build_task}）..."
  if ! ( cd "$root" && pnpm --filter @agentgo/mobile "$build_task" ) 2>&1 | tee "$build_log"; then
    die "APK 构建失败；日志：$build_log"
  fi
  [ -f "$apk" ] || die "构建完成但未找到 APK：$apk"
fi

# ---------- 等待设备启动 ----------

wait_for_boot() {
  local target="$1" i=0 limit
  limit=$((timeout_ms / 1000))
  [ "$limit" -ge 1 ] || limit=1
  while [ "$i" -lt "$limit" ]; do
    if [ "$("$adb" -s "$target" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; then
      return 0
    fi
    sleep 1
    i=$((i + 1))
  done
  return 1
}

if [ -n "$emu_pid" ]; then
  log "等待模拟器启动完成..."
  if ! wait "$emu_pid"; then
    tail -n 40 "$emu_boot_log" >&2 || true
    die "模拟器启动失败；日志：$emu_boot_log"
  fi
  serial="$(adb_devices | awk 'NR > 1 && $2 == "device" && $1 ~ /^emulator-/ && !found { print $1; found = 1 }')"
  [ -n "$serial" ] || die "模拟器已启动但未出现在 adb devices 中"
fi
wait_for_boot "$serial" || die "设备 $serial 未在 ${timeout_ms}ms 内完成启动"
log "设备就绪：$serial"

# ---------- 端口转发 ----------

if [ "$mode" = "debug" ] && [ "$metro_ready" = 1 ]; then
  "$adb" -s "$serial" reverse "tcp:$metro_port" "tcp:$metro_port" >/dev/null 2>&1 ||
    warn "adb reverse Metro 端口失败；真机可能无法连接 Metro"
fi
"$adb" -s "$serial" reverse "tcp:$server_port" "tcp:$server_port" >/dev/null 2>&1 ||
  warn "adb reverse 服务端端口 $server_port 失败（真机可改用 LAN IP）"

# ---------- 安装并启动 ----------

# 真机上 pm clear 可能被系统权限拒绝；先卸载再重装以清空数据。
if [ "$clear_data" = 1 ]; then
  case "$serial" in
    emulator-*) ;;
    *)
      log "清理真机 $package_name 数据（卸载后重装）..."
      if "$adb" -s "$serial" shell pm path "$package_name" >/dev/null 2>&1; then
        uninstall_output="$("$adb" -s "$serial" uninstall "$package_name" 2>&1 || true)"
        case "$uninstall_output" in
          *Success*)
            log "已卸载 $package_name"
            data_cleared=1
            ;;
          *) warn "卸载 $package_name 失败：${uninstall_output:-unknown}" ;;
        esac
      else
        data_cleared=1
      fi
      ;;
  esac
fi

log "安装 $(basename "$apk") ..."
if ! install_output="$("$adb" -s "$serial" install -r "$apk" 2>&1)"; then
  printf '%s\n' "$install_output" >&2
  case "$install_output" in
    *INSTALL_FAILED_UPDATE_INCOMPATIBLE*)
      die "签名冲突；先执行：$adb -s $serial uninstall $package_name"
      ;;
    *) die "adb install 失败" ;;
  esac
fi

if [ "$clear_data" = 1 ]; then
  case "$serial" in
    emulator-*)
      log "清理 $package_name 的所有数据 ..."
      clear_output="$("$adb" -s "$serial" shell pm clear "$package_name" 2>&1 || true)"
      case "$clear_output" in
        *Success*)
          log "已清理 $package_name 数据"
          data_cleared=1
          ;;
        *) warn "清理 $package_name 数据失败：${clear_output:-unknown}" ;;
      esac
      ;;
  esac
fi

if [ "$mode" = "debug" ]; then
  # Android 17 (API 37) 通过局域网访问 Metro 需要该权限；adb reverse/loopback 可豁免。
  "$adb" -s "$serial" shell pm grant "$package_name" android.permission.ACCESS_LOCAL_NETWORK >/dev/null 2>&1 || true
fi
"$adb" -s "$serial" shell am force-stop "$package_name" >/dev/null 2>&1 || true
log "启动 $package_name ..."
"$adb" -s "$serial" shell am start -W -n "$main_activity" >/dev/null || warn "启动 App 失败"

# ---------- 汇总 ----------

case "$serial" in
  emulator-*) target_kind="模拟器" ;;
  *) target_kind="真机" ;;
esac

log "完成"
printf '  target: %s（%s）\n' "$serial" "$target_kind"
printf '  mode:   %s\n' "$mode"
printf '  apk:    %s\n' "$apk"
if [ "$clear_data" = 1 ]; then
  if [ "$data_cleared" = 1 ]; then
    printf '  data:   已清理（%s）\n' "$package_name"
  else
    printf '  data:   清理失败（%s，数据可能保留）\n' "$package_name"
  fi
else
  printf '  data:   保留\n'
fi
if [ "$check_server" = 0 ]; then
  printf '  server: 未检查（--no-server-check）\n'
elif [ "$server_ready" = 1 ]; then
  printf '  server: %s\n' "$server_url"
else
  printf '  server: 未就绪（先运行 ./deploy-server.sh）\n'
fi
if [ "$target_kind" = "模拟器" ]; then
  printf '  login:  http://10.0.2.2:%s（也可用 adb reverse 后的 127.0.0.1）\n' "$server_port"
else
  printf '  login:  http://127.0.0.1:%s（已 adb reverse）\n' "$server_port"
fi
if [ "$mode" = "debug" ]; then
  if [ "$metro_owned" = 1 ]; then
    printf '  metro:  http://127.0.0.1:%s（pid %s）\n' "$metro_port" "$metro_pid"
    printf '          log:  %s\n' "$metro_log"
    printf '          stop: kill %s\n' "$metro_pid"
  elif [ "$metro_ready" = 1 ]; then
    printf '  metro:  复用 http://127.0.0.1:%s\n' "$metro_port"
  else
    printf '  metro:  未运行（--no-metro）\n'
  fi
fi
if [ "$target_kind" = "模拟器" ]; then
  printf '  stop:   %s -s %s emu kill\n' "$adb" "$serial"
fi
