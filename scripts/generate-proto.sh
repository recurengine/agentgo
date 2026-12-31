#!/usr/bin/env bash
# 生成 protobuf 代码（Go + TS）。在固定版本的 Docker 环境中执行，
# 开发者无需本地安装 buf / protoc-gen-go / protoc-gen-go-grpc / protoc-gen-connect-go / protoc-gen-es。
#
# 用法：
#   ./scripts/generate-proto.sh            # 生成
#   ./scripts/generate-proto.sh --check    # 生成后校验与 HEAD 一致（CI / 发布前用）
#
# Docker 镜像由 tools/codegen/Dockerfile 定义，按 Dockerfile 内容哈希自动构建/复用。
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
check=0
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check=1 ;;
    -h | --help)
      awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
      exit 0
      ;;
    *)
      echo "error: unknown option: $1" >&2
      exit 1
      ;;
  esac
  shift
done

log() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 \
  || die "未找到 docker；protobuf 代码生成依赖 Docker 环境"
dockerfile="$root/tools/codegen/Dockerfile"
[ -f "$dockerfile" ] || die "缺少 $dockerfile"
if command -v shasum >/dev/null 2>&1; then
  hash="$(shasum -a 256 "$dockerfile" | cut -c1-12)"
else
  hash="$(sha256sum "$dockerfile" | cut -c1-12)"
fi
image="agentgo-codegen:${hash}"
if ! docker image inspect "$image" >/dev/null 2>&1; then
  log "构建代码生成镜像 ${image}（首次约 1-2 分钟）"
  docker build -q -t "$image" -f "$dockerfile" "$root/tools/codegen" >/dev/null
fi
log "buf generate（Docker: ${image}）"
docker run --rm \
  -u "$(id -u):$(id -g)" \
  -e HOME=/tmp \
  -v "$root:/work" \
  -w /work \
  "$image" buf generate

if [ "$check" = 1 ]; then
  changed="$(git -C "$root" status --porcelain -- proto apps/server/pkg/gen packages/proto/src/gen)"
  if [ -n "$changed" ]; then
    printf '%s\n' "$changed" >&2
    die "生成代码与 HEAD 不一致：提交生成产物后重试"
  fi
  log "生成代码与 HEAD 一致"
fi
