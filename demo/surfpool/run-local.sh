#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

case "${1:-}" in
  '') live=false ;;
  --live) live=true ;;
  *) echo "Usage: bash run-local.sh [--live]" >&2; exit 2 ;;
esac

rpc=http://127.0.0.1:19109
surfpool_bin=${SURFPOOL_BIN:-surfpool}
surfpool_bin=$(realpath -- "$(command -v "$surfpool_bin")")
escrow_so=${ESCROW_SO:-target/deploy/torrent_seed_escrow.so}
iq_so=${IQ_CODE_IN_SO:-target/deploy/iq_code_in.so}
resume=${SURFPOOL_RESUME_DIR:-}
gateway_bin=${FOREVER_SEED_GATEWAY_BIN:-}
gateway_http_port=${FOREVER_SEED_GATEWAY_HTTP_PORT:-18686}
gateway_peer_port=${FOREVER_SEED_GATEWAY_PEER_PORT:-16889}
surfpool_features=()
if [[ "${SURFPOOL_TX_V1:-0}" == "1" ]]; then
  surfpool_features+=(--feature txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL)
fi
if [[ -n "$resume" && "$live" != true ]]; then
  echo "SURFPOOL_RESUME_DIR is available in live mode" >&2
  exit 2
fi
if [[ -z "$resume" ]]; then
  if [[ ! -r "$iq_so" ]]; then
    echo "Set IQ_CODE_IN_SO to the IQLabs Code-In SBF program binary. See README.md." >&2
    exit 1
  fi
  if [[ ! -r "$escrow_so" ]]; then
    cargo build-sbf --sbf-out-dir target/deploy -- --locked
  fi
  test -r "$escrow_so"
fi
if [[ -n "$gateway_bin" ]]; then
  if [[ "$live" != true ]]; then
    echo "FOREVER_SEED_GATEWAY_BIN is available in live mode" >&2
    exit 2
  fi
  gateway_bin=$(realpath -- "$(command -v "$gateway_bin")")
  for bind_port in "$gateway_http_port" "$gateway_peer_port"; do
    if ! [[ "$bind_port" =~ ^[1-9][0-9]{0,4}$ ]] || ((bind_port > 65535)); then
      echo "Gateway HTTP and peer ports must be valid TCP ports" >&2
      exit 2
    fi
  done
fi
if curl -sS --max-time 2 "$rpc" >/dev/null 2>&1; then
  echo "Port 19109 already has an HTTP server" >&2
  exit 1
fi

umask 077
if [[ -n "$resume" ]]; then
  runtime=$(realpath -- "$resume")
  for entry in chain.sqlite sponsor.json program.json; do
    if [[ ! -s "$runtime/$entry" ]]; then
      echo "Incomplete Surfpool runtime directory: $runtime/$entry is missing" >&2
      exit 1
    fi
  done
else
  runtime=$(mktemp -d "${TMPDIR:-/tmp}/torrent-seed-surfpool.XXXXXX")
