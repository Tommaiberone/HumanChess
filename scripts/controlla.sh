#!/usr/bin/env bash
# Single check for HumanChess: run it before every commit; the automatic publishing runs it too.
# Only a person may change it (REGOLE-COMUNI.md): a weekly run must not be able to weaken the checks.
set -euo pipefail
cd "$(dirname "$0")/.."

uv sync --python 3.12
pnpm install --frozen-lockfile
uv run --no-sync python -m pytest -q
# The JavaScript port against the Python fixtures; the Maia test is skipped without the ONNX model.
pnpm test
pnpm run build
# Exported without the counters: this visit must not be counted.
uv run --no-sync smartchess export --out site

# Home page and examples in a real browser: required in GitHub Actions, skipped here without Chrome.
if command -v google-chrome > /dev/null; then
  QUICK=1 timeout 180 node web-tests/e2e.mjs - "$(command -v google-chrome)"
elif [ -n "${CI:-}" ]; then
  echo "Chrome is missing in CI." >&2; exit 1
else
  echo "Browser test skipped: Chrome is not available here."
fi
