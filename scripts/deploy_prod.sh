#!/usr/bin/env bash
set -e

echo "=================================================="
echo " Aildata Production Build & Deployment Script"
echo "=================================================="

echo "[1/4] Running TypeScript type check..."
npx tsc --noEmit

echo "[2/4] Exporting static web bundle..."
npm run build:web
cp public/_headers dist/_headers

echo "[3/4] Deploying Cloudflare Worker API..."
npx wrangler deploy

echo "[4/4] Deploying Cloudflare Pages static frontend + /api/* proxy (with API_WORKER service binding)..."
./scripts/deploy_pages.sh

echo "=================================================="
echo " ✅ Production Deployment Completed Successfully!"
echo "=================================================="
