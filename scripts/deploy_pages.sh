#!/usr/bin/env bash
# Deploys the static web bundle + /api/* Pages Function proxy to Cloudflare Pages,
# declaring the API_WORKER Service Binding (-> `aildata` Worker) as code so no
# dashboard step is needed. Uses a staging dir because the repo-root wrangler.toml
# is the Worker config (Pages reads wrangler.toml from its cwd).
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

if [ ! -d "$ROOT/dist" ]; then
  echo "dist/ not found. Run: npm run build:web && cp public/_headers dist/_headers" >&2
  exit 1
fi

cp -R "$ROOT/dist" "$STAGE/dist"
cp -R "$ROOT/functions" "$STAGE/functions"

cat > "$STAGE/wrangler.toml" <<'EOF'
name = "aildata-web"
pages_build_output_dir = "./dist"
compatibility_date = "2026-11-07"

[[services]]
binding = "API_WORKER"
service = "aildata"
EOF

cd "$STAGE"
# Production branch of the aildata-web Pages project (override with PAGES_BRANCH)
BRANCH="${PAGES_BRANCH:-feature/cloudflare-d1-migration}"
npx wrangler pages deploy ./dist --project-name=aildata-web --branch="$BRANCH" --commit-dirty=true
