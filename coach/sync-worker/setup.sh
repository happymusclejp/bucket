#!/usr/bin/env bash
# coach-log Worker(甘やかさないコーチの日報)を Cloudflare に作る(初回だけ)。Mac の obsidian-rag と同じ Cloudflare アカウントで実行する。
# 使い方: ./setup.sh            (アプリを GitHub Pages で開いている場合)
#         APP_ORIGIN=https://xxxx.cloudfront.net ./setup.sh   (CloudFront で開いている場合。カンマ区切りで複数可)
# 最後に「連携コード」を表示するので、iPhone のコーチアプリの「記録」タブ →「Vaultへの書き出し」に貼り付ける。
set -euo pipefail
cd "$(dirname "$0")"

CONNECTOR_URL_FILE="${CONNECTOR_URL_FILE:-$HOME/obsidian-rag/.secrets/connector_url}"
APP_ORIGIN="${APP_ORIGIN:-https://happymusclejp.github.io}"
WRANGLER="npx --yes wrangler@4"

[ -f "$CONNECTOR_URL_FILE" ] || { echo "$CONNECTOR_URL_FILE が見つかりません"; exit 1; }
VAULT_MCP_PATH="$(python3 -c 'import sys,urllib.parse;print(urllib.parse.urlparse(open(sys.argv[1]).read().strip()).path)' "$CONNECTOR_URL_FILE")"
case "$VAULT_MCP_PATH" in /*/mcp) ;; *) echo "connector_url のパスが /…/mcp の形ではありません"; exit 1;; esac

if grep -q REPLACE_WITH_KV_NAMESPACE_ID wrangler.toml; then
  KV_ID="$($WRANGLER kv namespace create coach-log 2>&1 | grep -oE '[0-9a-f]{32}' | head -1)"
  [ -n "$KV_ID" ] || { echo "KV の作成に失敗しました"; exit 1; }
  sed -i '' "s/REPLACE_WITH_KV_NAMESPACE_ID/$KV_ID/" wrangler.toml
fi
sed -i '' "s#^ALLOWED_ORIGINS = .*#ALLOWED_ORIGINS = \"$APP_ORIGIN\"#" wrangler.toml

DEPLOY_OUT="$($WRANGLER deploy 2>&1)" || { echo "$DEPLOY_OUT"; exit 1; }
WORKER_URL="$(printf '%s' "$DEPLOY_OUT" | grep -oE 'https://coach-log\.[a-z0-9-]+\.workers\.dev' | head -1)"

TOKEN="$(openssl rand -hex 32)"
printf '%s' "$TOKEN" | $WRANGLER secret put SYNC_TOKEN >/dev/null
printf '%s' "$VAULT_MCP_PATH" | $WRANGLER secret put VAULT_MCP_PATH >/dev/null

echo
echo "デプロイしました: $WORKER_URL"
echo "連携コード(コーチアプリの「Vaultへの書き出し」に貼り付け。人に見せない):"
echo "${WORKER_URL}/#${TOKEN}"
echo
echo "Vault への書き込み確認(アプリで1回報告したあと): curl -s -X POST -H \"Authorization: Bearer ${TOKEN}\" ${WORKER_URL}/v1/sync"
