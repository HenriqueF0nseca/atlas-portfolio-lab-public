#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?Configure DATABASE_URL no ambiente do serviço.}"
: "${PREVIEW_USER:?Configure PREVIEW_USER no ambiente do serviço.}"
: "${PREVIEW_PASSWORD:?Configure PREVIEW_PASSWORD no ambiente do serviço.}"
if [[ "$PREVIEW_USER" == *:* || "$PREVIEW_USER" == *$'\r'* || "$PREVIEW_USER" == *$'\n'* ||
      ${#PREVIEW_PASSWORD} -lt 20 ]]; then
    echo 'Credenciais do gateway inválidas.' >&2
    exit 1
fi

cd /atlas/api
export ATLAS_INVITES="${ATLAS_INVITES:-1}"
export ATLAS_PUBLIC_SIGNUP="${ATLAS_PUBLIC_SIGNUP:-1}"
env PORT=8000 ATLAS_API_LOOPBACK=1 \
    ATLAS_MARKET_REFRESH_SECONDS=0 python -m atlas.serve &
api_pid=$!

cd /atlas/web
env -u DATABASE_URL -u EODHD_API_KEY -u TWELVEDATA_API_KEY -u ATLAS_GOOGLE_CLIENT_SECRET \
    API_URL=http://127.0.0.1:8000 NODE_OPTIONS=--max-old-space-size=240 \
    node preview-server.mjs &
web_pid=$!
verify_pid=
if [[ "${ATLAS_VERIFY_STARTUP:-0}" == '1' ]]; then
    env -u DATABASE_URL -u EODHD_API_KEY -u TWELVEDATA_API_KEY -u ATLAS_GOOGLE_CLIENT_SECRET \
        ATLAS_VERIFY_EODHD="${EODHD_API_KEY:+1}" node /atlas/verify-private.mjs &
    verify_pid=$!
fi

stop() {
    if [[ -n "$verify_pid" ]]; then
        kill -TERM "$verify_pid" 2>/dev/null || true
    fi
    kill -TERM "$web_pid" "$api_pid" 2>/dev/null || true
    wait "$web_pid" "$api_pid" 2>/dev/null || true
}

trap 'stop; exit 0' TERM INT
status=0
wait -n "$web_pid" "$api_pid" || status=$?
stop
exit "$status"
