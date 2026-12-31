#!/usr/bin/env bash
# 一键构建并启动本地服务端（Go 服务端 + MySQL 8.4）。
#
# 用法：
#   ./deploy-server.sh          # 构建镜像、启动/重建容器并等待健康检查（默认 up）
#   ./deploy-server.sh ps       # 查看容器状态
#   ./deploy-server.sh logs     # 跟踪 server 日志（Ctrl+C 退出）
#   ./deploy-server.sh down     # 停止并删除容器（保留 MySQL 数据卷）
#
# 配置：脚本显式使用 deploy/.env（docker compose --env-file）；不存在时自动从 deploy/.env.example 复制生成。
# deploy/.env 仅存在于本机、不纳入版本控制；同名 AGENTGO_* shell 变量优先，可用于覆盖默认值或注入敏感配置。
# `up` 前会按运行模式校验必要配置，缺失时提示并停止启动。
#   AGENTGO_GITHUB_CLIENT_ID     GitHub OAuth App Client ID（所有模式必填）
#   AGENTGO_SERVER_DB_AUTO_MIGRATE 启动时自动执行数据库迁移（默认 true；设为 false 时不执行也不校验，需人工执行 SQL）
#   AGENTGO_SERVER_APP_UPDATE_ENABLED  应用升级检查（默认开启，指向官网正式服；设为 false 关闭）
#   AGENTGO_SERVER_BIND_IP       宿主机绑定地址（默认 0.0.0.0）
#   AGENTGO_SERVER_HTTP_PORT     宿主机端口（默认 10000；容器内固定 8080）
#
# 规则：apps/server 代码变更后必须重新执行本脚本；docker compose restart 不会重新编译。
# proto 变更在 up 前自动通过 scripts/generate-proto.sh（固定版本 Docker 环境）重新生成。
# 依赖：Docker Engine + Docker Compose v2.17+（up --wait）。
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
compose_file="$root/deploy/compose.yaml"
env_file="$root/deploy/.env"

# 显式指定 compose 文件与配置文件，不依赖当前目录或 shell 环境的隐式加载。
compose() {
  docker compose --env-file "$env_file" -f "$compose_file" "$@"
}

source "$root/scripts/lib/shell-common.sh"

# 首次运行时从模板生成 deploy/.env；用户随后编辑该文件填写必填项或本地配置。
if [ ! -f "$env_file" ]; then
  cp "$root/deploy/.env.example" "$env_file"
  log "已从 deploy/.env.example 生成 deploy/.env，请编辑该文件填写 AGENTGO_GITHUB_CLIENT_ID 等配置"
fi

# Read a KEY=value from the deploy .env without sourcing it.
env_value() {
  local key="$1"
  if [ -f "$env_file" ]; then
    sed -n "s/^[[:space:]]*${key}=//p" "$env_file" | tail -n 1 | sed 's/^"//; s/"$//'
  fi
}

# shell 中已 export 的同名变量优先（包括显式空值），其次 .env。
value_of() {
  local key="$1" value
  if value="$(printenv "$key" 2>/dev/null)"; then
    printf '%s' "$value"
  else
    env_value "$key"
  fi
}

# 按运行模式校验必要配置；缺失时列出变量并退出。
preflight_config() {
  local missing="" backend production jwt cos_url cos_bucket cos_region

  require_value() {
    local key="$1"
    if [ -z "$(value_of "$key")" ]; then
      missing="${missing}  - ${key}"$'\n'
    fi
  }

  backend="$(value_of AGENTGO_SERVER_FILE_BACKEND)"
  backend="${backend:-local}"
  production="$(value_of AGENTGO_SERVER_PRODUCTION)"

  require_value AGENTGO_SERVER_MYSQL_PASSWORD
  require_value AGENTGO_SERVER_MYSQL_ROOT_PASSWORD
  require_value AGENTGO_GITHUB_CLIENT_ID

  if [ "$backend" = "cos" ]; then
    cos_url="$(value_of AGENTGO_SERVER_FILE_COS_BUCKET_URL)"
    cos_bucket="$(value_of AGENTGO_SERVER_FILE_COS_BUCKET)"
    cos_region="$(value_of AGENTGO_SERVER_FILE_COS_REGION)"
    if [ -z "$cos_url" ] && { [ -z "$cos_bucket" ] || [ -z "$cos_region" ]; }; then
      missing="${missing}  - AGENTGO_SERVER_FILE_COS_BUCKET_URL，或 AGENTGO_SERVER_FILE_COS_BUCKET + AGENTGO_SERVER_FILE_COS_REGION"$'\n'
    fi
    require_value AGENTGO_SERVER_FILE_COS_SECRET_ID
    require_value AGENTGO_SERVER_FILE_COS_SECRET_KEY
  fi

  if [ "$production" = "1" ]; then
    jwt="$(value_of AGENTGO_SERVER_JWT_SECRET)"
    if [ -z "$jwt" ]; then
      missing="${missing}  - AGENTGO_SERVER_JWT_SECRET"$'\n'
    elif [ "${#jwt}" -lt 32 ]; then
      missing="${missing}  - AGENTGO_SERVER_JWT_SECRET（至少 32 字节）"$'\n'
    fi
  fi

  if [ -n "$missing" ]; then
    {
      printf '缺少必要配置：\n%b' "$missing"
      printf '请编辑 deploy/.env 或设置同名环境变量（变量说明见 deploy/.env.example）。\n'
    } >&2
    exit 1
  fi

  if [ "$production" != "1" ] && [ -z "$(value_of AGENTGO_SERVER_JWT_SECRET)" ]; then
    warn "未配置 AGENTGO_SERVER_JWT_SECRET：将使用临时密钥，重启后会话失效。"
  fi
}

