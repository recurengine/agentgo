#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$root"
source "$root/scripts/lib/ios-signing.sh"
script_start_epoch="$(date +%s)"
build_start_epoch=""
build_end_epoch=""
android_seconds=""
desktop_seconds=""
ios_seconds=""
standalone_seconds=""

default_server_url="http://127.0.0.1:10000"
server_url="${AGENTGO_BUILD_SERVER_URL:-$default_server_url}"
release_dir="$root/release"
build_info_path="$release_dir/build-info.json"

build_android=0
build_macos=0
build_windows=0
build_linux=0
build_ios=0
build_standalone=0
target_selected=0
android_requested=0
macos_requested=0
windows_requested=0
linux_requested=0
ios_requested=0
standalone_requested=0
deps_ready=0
android_tmp=""
ios_tmp=""
android_sdk=""
parallel_log_dir=""
desktop_staging_root=""
desktop_builder_tmp_root=""
desktop_slots_dir=""
desktop_jobs=4
build_failed=0

source "$root/scripts/lib/shell-common.sh"

# Electron 二进制默认走国内镜像，避免 GitHub Release 资产下载中断；
# 可用 ELECTRON_MIRROR 覆盖，设为空字符串则使用 electron-builder 官方默认源。
export ELECTRON_MIRROR="${ELECTRON_MIRROR-https://npmmirror.com/mirrors/electron/}"

format_duration() {
  local total="${1:-0}"
  if [ "$total" -ge 3600 ]; then
    printf '%dh %02dm %02ds' "$((total / 3600))" "$(((total % 3600) / 60))" "$((total % 60))"
  elif [ "$total" -ge 60 ]; then
    printf '%dm %02ds' "$((total / 60))" "$((total % 60))"
  else
    printf '%ds' "$total"
  fi
}