fi
printf 'Surfpool runtime directory: %s\n' "$runtime"
surfpool_pid=
controller_pid=
gateway_pid=
cleanup() {
  if [[ -n "$controller_pid" ]]; then
    kill "$controller_pid" 2>/dev/null || true
    wait "$controller_pid" 2>/dev/null || true
  fi
  if [[ -n "$gateway_pid" ]]; then
    kill "$gateway_pid" 2>/dev/null || true
    wait "$gateway_pid" 2>/dev/null || true
  fi
  if [[ -n "$surfpool_pid" ]]; then
    kill "$surfpool_pid" 2>/dev/null || true
    wait "$surfpool_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
(
  cd "$runtime"
  exec "$surfpool_bin" start --offline --host 127.0.0.1 --port 19109 --ws-port 19110 \
    --no-deploy --no-tui --no-studio --slot-time 200 --airdrop-amount 0 \
    --db "$runtime/chain.sqlite" "${surfpool_features[@]}"
) >"$runtime/surfpool.log" 2>&1 &
surfpool_pid=$!
ready=false
for ((attempt = 0; attempt < 240; attempt++)); do
  if ! kill -0 "$surfpool_pid" 2>/dev/null; then
    cat "$runtime/surfpool.log" >&2
    exit 1
  fi
  if curl -fsS --max-time 1 -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' "$rpc" 2>/dev/null | grep -q '"result":"ok"'; then
    ready=true
    break
  fi
  sleep 0.25
done
if [[ "$ready" != true ]]; then
  cat "$runtime/surfpool.log" >&2
  exit 1
fi

if [[ -z "$resume" ]]; then
  solana-keygen new --no-bip39-passphrase --silent --outfile "$runtime/sponsor.json"
  solana-keygen new --no-bip39-passphrase --silent --outfile "$runtime/program.json"
  solana --url "$rpc" --keypair "$runtime/sponsor.json" airdrop 5
  solana --url "$rpc" --keypair "$runtime/sponsor.json" program deploy \
    --use-rpc --commitment confirmed --max-sign-attempts 1 \
    --program-id "$runtime/program.json" "$escrow_so"
  node --import tsx load-code-in.ts "$iq_so"
fi
program_address=$(solana-keygen pubkey "$runtime/program.json")
if [[ "$live" == false ]]; then
  node --import tsx demo.ts "$program_address" "$runtime/sponsor.json"
  exit
fi

if [[ -n "$gateway_bin" ]]; then
  gateway_url="http://127.0.0.1:$gateway_http_port"
  if curl -fsS --max-time 2 "$gateway_url/api/config" >/dev/null 2>&1; then
    echo "Gateway HTTP port $gateway_http_port already has a service" >&2
    exit 1
  fi
  env -u FM_IQ_KEYPAIR -u FM_UPLOAD_TOKEN -u FM_SERVICE_FEE_RECIPIENT FM_NO_FEE=1 \
    FM_SOLANA_RPC="$rpc" FM_HTTP_BIND="127.0.0.1:$gateway_http_port" FM_PUBLIC_URL="$gateway_url" \
    FM_BT_BIND="127.0.0.1:$gateway_peer_port" FM_BT_PUBLIC="127.0.0.1:$gateway_peer_port" \
    FM_TORRENT_DHT=0 FM_TORRENT_WORKSPACE=0 FM_SEED_DIR="$runtime/gateway-seeds" \
    "$gateway_bin" >"$runtime/gateway.log" 2>&1 &
  gateway_pid=$!
  ready=false
  for ((attempt = 0; attempt < 120; attempt++)); do
    if ! kill -0 "$gateway_pid" 2>/dev/null; then
      cat "$runtime/gateway.log" >&2
      exit 1
    fi
    if curl -fsS --max-time 1 "$gateway_url/api/config" >/dev/null 2>&1; then
      ready=true
      break
    fi
    sleep 0.25
  done
  if [[ "$ready" != true ]]; then
    cat "$runtime/gateway.log" >&2
    exit 1
  fi
fi

node --import tsx live.ts "$program_address" "$runtime/sponsor.json" "$runtime" &
controller_pid=$!
status=0
children=("$surfpool_pid" "$controller_pid")
if [[ -n "$gateway_pid" ]]; then
  children+=("$gateway_pid")
fi
wait -n -p finished "${children[@]}" || status=$?
if [[ "${finished:-}" == "$surfpool_pid" ]]; then
  surfpool_pid=
  echo "Surfpool exited. See $runtime/surfpool.log." >&2
  exit 1
fi
if [[ -n "$gateway_pid" && "${finished:-}" == "$gateway_pid" ]]; then
  gateway_pid=
  echo "Gateway exited. See $runtime/gateway.log." >&2
  exit 1
fi
if [[ "${finished:-}" == "$controller_pid" ]]; then
  controller_pid=
fi
exit "$status"
