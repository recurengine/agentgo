#!/usr/bin/env bash
# 本地调试 iOS 模拟器：启动/复用 Metro、构建并安装 Debug App、打开模拟器。
#
# 用法：
#   ./dev-ios-sim.sh                    # 默认模拟器（优先已启动，否则 iPhone 17 Pro）
#   ./dev-ios-sim.sh "iPhone 17 Pro"    # 指定模拟器名称或 UDID
#   ./dev-ios-sim.sh --no-build         # 安装已有 Debug .app
#   ./dev-ios-sim.sh --clear-data       # 卸载后重装，清空 App 数据
#
# 其他参数原样透传给 dev-ios.sh（如 --prebuild、--no-server-check、--list）。
# 真机调试请使用 ./dev-ios.sh --device。
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "$root/dev-ios.sh" --simulator "$@"