detect_lan_ip() {
  if command -v node >/dev/null 2>&1; then
    local ip
    ip="$(node "$root/scripts/lan-ip.mjs" 2>/dev/null || true)"
    if [ -n "$ip" ]; then
      printf '%s\n' "$ip"
      return 0
    fi
  fi
  if [ -n "${AGENTGO_LAN_IP:-}" ]; then
    printf '%s\n' "$AGENTGO_LAN_IP"
    return 0
  fi
  printf '127.0.0.1\n'
}

is_loopback_bind() {
  case "${1:-}" in
    127.0.0.1 | localhost | ::1 | \[::1\]) return 0 ;;
    *) return 1 ;;
  esac
}

deploy_up() {
  local server_port lan_ip lan_url published published_first published_host lan_bound production bind_ip
  preflight_config
  log "生成 protobuf 代码"
  "$root/scripts/generate-proto.sh"
  server_port="${AGENTGO_SERVER_HTTP_PORT:-$(env_value AGENTGO_SERVER_HTTP_PORT)}"
  server_port="${server_port:-10000}"
  bind_ip="${AGENTGO_SERVER_BIND_IP:-$(env_value AGENTGO_SERVER_BIND_IP)}"
  bind_ip="${bind_ip:-0.0.0.0}"

  lan_ip="$(detect_lan_ip)"
  lan_url=""
  if [ "$lan_ip" != "127.0.0.1" ]; then
    lan_url="http://${lan_ip}:${server_port}"
  fi
  log "using config: ${env_file#"$root"/}"
  compose up -d --build --wait --wait-timeout 240

  # Learn the actual host binding/port after Compose resolved .env and overrides.
  # 8080 是容器端口；返回的是宿主机映射（默认 0.0.0.0:10000）。
  published="$(compose port server 8080 2>/dev/null || true)"
  published_first="$(printf '%s\n' "$published" | head -n 1)"
  if [ -n "$published_first" ]; then
    server_port="${published_first##*:}"
  fi
  lan_bound=0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    published_host="${line%:*}"
    case "$published_host" in
      127.0.0.1 | localhost | \[::1\] | ::1) ;;
      *) lan_bound=1 ;;
    esac
  done <<<"$published"

  if [ "$lan_bound" -eq 0 ] || [ "$lan_ip" = "127.0.0.1" ]; then
    log "server published at ${published_first:-127.0.0.1:${server_port}}"
    warn "LAN access is disabled (loopback bind or no LAN IP detected); set AGENTGO_SERVER_BIND_IP=0.0.0.0 to enable it"
    return 0
  fi

  lan_url="http://${lan_ip}:${server_port}"
  if command -v curl >/dev/null 2>&1 && curl -fsS --max-time 3 "${lan_url}/healthz" >/dev/null 2>&1; then
    log "LAN server: ${lan_url}"
  else
    log "LAN server: ${lan_url} (not reachable yet)"
    warn "cannot reach ${lan_url}/healthz; check firewall, Wi-Fi AP isolation, or AGENTGO_SERVER_BIND_IP"
  fi

  production="${AGENTGO_SERVER_PRODUCTION:-$(env_value AGENTGO_SERVER_PRODUCTION)}"
  if [ "$production" != "1" ]; then
    warn "LAN access is enabled in non-production mode. Use only on trusted networks."
  fi
}

case "${1:-up}" in
  up) deploy_up ;;                                    # 构建、启动并等待健康检查
  down) compose down ;;                               # 停止并删除容器，保留数据卷
  logs) compose logs -f server ;;                     # 跟踪服务端日志
  ps) compose ps ;;                                   # 查看容器状态
  *)
    echo "usage: $0 [up|down|logs|ps]" >&2
    exit 1
    ;;
esac
