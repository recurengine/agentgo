#!/usr/bin/env bash
# Shared logging and preflight helpers for repository shell scripts.
# Callers set `set -euo pipefail` and resolve their own root before sourcing.

log() { printf '==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "缺少命令：$1"; }
