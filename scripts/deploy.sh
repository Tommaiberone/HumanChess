#!/usr/bin/env bash
# Publish the public site: build the browser analysis, export the static site, upload it
# with Terraform (S3 + CloudFront), then invalidate the CloudFront cache.
# The site has no backend: visitors' browsers run Stockfish and Maia themselves.
# Usage: bash scripts/deploy.sh [terraform apply options, e.g. -auto-approve]
#        bash scripts/deploy.sh plan    # build, export and a saved plan in infra/tfplan, with the resources it touches
#        bash scripts/deploy.sh apply   # apply the saved plan exactly as reviewed (no rebuild), then invalidate
# Env: AWS_PROFILE_NAME (default job-radar), TF_VAR_password to put basic auth in front
#      of the site while it is private (user "smartchess").
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PROFILE="${AWS_PROFILE_NAME:-job-radar}"

finish() {
  DIST="$(terraform -chdir=infra output -raw distribution_id)"
  aws cloudfront create-invalidation --profile "$PROFILE" --distribution-id "$DIST" --paths "/*" >/dev/null
  echo
  echo "HumanChess: $(terraform -chdir=infra output -raw url)"
}

if [ "${1:-}" = apply ]; then
  [ -f infra/tfplan ] || { echo "No saved plan: run bash scripts/deploy.sh plan first" >&2; exit 1; }
  terraform -chdir=infra apply -input=false tfplan
  rm -f infra/tfplan
  finish
  exit 0
fi

# The Maia-3 ONNX model is not in git: export it once.
if [ ! -f models/maia3-5m.onnx ]; then
  uv run --no-sync --with onnx --with onnxruntime python scripts/export_onnx.py maia3-5m models
fi
pnpm install --frozen-lockfile
pnpm run build
# The explanation proxy (infra/app) is optional: without it the site keeps the template explanations.
LLM_URL="${SMARTCHESS_LLM_URL:-$(terraform -chdir=infra/app output -raw llm_url 2>/dev/null || true)}"
STATS_URL="${SMARTCHESS_STATS_URL:-$(terraform -chdir=infra/app output -raw stats_url 2>/dev/null || true)}"
SITE_URL="${SMARTCHESS_SITE_URL:-$(terraform -chdir=infra output -raw url 2>/dev/null || true)}"
uv run smartchess export --out site --llm-url "$LLM_URL" --stats-url "$STATS_URL" --site-url "$SITE_URL"
# CloudFront skips auto-compression above 10 MB; pre-gzip the 14 MB ORT WASM (~3.6 MB) for S3.
mkdir -p build
uv run --no-project python -c "import gzip, pathlib; data = pathlib.Path('site/static/dist/ort/ort-wasm-simd-threaded.wasm').read_bytes(); pathlib.Path('build/ort-wasm-simd-threaded.wasm.gz').write_bytes(gzip.compress(data, compresslevel=9, mtime=0))"
terraform -chdir=infra init -input=false >/dev/null

if [ "${1:-}" = plan ]; then
  terraform -chdir=infra plan -input=false -no-color -out=tfplan >/dev/null
  terraform -chdir=infra show -no-color tfplan | grep -E "# .* (will|must) be|^Plan:|No changes"
  exit 0
fi

terraform -chdir=infra apply -input=false "$@"
finish