usage() {
  cat <<'EOF'
Usage: ./build-release.sh [options]

本地构建 Android APK、macOS dmg、Windows nsis、Linux AppImage/deb、iOS IPA
与独立 CLI standalone 包（内嵌 Node），注入构建元数据并生成 SHA-256。
本脚本只打包，不上传。

默认目标：
  macOS   Android + macOS + Windows + Linux + iOS + standalone
  Linux   Android + Linux + standalone
  其他    仅 Android

Options:
  --android                只构建 Android
  --macos                  只构建 macOS（仅 macOS）
  --windows                构建 Windows nsis 安装包
  --linux                  构建 Linux AppImage + deb
  --ios                    只构建 iOS IPA（仅 macOS）
  --standalone             构建独立 CLI standalone 包（仅 macOS/Linux 宿主）
  --all                    构建全部目标
  --server-url <url>       桌面端默认服务器（默认 http://127.0.0.1:10000）
  -h, --help               显示帮助

架构:
  桌面端默认同时产出 arm64 与 x64 安装包；standalone 默认同时产出宿主平台的
  arm64 与 x64 包。可分别用 AGENTGO_DESKTOP_ARCHS / AGENTGO_STANDALONE_ARCHS
  覆盖（逗号分隔，可选 arm64/x64，例如 AGENTGO_DESKTOP_ARCHS=arm64）。

宿主说明：
  Windows/Linux 桌面端可在 macOS 或 Linux 上由 electron-builder 交叉构建；
  Windows 签名在非 Windows 宿主可能依赖 Wine/证书，未配置时产物保持未签名。
  standalone 使用宿主平台的 Node 运行时与启动脚本，需在目标平台原生构建；
  同平台下默认同时打包 arm64 与 x64 的 Node 运行时。

环境变量:
  AGENTGO_BUILD_SERVER_URL     等价 --server-url
  AGENTGO_DESKTOP_ARCHS        桌面端架构列表（默认 arm64,x64）
  AGENTGO_DESKTOP_JOBS         桌面端同时打包的平台-架构任务数（默认 4）
  AGENTGO_STANDALONE_ARCHS     standalone 架构列表（默认 arm64,x64）
  ELECTRON_MIRROR              Electron 二进制下载源
                               （默认 https://npmmirror.com/mirrors/electron/；设为空使用官方源）
  ANDROID_HOME / ANDROID_SDK_ROOT   本机 Android SDK
  AGENTGO_IOS_TEAM_ID          iOS Team ID（必填）
  AGENTGO_IOS_CONFIGURATION    iOS Xcode 构建配置（默认 Release；可选 Release/Debug）
  AGENTGO_IOS_PROVISIONING_PROFILE  iOS 描述文件名（默认 agentgo-dev）
  AGENTGO_IOS_SHARE_PROVISIONING_PROFILE  分享扩展描述文件名（默认 agentgo-share-dev）
  AGENTGO_IOS_SIGNING_IDENTITY iOS 签名身份（默认 Apple Development）
  AGENTGO_IOS_EXPORT_METHOD    IPA 导出方法（默认 development）

产物:
  release/android/*.apk、release/desktop/*.{dmg,zip,exe,AppImage,deb}、
  release/ios/*.ipa、release/standalone/*.tar.gz、
  release/desktop/release-manifest.json、release/build-info.json、
  release/SHA256SUMS、release/assets.txt

示例:
  ./build-release.sh
  ./build-release.sh --android
  ./build-release.sh --windows --linux
  ./build-release.sh --standalone
  ./build-release.sh --ios
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --android)
      android_requested=1
      target_selected=1
      ;;
    --macos)
      macos_requested=1
      target_selected=1
      ;;
    --windows)
      windows_requested=1
      target_selected=1
      ;;
    --linux)
      linux_requested=1
      target_selected=1
      ;;
    --ios)
      ios_requested=1
      target_selected=1
      ;;
    --standalone)
      standalone_requested=1
      target_selected=1
      ;;
    --all)
      android_requested=1
      macos_requested=1
      windows_requested=1
      linux_requested=1
      ios_requested=1
      standalone_requested=1
      target_selected=1
      ;;
    --server-url)
      [ $# -ge 2 ] || die "--server-url 需要值"
      server_url="$2"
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

desktop_archs="${AGENTGO_DESKTOP_ARCHS:-arm64,x64}"
desktop_arch_list=()
for arch in $(printf '%s' "$desktop_archs" | tr ',' ' '); do
  case "$arch" in
    arm64 | x64) ;;
    *) die "不支持的桌面端架构：${arch}（可选 arm64/x64，逗号分隔）" ;;
  esac
  duplicate=0
  for existing in "${desktop_arch_list[@]:-}"; do
    [ "$existing" = "$arch" ] && duplicate=1
  done
  [ "$duplicate" = 0 ] && desktop_arch_list+=("$arch")
done
[ "${#desktop_arch_list[@]}" -gt 0 ] || die "AGENTGO_DESKTOP_ARCHS 不能为空"

standalone_archs="${AGENTGO_STANDALONE_ARCHS:-arm64,x64}"
standalone_arch_list=()
for arch in $(printf '%s' "$standalone_archs" | tr ',' ' '); do
  case "$arch" in
    arm64 | x64) ;;
    *) die "不支持的 standalone 架构：${arch}（可选 arm64/x64，逗号分隔）" ;;
  esac
  duplicate=0
  for existing in "${standalone_arch_list[@]:-}"; do
    [ "$existing" = "$arch" ] && duplicate=1
  done
  [ "$duplicate" = 0 ] && standalone_arch_list+=("$arch")
done
[ "${#standalone_arch_list[@]}" -gt 0 ] || die "AGENTGO_STANDALONE_ARCHS 不能为空"

desktop_jobs="${AGENTGO_DESKTOP_JOBS:-4}"
case "$desktop_jobs" in
  '' | *[!0-9]*) die "AGENTGO_DESKTOP_JOBS 必须是正整数：${desktop_jobs}" ;;
esac
[ "$desktop_jobs" -ge 1 ] || die "AGENTGO_DESKTOP_JOBS 必须是正整数：${desktop_jobs}"

host_os="$(uname -s)"
if [ "$target_selected" = 1 ]; then
  build_android="$android_requested"
  build_macos="$macos_requested"
  build_windows="$windows_requested"
  build_linux="$linux_requested"
  build_ios="$ios_requested"
  build_standalone="$standalone_requested"
else
  case "$host_os" in
    Darwin)
      build_android=1
      build_macos=1
      build_windows=1
      build_linux=1
      build_ios=1
      build_standalone=1
      ;;
    Linux)
      build_android=1
      build_linux=1
      build_standalone=1
      warn "Linux 环境默认构建 Android + Linux 桌面端 + standalone；macOS/iOS 需在 macOS 上运行"
      ;;
    *)
      build_android=1
      warn "当前环境默认只构建 Android；桌面端/IOS/standalone 请使用支持的宿主"
      ;;
  esac
fi

if [ "$build_macos" = 1 ] && [ "$host_os" != "Darwin" ]; then
  die "macOS 安装包只能在 macOS 上构建（electron-builder 签名/打包依赖 macOS）"
fi

if [ "$build_ios" = 1 ] && [ "$host_os" != "Darwin" ]; then
  die "iOS 发布包只能在 macOS 上构建（需要 Xcode 与本地签名材料）"
fi

if [ "$build_windows" = 1 ] || [ "$build_linux" = 1 ] || [ "$build_standalone" = 1 ]; then
  case "$host_os" in
    Darwin|Linux) ;;
    *) die "桌面端与 standalone 仅支持在 macOS/Linux 宿主构建（当前 ${host_os}）" ;;
  esac
fi

command -v node >/dev/null 2>&1 || die "需要 Node.js >= 24"
command -v pnpm >/dev/null 2>&1 || die "需要 pnpm"
command -v git >/dev/null 2>&1 || die "需要 git"

node_major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$node_major" -ge 24 ] || die "需要 Node.js >= 24（当前 $(node --version)）"

server_url="${server_url%/}"
node - "$server_url" <<'NODE' || die "服务器地址必须是合法的 http(s) URL 且不含空白/查询参数/片段/凭据：$server_url"
const raw = process.argv[2] ?? '';
if (!/^https?:\/\/[^\s/]/i.test(raw) || /\s|[?#]/.test(raw)) process.exit(1);
let url;
try {
  url = new URL(raw);
} catch {
  process.exit(1);
}
if (!/^https?:$/.test(url.protocol)) process.exit(1);
if (url.hostname.length === 0) process.exit(1);
if (url.username.length > 0 || url.password.length > 0) process.exit(1);
NODE

root_version="$(node -e "const fs=require('fs');process.stdout.write(String(JSON.parse(fs.readFileSync('package.json','utf8')).version))")"
desktop_version="$(node -e "const fs=require('fs');process.stdout.write(String(JSON.parse(fs.readFileSync('apps/desktop/package.json','utf8')).version))")"
mobile_version="$(node -e "const fs=require('fs');process.stdout.write(String(JSON.parse(fs.readFileSync('apps/mobile/app.json','utf8')).expo.version))")"
if [ "$root_version" != "$desktop_version" ] || [ "$root_version" != "$mobile_version" ]; then
  die "版本不一致：package.json=$root_version desktop=$desktop_version mobile=$mobile_version"
fi
[ -n "$root_version" ] || die "无法读取根 package.json 版本"
native_version_code="$(node - "$root_version" <<'NODE'
const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)/.exec(process.argv[2] ?? '')
if (!match) process.exit(1)
const major = Number(match[1])
const minor = Number(match[2])
const patch = Number(match[3])
if (minor > 999 || patch > 999 || major > 2000) process.exit(1)
process.stdout.write(String(major * 1_000_000 + minor * 1_000 + patch))
NODE
)" || die "版本号必须是 x.y.z 语义版本且各段在原生版本码范围内：$root_version"

ios_bundle_id="$(node -e "const c=JSON.parse(require('fs').readFileSync('apps/mobile/app.json','utf8')).expo;process.stdout.write(String(c.ios?.bundleIdentifier ?? ''))")"
ios_apple_team_id="$(node -e "const c=JSON.parse(require('fs').readFileSync('apps/mobile/app.json','utf8')).expo;process.stdout.write(String(c.ios?.appleTeamId ?? ''))")"
ios_team_id="${AGENTGO_IOS_TEAM_ID:-$ios_apple_team_id}"
ios_profile_name="${AGENTGO_IOS_PROVISIONING_PROFILE:-agentgo-dev}"
ios_share_profile_name="${AGENTGO_IOS_SHARE_PROVISIONING_PROFILE:-agentgo-share-dev}"
ios_signing_identity="${AGENTGO_IOS_SIGNING_IDENTITY:-Apple Development}"
ios_export_method="${AGENTGO_IOS_EXPORT_METHOD:-development}"
ios_configuration="${AGENTGO_IOS_CONFIGURATION:-Release}"
if [ "$build_ios" = 1 ]; then
  [ -n "$ios_bundle_id" ] || die "app.json 缺少 expo.ios.bundleIdentifier"
  [ -n "$ios_team_id" ] || die "未配置 iOS Team ID：设置 AGENTGO_IOS_TEAM_ID"
  case "$ios_configuration" in
    Debug|Release) ;;
    *) die "不支持的 iOS 构建配置：${ios_configuration}（可选 Release/Debug）" ;;
  esac
fi

# 发布产物必须对应已提交的 protobuf 生成代码（在固定版本 Docker 环境中校验）。
log "校验 protobuf 生成代码"
"$root/scripts/generate-proto.sh" --check

mkdir -p "$release_dir"
build_info_shell="$(node "$root/scripts/build-info.mjs" --out "$build_info_path" --shell)" \
  || die "计算构建元数据失败"
eval "$build_info_shell"

export AGENTGO_BUILD_INFO_JSON
export AGENTGO_BUILD_SCHEMA_VERSION
export AGENTGO_BUILD_VERSION
export AGENTGO_BUILD_COMMIT
export AGENTGO_BUILD_COMMIT_SHORT
export AGENTGO_BUILD_BRANCH
export AGENTGO_BUILD_TIME
export AGENTGO_BUILD_DIRTY
export AGENTGO_RELEASE_TAG
export AGENTGO_ANDROID_ARTIFACT_NAME
export AGENTGO_ARTIFACT_STEM
export AGENTGO_DESKTOP_ARTIFACT_TEMPLATE
export AGENTGO_CLI_VERSION="$AGENTGO_BUILD_VERSION"
export EXPO_PUBLIC_AGENTGO_BUILD_INFO_JSON="$AGENTGO_BUILD_INFO_JSON"
export AGENTGO_DESKTOP_SERVER_URL="$server_url"
export AGENTGO_DESKTOP_VERSION="$AGENTGO_BUILD_VERSION"

apk_path="$release_dir/android/$AGENTGO_ANDROID_ARTIFACT_NAME"
ipa_path="$release_dir/ios/$AGENTGO_IOS_ARTIFACT_NAME"
standalone_tars=()
if [ "$build_standalone" = 1 ]; then
  case "$host_os" in
    Darwin) host_platform="darwin" ;;
    Linux) host_platform="linux" ;;
    *) die "standalone 仅支持在 macOS/Linux 宿主构建（当前 ${host_os}）" ;;
  esac
  for arch in "${standalone_arch_list[@]}"; do
    standalone_tars+=("$release_dir/standalone/${AGENTGO_ARTIFACT_STEM}-${host_platform}-${arch}-standalone.tar.gz")
  done
fi
asset_paths=()

log "版本 ${AGENTGO_BUILD_VERSION}，Git ${AGENTGO_BUILD_BRANCH} @ ${AGENTGO_BUILD_COMMIT_SHORT}"
if [ "$AGENTGO_BUILD_DIRTY" = "true" ]; then
  log "构建时间 ${AGENTGO_BUILD_TIME}（工作区有未提交修改）"
else
  log "构建时间 ${AGENTGO_BUILD_TIME}"
fi
log "桌面端默认服务器 $server_url"

ensure_deps() {
  if [ "$deps_ready" = 0 ]; then
    log "pnpm install --frozen-lockfile"
    pnpm install --frozen-lockfile
    deps_ready=1
  fi
}

cleanup() {
  if [ -n "${android_tmp:-}" ] && [ -d "$android_tmp" ]; then
    rm -rf "$android_tmp"
  fi
  if [ -n "${ios_tmp:-}" ] && [ -d "$ios_tmp" ]; then
    rm -rf "$ios_tmp"
  fi
  # electron-builder 的临时签名钥匙串与证书文件（APP_BUILDER_TMP_DIR）含敏感材料，无论成功失败都清理。
  if [ -n "${desktop_builder_tmp_root:-}" ] && [ -d "$desktop_builder_tmp_root" ]; then
    rm -rf "$desktop_builder_tmp_root"
  fi
  if [ "$build_failed" = 0 ]; then
    if [ -n "${parallel_log_dir:-}" ] && [ -d "$parallel_log_dir" ]; then
      rm -rf "$parallel_log_dir"
    fi
    if [ -n "${desktop_staging_root:-}" ] && [ -d "$desktop_staging_root" ]; then
      rm -rf "$desktop_staging_root"
    fi
  else
    if [ -n "${parallel_log_dir:-}" ] && [ -d "$parallel_log_dir" ]; then
      printf '==> 构建失败，已保留各任务日志：%s\n' "$parallel_log_dir" >&2
    fi
    if [ -n "${desktop_staging_root:-}" ] && [ -d "$desktop_staging_root" ]; then
      printf '==> 构建失败，已保留未完成的桌面端产物：%s\n' "$desktop_staging_root" >&2
    fi
  fi
}
trap cleanup EXIT

find_android_sdk() {
  local sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
  if [ -z "$sdk" ]; then
    for candidate in "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
      if [ -d "$candidate" ]; then
        sdk="$candidate"
        break
      fi
    done
  fi
  [ -n "$sdk" ] || die "未找到 Android SDK；设置 ANDROID_HOME/ANDROID_SDK_ROOT 或使用 Docker"
  printf '%s\n' "$sdk"
}

prepare_android_local() {
  android_sdk="$(find_android_sdk)"
  local component
  for component in "platforms/android-37.0" "build-tools/37.0.0" "ndk/27.1.12297006" "cmake/3.22.1"; do
    [ -d "$android_sdk/$component" ] || die "Android SDK 缺少 ${component}（${android_sdk}）；请用 sdkmanager 安装或改用 Docker"
  done
  local java_spec java_major
  java_spec="$(java -XshowSettings:properties -version 2>&1 | awk -F'= ' '/java.specification.version/ {print $2; exit}')" \
    || die "需要 JDK >= 17"
  [ -n "$java_spec" ] || die "需要 JDK >= 17"
  case "$java_spec" in
    1.*) java_major="${java_spec#1.}" ;;
    *) java_major="$java_spec" ;;
  esac
  [ "$java_major" -ge 17 ] 2>/dev/null || die "需要 JDK >= 17（当前 ${java_spec}）"
}

resolve_android_signing() {
  android_signing="debug"
  local keystore="${AGENTGO_ANDROID_KEYSTORE_FILE:-}"
  if [ -z "$keystore" ]; then
    for var in AGENTGO_ANDROID_KEYSTORE_PASSWORD AGENTGO_ANDROID_KEY_ALIAS AGENTGO_ANDROID_KEY_PASSWORD; do
      if [ -n "${!var:-}" ]; then
        die "已设置 $var 但缺少 AGENTGO_ANDROID_KEYSTORE_FILE"
      fi
    done
    return 0
  fi
  case "$keystore" in
    /*) ;;
    *) die "AGENTGO_ANDROID_KEYSTORE_FILE 必须是绝对路径：$keystore" ;;
  esac
  [ -f "$keystore" ] || die "Android 发布 keystore 不存在：$keystore"
  for var in AGENTGO_ANDROID_KEYSTORE_PASSWORD AGENTGO_ANDROID_KEY_ALIAS AGENTGO_ANDROID_KEY_PASSWORD; do
    [ -n "${!var:-}" ] || die "缺少 Android 发布签名环境变量 $var"
  done
  android_signing="release"
}

build_android_local() {
  ensure_deps
  resolve_android_signing
  if [ "$android_signing" = "release" ]; then
    log "Android release 签名：alias ${AGENTGO_ANDROID_KEY_ALIAS}（${AGENTGO_ANDROID_KEYSTORE_FILE}）"
  else
    warn "未设置 AGENTGO_ANDROID_KEYSTORE_FILE：release APK 将使用 debug keystore 签名（仅限内部分发）"
  fi
  [ -n "${android_sdk:-}" ] || prepare_android_local
  local sdk="$android_sdk"
  log "本机 Android SDK 构建（${sdk}）"
  android_tmp="$(mktemp -d "${TMPDIR:-/tmp}/agentgo-android.XXXXXX")"
  trap 'rm -rf "$android_tmp"' EXIT
  (
    cd apps/mobile
    export ANDROID_HOME="$sdk"
    export ANDROID_SDK_ROOT="$sdk"
    export TMPDIR="$android_tmp"
    export CI=1
    export EXPO_NO_TELEMETRY=1
    export EXPO_NO_GIT_STATUS=1
    export AGENTGO_NATIVE_VERSION_CODE="$native_version_code"
    rm -rf android
    ./node_modules/.bin/expo prebuild --platform android --no-install
    printf 'sdk.dir=%s\n' "$sdk" > android/local.properties
    node --input-type=commonjs - <<'NODE'
const fs = require('fs');
const gradlePath = 'android/app/build.gradle';
let gradle = fs.readFileSync(gradlePath, 'utf8');
gradle = gradle
  .replace(/versionCode\s+\d+/, 'versionCode ' + process.env.AGENTGO_NATIVE_VERSION_CODE)
  .replace(/versionName\s+"[^"]*"/, 'versionName "' + process.env.AGENTGO_BUILD_VERSION + '"');
fs.writeFileSync(gradlePath, gradle);
const path = 'android/gradle.properties';
let text = fs.readFileSync(path, 'utf8');
text = text.replace(
  /^org\.gradle\.jvmargs=.*$/m,
  'org.gradle.jvmargs=-Xmx4g -XX:MaxMetaspaceSize=1g',
);
if (!/^org\.gradle\.caching=/m.test(text)) {
  text += `${text.endsWith('\n') ? '' : '\n'}org.gradle.caching=true\n`;
}
fs.writeFileSync(path, text);
NODE
    cd android
    ./gradlew --no-daemon --build-cache assembleRelease
  ) || die "本机 Android 构建失败"
  mkdir -p "$release_dir/android"
  cp apps/mobile/android/app/build/outputs/apk/release/app-release.apk "$apk_path" \
    || die "未找到 APK 输出"
}

acquire_desktop_slot() {
  local slot
  while :; do
    for slot in $(seq 1 "$desktop_jobs"); do
      if mkdir "$desktop_slots_dir/$slot" 2>/dev/null; then
        desktop_slot="$slot"
        return 0
      fi
    done
    sleep 0.5
  done
}

release_desktop_slot() {
  if [ -n "${desktop_slot:-}" ]; then
    rmdir "$desktop_slots_dir/$desktop_slot" 2>/dev/null || true
    desktop_slot=""
  fi
}

build_desktop_target() {
  local platform="$1" arch="$2"
  local staging="$desktop_staging_root/$platform-$arch"
  # electron-builder 会在 APP_BUILDER_TMP_DIR（默认 TMPDIR）下创建以项目目录哈希命名的临时钥匙串；
  # 并发构建 macOS arm64/x64 时项目目录相同，会互相冲突（A keychain with the same name already exists），
  # 因此每个任务使用独立目录。
  local builder_tmp="$desktop_builder_tmp_root/$platform-$arch"
  local label=""
  local builder_args=()
  case "$platform" in
    mac)
      builder_args+=(--mac dmg zip)
      # Only the macOS job should receive electron-builder's generic signing variables.
      if [ -n "${AGENTGO_MAC_CSC_LINK:-}" ]; then
        export CSC_LINK="$AGENTGO_MAC_CSC_LINK"
        export CSC_KEY_PASSWORD="${AGENTGO_MAC_CSC_PASSWORD:?Missing macOS signing password}"
        export APPLE_API_KEY="${AGENTGO_MAC_API_KEY:?Missing App Store Connect API key}"
        export APPLE_API_KEY_ID="${AGENTGO_MAC_API_KEY_ID:?Missing API key ID}"
        export APPLE_API_ISSUER="${AGENTGO_MAC_API_ISSUER:?Missing API issuer}"
        unset APPLE_ID APPLE_APP_SPECIFIC_PASSWORD
        # Clear the local timestamp override so codesign uses Apple's default server.
        builder_args+=(--config.mac.timestamp= --config.forceCodeSigning=true)
      fi
      label="macOS"
      ;;
    win)
      builder_args+=(--win nsis)
      label="Windows"
      ;;
    linux)
      builder_args+=(--linux AppImage deb)
      label="Linux"
      ;;
    *) die "未知桌面端平台：$platform" ;;
  esac
  builder_args+=("--$arch")

  acquire_desktop_slot
  local status=0
  rm -rf "$staging" "$builder_tmp"
  mkdir -p "$staging" "$builder_tmp" || status=1
  if [ "$status" -eq 0 ]; then
    log "electron-builder 打包桌面端：${label} ${arch}（输出 ${staging}）"
    AGENTGO_DESKTOP_VERSION="$AGENTGO_BUILD_VERSION" \
      APP_BUILDER_TMP_DIR="$builder_tmp" \
      pnpm --filter @agentgo/desktop exec electron-builder --config electron-builder.yml \
        --publish never \
        --config.artifactName="$AGENTGO_DESKTOP_ARTIFACT_TEMPLATE" \
        --config.directories.output="$staging" \
        "${builder_args[@]}" || status=$?
  fi
  release_desktop_slot
  if [ "$status" -ne 0 ]; then
    log "桌面端打包失败：${label} ${arch}"
  fi
  return "$status"
}

finalize_desktop_outputs() {
  local staging item
  mkdir -p "$release_dir/desktop"
  for staging in "$desktop_staging_root"/*; do
    [ -d "$staging" ] || continue
    for item in "$staging"/*; do
      [ -e "$item" ] || continue
      mv "$item" "$release_dir/desktop/" || die "合并桌面端产物失败：$item"
    done
  done
  rm -rf "$desktop_staging_root"
  if [ "$build_linux" = 1 ]; then
    local old_artifact new_artifact
    for old_artifact in "$release_dir/desktop"/*-linux-x86_64.AppImage; do
      [ -f "$old_artifact" ] || continue
      new_artifact="${old_artifact%-linux-x86_64.AppImage}-linux-x64.AppImage"
      mv "$old_artifact" "$new_artifact" || die "重命名 Linux x64 AppImage 失败"
    done
    for old_artifact in "$release_dir/desktop"/*-linux-amd64.deb; do
      [ -f "$old_artifact" ] || continue
      new_artifact="${old_artifact%-linux-amd64.deb}-linux-x64.deb"
      mv "$old_artifact" "$new_artifact" || die "重命名 Linux x64 deb 失败"
    done
  fi
  AGENTGO_DESKTOP_VERSION="$AGENTGO_BUILD_VERSION" pnpm release:manifest "$release_dir/desktop" \
    || die "写入桌面端产物清单失败"
  pnpm release:verify "$release_dir/desktop" || die "桌面端产物校验失败"
}

build_standalone_job() {
  local standalone_arch
  for standalone_arch in "${standalone_arch_list[@]}"; do
    log "打包独立 CLI（含 Node 运行时，${host_platform}-${standalone_arch}）"
    AGENTGO_STANDALONE_ARCH="$standalone_arch" \
      AGENTGO_CLI_VERSION="$AGENTGO_BUILD_VERSION" pnpm package:standalone \
      || die "standalone ${standalone_arch} 打包失败"
  done
}

prepare_ios_local() {
  command -v xcodebuild >/dev/null 2>&1 || die "需要 Xcode（未找到 xcodebuild）"
  xcodebuild -version >/dev/null 2>&1 || die "xcodebuild 不可用；请安装 Xcode 并执行 xcode-select --switch"
  command -v pod >/dev/null 2>&1 || die "需要 CocoaPods（未找到 pod）"
  [ -n "$ios_bundle_id" ] || die "app.json 缺少 expo.ios.bundleIdentifier"
  [ -n "$ios_team_id" ] || die "未配置 iOS Team ID：设置 AGENTGO_IOS_TEAM_ID"

  local profile_path app_id profile_team
  profile_path="$(find_ios_signing_profile "$ios_profile_name")" \
    || die "未找到描述文件 ${ios_profile_name}；请安装到 ~/Library/MobileDevice/Provisioning Profiles 或用 AGENTGO_IOS_PROVISIONING_PROFILE 指定名称"
  find_ios_signing_profile "$ios_share_profile_name" >/dev/null || die "未找到分享扩展描述文件 $ios_share_profile_name"
  app_id="$(security cms -D -i "$profile_path" 2>/dev/null | plutil -extract Entitlements.application-identifier raw - 2>/dev/null || true)"
  case "$app_id" in
    *".$ios_bundle_id") ;;
    *) die "描述文件 ${ios_profile_name} 的 application-identifier（${app_id:-未知}）与 bundle id ${ios_bundle_id} 不匹配" ;;
  esac
  profile_team="${app_id%%.*}"
  [ -z "$profile_team" ] || [ "$profile_team" = "$ios_team_id" ] \
    || die "描述文件 ${ios_profile_name} 属于 Team ${profile_team}，与 ${ios_team_id} 不一致"
  local identities
  identities="$(security find-identity -v -p codesigning 2>/dev/null || true)"
  case "$identities" in
    *"$ios_signing_identity"*) ;;
    *) die "钥匙串中找不到签名身份 ${ios_signing_identity}；请导入证书 .p12 或设置 AGENTGO_IOS_SIGNING_IDENTITY" ;;
  esac
}

ios_native_fingerprint() {
  {
    shasum -a 256 \
      "$root/apps/mobile/app.json" \
      "$root/apps/mobile/package.json" \
      "$root/pnpm-lock.yaml"
    find "$root/apps/mobile/plugins" "$root/apps/mobile/modules" "$root/apps/mobile/assets" \
      -type f ! -path '*/node_modules/*' ! -path '*/build/*' ! -path '*/.cxx/*' \
      ! -path '*/.gradle/*' ! -path '*/Pods/*' ! -path '*/.expo/*' -print |
      LC_ALL=C sort | while IFS= read -r file; do shasum -a 256 "$file"; done
  } | shasum -a 256 | awk '{print $1}'
}

build_ios_local() {
  ensure_deps
  log "iOS ${ios_configuration} 归档（Team ${ios_team_id}，描述文件 ${ios_profile_name}，导出 ${ios_export_method}）"
  ios_tmp="$(mktemp -d "${TMPDIR:-/tmp}/agentgo-ios.XXXXXX")"
  trap 'rm -rf "$ios_tmp"' EXIT
  local ios_project="$root/apps/mobile/ios"
  local fingerprint_file="$ios_project/.agentgo-native-fingerprint"
  local native_fingerprint
  native_fingerprint="$(ios_native_fingerprint)" || die "计算 iOS 原生工程指纹失败"
  if [ -d "$ios_project/agentgo.xcworkspace" ] && [ -d "$ios_project/Pods" ] &&
    [ -f "$fingerprint_file" ] && [ "$(cat "$fingerprint_file")" = "$native_fingerprint" ]; then
    log "iOS 原生工程未变化，跳过 prebuild 与 pod install"
  else
    log "iOS 原生工程生成（prebuild + pod install）"
    (
      cd apps/mobile
      export CI=1
      export EXPO_NO_TELEMETRY=1
      export EXPO_NO_GIT_STATUS=1
      ./node_modules/.bin/expo prebuild --platform ios --clean --no-install &&
        ( cd ios && pod install )
    ) || die "iOS 原生工程准备失败"
    printf '%s\n' "$native_fingerprint" > "$fingerprint_file"
  fi

  local archive_path="$ios_tmp/agentgo.xcarchive"
  local export_dir="$ios_tmp/export"
  local options_plist="$ios_tmp/ExportOptions.plist"
  local exported_ipa
  cat > "$options_plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key>
	<string>${ios_export_method}</string>
	<key>teamID</key>
	<string>${ios_team_id}</string>
	<key>signingStyle</key>
	<string>manual</string>
	<key>signingCertificate</key>
	<string>${ios_signing_identity}</string>
	<key>provisioningProfiles</key>
	<dict>
		<key>${ios_bundle_id}</key>
		<string>${ios_profile_name}</string>
		<key>${ios_bundle_id}.ShareExtension</key>
		<string>${ios_share_profile_name}</string>
	</dict>
	<key>stripSwiftSymbols</key>
	<true/>
	<key>compileBitcode</key>
	<false/>
</dict>
</plist>
PLIST
  plutil -lint "$options_plist" >/dev/null || die "生成 ExportOptions.plist 失败"
  (
    cd apps/mobile/ios
    export CI=1
    export EXPO_NO_TELEMETRY=1
    export EXPO_NO_GIT_STATUS=1
    xcodebuild -workspace agentgo.xcworkspace -scheme agentgo -configuration "$ios_configuration" \
      -destination 'generic/platform=iOS' \
      -archivePath "$archive_path" \
      -derivedDataPath "$ios_tmp/DerivedData" \
      DEVELOPMENT_TEAM="$ios_team_id" \
      MARKETING_VERSION="$AGENTGO_BUILD_VERSION" \
      CURRENT_PROJECT_VERSION="$native_version_code" \
      CODE_SIGN_STYLE=Manual \
      CODE_SIGN_IDENTITY="$ios_signing_identity" \
      AGENTGO_APP_PROFILE="$ios_profile_name" \
      AGENTGO_SHARE_PROFILE="$ios_share_profile_name" \
      archive &&
      xcodebuild -exportArchive -archivePath "$archive_path" -exportPath "$export_dir" -exportOptionsPlist "$options_plist"
  ) || die "iOS 归档/导出失败"
  exported_ipa="$(find "$export_dir" -maxdepth 1 -name '*.ipa' -print -quit)"
  [ -n "$exported_ipa" ] || die "未找到导出的 IPA"
  mkdir -p "$release_dir/ios"
  cp "$exported_ipa" "$release_dir/ios/$AGENTGO_IOS_ARTIFACT_NAME"
}

if [ "$build_android" = 1 ]; then
  prepare_android_local
fi
if [ "$build_ios" = 1 ]; then
  prepare_ios_local
fi
ensure_deps

desktop_selected=0
if [ "$build_macos" = 1 ] || [ "$build_windows" = 1 ] || [ "$build_linux" = 1 ]; then
  desktop_selected=1
fi

if [ "$build_android" = 1 ]; then
  mkdir -p "$release_dir/android"
  rm -f "$release_dir/android/"*.apk
fi
if [ "$desktop_selected" = 1 ]; then
  log "清理旧桌面产物"
  mkdir -p "$release_dir/desktop"
  rm -rf "$release_dir/desktop"/.staging "$release_dir/desktop"/.builder-tmp
  if [ "$build_macos" = 1 ]; then
    rm -rf "$release_dir/desktop"/mac "$release_dir/desktop"/mac-*
    rm -f "$release_dir/desktop"/*.dmg "$release_dir/desktop"/*.zip \
      "$release_dir/desktop"/*.dmg.blockmap "$release_dir/desktop"/*.zip.blockmap \
      "$release_dir/desktop"/latest-mac.yml
  fi
  if [ "$build_windows" = 1 ]; then
    rm -rf "$release_dir/desktop"/win-unpacked "$release_dir/desktop"/win-*
    rm -f "$release_dir/desktop"/*.exe "$release_dir/desktop"/*.exe.blockmap \
      "$release_dir/desktop"/latest.yml
  fi
  if [ "$build_linux" = 1 ]; then
    rm -rf "$release_dir/desktop"/linux-unpacked "$release_dir/desktop"/linux-*
    rm -f "$release_dir/desktop"/*.AppImage "$release_dir/desktop"/*.deb \
      "$release_dir/desktop"/latest-linux.yml
  fi
fi
if [ "$build_ios" = 1 ]; then
  log "清理旧 iOS 产物"
  mkdir -p "$release_dir/ios"
  rm -f "$release_dir/ios/"*.ipa
fi
if [ "$build_standalone" = 1 ]; then
  log "清理旧 standalone 产物"
  mkdir -p "$release_dir/standalone"
  rm -rf "$release_dir/standalone/agentgo"
  for standalone_tar_path in "${standalone_tars[@]}"; do
    rm -f "$standalone_tar_path"
  done
fi

if [ "$desktop_selected" = 1 ] || [ "$build_standalone" = 1 ]; then
  log "构建工作区（CLI 与 Daemon seed）"
  pnpm build || die "工作区构建失败"
  if [ "$desktop_selected" = 1 ]; then
    log "准备桌面端随包 CLI"
    pnpm package:desktop || die "桌面端 CLI 资源准备失败"
  fi
fi

parallel_log_dir="$(mktemp -d "${TMPDIR:-/tmp}/agentgo-release.XXXXXX")"
desktop_staging_root="$release_dir/desktop/.staging"
desktop_builder_tmp_root="$release_dir/desktop/.builder-tmp"
desktop_slots_dir="$parallel_log_dir/desktop-slots"
job_names=()
job_pids=()
build_start_epoch="$(date +%s)"

start_job() {
  local name="$1"
  local label="$2"
  shift 2
  local log="$parallel_log_dir/$name.log"
  local seconds="$parallel_log_dir/$name.seconds"
  (
    job_start="$(date +%s)"
    if "$@"; then job_status=0; else job_status=$?; fi
    printf '%s\n' "$(( $(date +%s) - job_start ))" > "$seconds"
    exit "$job_status"
  ) 2>&1 | tee "$log" | awk -v prefix="[$label] " '{ print prefix $0; fflush(); }' &
  job_names+=("$name")
  job_pids+=("$!")
}

wait_index=0
failed=0
wait_pending_jobs() {
  local name status
  while [ "$wait_index" -lt "${#job_names[@]}" ]; do
    name="${job_names[$wait_index]}"
    if wait "${job_pids[$wait_index]}"; then status=0; else status=$?; fi
    if [ "$status" -ne 0 ]; then
      printf '\n[%s] 构建失败，日志末尾：\n' "$name" >&2
      tail -n 80 "$parallel_log_dir/$name.log" >&2 || true
      failed=1
      build_failed=1
    fi
    wait_index=$((wait_index + 1))
  done
}

if [ "$build_android" = 1 ]; then
  start_job android Android build_android_local
fi
if [ "$build_ios" = 1 ]; then
  start_job ios iOS build_ios_local
fi
if [ "$build_standalone" = 1 ]; then
  start_job standalone CLI build_standalone_job
fi
wait_pending_jobs
[ "$failed" = 0 ] || die "发布构建失败"

# 桌面端打包是压缩/签名密集型任务，等 Android/iOS 的原生编译结束后再开始，
# 避免同时跑满 CPU 把两边都拖慢。
if [ "$desktop_selected" = 1 ]; then
  mkdir -p "$desktop_slots_dir"
  desktop_started_epoch="$(date +%s)"
  if [ "$build_macos" = 1 ]; then
    for arch in "${desktop_arch_list[@]}"; do
      start_job "desktop-mac-$arch" "桌面端 macOS $arch" build_desktop_target mac "$arch"
    done
  fi
  if [ "$build_windows" = 1 ]; then
    for arch in "${desktop_arch_list[@]}"; do
      start_job "desktop-win-$arch" "桌面端 Windows $arch" build_desktop_target win "$arch"
    done
  fi
  if [ "$build_linux" = 1 ]; then
    for arch in "${desktop_arch_list[@]}"; do
      start_job "desktop-linux-$arch" "桌面端 Linux $arch" build_desktop_target linux "$arch"
    done
  fi
fi
wait_pending_jobs
build_end_epoch="$(date +%s)"
[ -f "$parallel_log_dir/android.seconds" ] && android_seconds="$(cat "$parallel_log_dir/android.seconds")"
[ -f "$parallel_log_dir/ios.seconds" ] && ios_seconds="$(cat "$parallel_log_dir/ios.seconds")"
[ -f "$parallel_log_dir/standalone.seconds" ] && standalone_seconds="$(cat "$parallel_log_dir/standalone.seconds")"

[ "$failed" = 0 ] || die "发布构建失败"

if [ "$desktop_selected" = 1 ]; then
  finalize_desktop_outputs
  desktop_seconds="$(( $(date +%s) - desktop_started_epoch ))"
fi

if [ "$build_android" = 1 ]; then
  [ -s "$apk_path" ] || die "APK 未生成：$apk_path"
  asset_paths+=("$apk_path")
  log "APK 完成：$apk_path"
fi
if [ "$desktop_selected" = 1 ]; then
  desktop_artifacts=()
  collect_desktop_artifacts() {
    local pattern="$1"
    local found=0
    local file
    while IFS= read -r file; do
      [ -n "$file" ] || continue
      desktop_artifacts+=("$file")
      found=1
    done < <(find "$release_dir/desktop" -maxdepth 1 -type f -name "$pattern" | sort)
    [ "$found" = 1 ]
  }
  for arch in "${desktop_arch_list[@]}"; do
    if [ "$build_macos" = 1 ]; then
      collect_desktop_artifacts "*-${arch}.dmg" || die "未找到 macOS ${arch} dmg 产物"
      collect_desktop_artifacts "*-${arch}.zip" || die "未找到 macOS ${arch} 更新 zip 产物"
    fi
    if [ "$build_windows" = 1 ]; then
      collect_desktop_artifacts "*-${arch}.exe" || die "未找到 Windows ${arch} nsis 安装包产物"
    fi
    if [ "$build_linux" = 1 ]; then
      collect_desktop_artifacts "*-${arch}.AppImage" || die "未找到 Linux ${arch} AppImage 产物"
      collect_desktop_artifacts "*-${arch}.deb" || die "未找到 Linux ${arch} deb 产物"
    fi
  done
  [ "${#desktop_artifacts[@]}" -gt 0 ] || die "未找到桌面端安装包产物"
  asset_paths+=("${desktop_artifacts[@]}" "$release_dir/desktop/release-manifest.json")
  for file in "${desktop_artifacts[@]}"; do
    log "桌面端完成：$file"
  done
fi
if [ "$build_ios" = 1 ]; then
  [ -s "$ipa_path" ] || die "IPA 未生成：$ipa_path"
  asset_paths+=("$ipa_path")
  log "iOS 完成：$ipa_path"
fi
if [ "$build_standalone" = 1 ]; then
  for standalone_tar in "${standalone_tars[@]}"; do
    [ -s "$standalone_tar" ] || die "standalone 包未生成：$standalone_tar"
    asset_paths+=("$standalone_tar")
    log "独立 CLI 完成：$standalone_tar"
  done
fi

if [ "${#asset_paths[@]}" -eq 0 ]; then
  die "没有生成任何发布产物"
fi

current_commit="$(git rev-parse HEAD)"
[ "$current_commit" = "$AGENTGO_BUILD_COMMIT" ] || die "构建期间 HEAD 已变化，拒绝继续"

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

: > "$release_dir/SHA256SUMS"
: > "$release_dir/assets.txt"
for file in "${asset_paths[@]}"; do
  printf '%s  %s\n' "$(sha256_file "$file")" "$(basename "$file")" >> "$release_dir/SHA256SUMS"
  printf '%s\n' "$file" >> "$release_dir/assets.txt"
done

log "发布包构建完成"
printf '  版本: %s\n' "$AGENTGO_BUILD_VERSION"
printf '  Git: %s @ %s\n' "$AGENTGO_BUILD_BRANCH" "$AGENTGO_BUILD_COMMIT_SHORT"
printf '  构建时间: %s\n' "$AGENTGO_BUILD_TIME"
for file in "${asset_paths[@]}"; do
  printf '  %s  %s  %s\n' "$(sha256_file "$file")" "$(basename "$file")" "$file"
done
printf '  SHA256SUMS: %s\n' "$release_dir/SHA256SUMS"
printf '  assets.txt: %s\n' "$release_dir/assets.txt"
printf '  耗时:\n'
if [ -n "$android_seconds" ]; then
  printf '    Android 构建: %s\n' "$(format_duration "$android_seconds")"
fi
if [ -n "$desktop_seconds" ]; then
  printf '    桌面端构建: %s\n' "$(format_duration "$desktop_seconds")"
fi
if [ -n "$ios_seconds" ]; then
  printf '    iOS 构建: %s\n' "$(format_duration "$ios_seconds")"
fi
if [ -n "$standalone_seconds" ]; then
  printf '    独立 CLI 构建: %s\n' "$(format_duration "$standalone_seconds")"
fi
if [ -n "$build_start_epoch" ] && [ -n "$build_end_epoch" ]; then
  printf '    构建阶段（并行）: %s\n' "$(format_duration "$((build_end_epoch - build_start_epoch))")"
fi
printf '    脚本总计: %s\n' "$(format_duration "$(( $(date +%s) - script_start_epoch ))")"
