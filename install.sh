#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "[install] 未检测到 Node.js。请先安装 Node.js >= 22.13.0 (https://nodejs.org/)。" >&2
  exit 1
fi

node "${SCRIPT_DIR}/install.mjs" "$@"
