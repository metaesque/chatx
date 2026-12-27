#!/usr/bin/env bash
set -euo pipefail

GEMX_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECTS_ROOT="$(cd "${GEMX_DIR}/.." && pwd)"

if [ -x "${PROJECTS_ROOT}/.venv/bin/python3" ]; then
  PY_BIN="${PROJECTS_ROOT}/.venv/bin/python3"
elif command -v python3 >/dev/null 2>&1; then
  PY_BIN="$(command -v python3)"
else
  echo "Python 3.10+ is required to run ChelaX Server."
  exit 1
fi

"${PY_BIN}" "${GEMX_DIR}/bin/chelax_ctl.py" setup --projects-root "${PROJECTS_ROOT}"
if [ "${1:-}" = "--foreground" ]; then
  exec "${PY_BIN}" "${GEMX_DIR}/bin/chelax_server.py" --serve --projects-root "${PROJECTS_ROOT}"
fi
"${PY_BIN}" "${GEMX_DIR}/bin/chelax_ctl.py" start --projects-root "${PROJECTS_ROOT}"
"${PY_BIN}" "${GEMX_DIR}/bin/chelax_ctl.py" status --projects-root "${PROJECTS_ROOT}"
