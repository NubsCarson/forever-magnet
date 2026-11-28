#!/usr/bin/env bash
# Read-only verification helper for gateway.solanainternet.com Akash upgrade & rollback.
# Performs HTTP GET/HEAD checks only — zero deployments, zero writes, zero SOL spent.
#
# Usage:
#   ./verify-gateway.sh --url https://gateway.solanainternet.com
#   ./verify-gateway.sh --check-image ghcr.io/iqcoreteam/iq-gateway:v16
#   ./verify-gateway.sh --url https://gateway.solanainternet.com \
#     --site-url https://gateway.solanainternet.com/site/<SIG>/payload \
#     --origin https://forevermagnet.sol.site

set -euo pipefail

GATEWAY_URL=""
SITE_URL=""
ORIGIN="https://forevermagnet.sol.site"
CHECK_IMAGE=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --url)
      GATEWAY_URL="${2%/}"
      shift 2
      ;;
    --site-url)
      SITE_URL="$2"
      shift 2
      ;;
    --origin)
      ORIGIN="$2"
      shift 2
      ;;
    --check-image)
      CHECK_IMAGE="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,12p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [ -z "$GATEWAY_URL" ] && [ -z "$SITE_URL" ] && [ -z "$CHECK_IMAGE" ]; then
  GATEWAY_URL="https://gateway.solanainternet.com"
fi

if [ -n "$CHECK_IMAGE" ]; then
  echo "=== Checking GHCR manifest media types for $CHECK_IMAGE ==="
  no_reg="${CHECK_IMAGE#ghcr.io/}"
  repo="${no_reg%%:*}"
  tag="${no_reg#*:}"
  if [ "$repo" = "$tag" ]; then
    echo "Pass an explicit :tag with --check-image (e.g. ghcr.io/owner/iq-gateway:pr40-987161a)" >&2
    exit 1
  fi
  token="$(curl -sf "https://ghcr.io/token?service=ghcr.io&scope=repository:${repo}:pull" | sed -E 's/.*"token":"([^"]+)".*/\1/')"
  docker_v2_code=""
  for accept in \
    "application/vnd.oci.image.index.v1+json" \
    "application/vnd.docker.distribution.manifest.list.v2+json" \
    "application/vnd.docker.distribution.manifest.v2+json"; do
    code="$(curl -s -o /dev/null -w "%{http_code}" \
      -H "Authorization: Bearer $token" \
      -H "Accept: $accept" \
      "https://ghcr.io/v2/${repo}/manifests/${tag}")"
    printf "  %-60s HTTP %s\n" "$accept" "$code"
    if [ "$accept" = "application/vnd.docker.distribution.manifest.v2+json" ]; then
      docker_v2_code="$code"
    fi
  done
  if [ "$docker_v2_code" != "200" ]; then
    echo "FAIL: classic Docker manifest v2 returned HTTP $docker_v2_code (Akash providers often reject OCI-only images)." >&2
    echo "Rebuild with: docker buildx build --platform linux/amd64 --provenance=false --sbom=false --output='type=registry,oci-mediatypes=false'" >&2
    exit 1
  fi
  echo "PASS: classic Docker manifest v2 is available (HTTP 200)."
fi

if [ -n "$GATEWAY_URL" ]; then
  echo "=== Checking $GATEWAY_URL/health ==="
  health="$(curl -sfS -m 15 "${GATEWAY_URL}/health")"
  echo "$health"
  echo "=== Checking $GATEWAY_URL/version ==="
  version="$(curl -sfS -m 15 "${GATEWAY_URL}/version")"
  echo "$version"
fi

if [ -n "$SITE_URL" ]; then
  echo "=== Checking HEAD $SITE_URL ==="
  head_headers="$(curl -sSI -m 30 -H "Origin: ${ORIGIN}" "$SITE_URL")"
  echo "$head_headers"
  head_status="$(printf '%s\n' "$head_headers" | awk 'NR==1{print $2}')"
  if [ "$head_status" != "200" ]; then
    echo "FAIL: HEAD returned HTTP $head_status (expected 200)" >&2
    exit 1
  fi

  echo "=== Checking HTTP 206 Range (bytes=0-127) ==="
  range_tmp="$(mktemp)"
  trap 'rm -f "$range_tmp"' EXIT
  range_headers="$(curl -sS -m 45 -D - -o "$range_tmp" \
    -H "Origin: ${ORIGIN}" \
    -H "Range: bytes=0-127" \
    "$SITE_URL")"
  echo "$range_headers"
  range_status="$(printf '%s\n' "$range_headers" | awk 'NR==1{print $2}')"
  range_bytes="$(wc -c < "$range_tmp" | tr -d ' ')"
  if [ "$range_status" != "206" ] || [ "$range_bytes" != "128" ]; then
    echo "FAIL: expected HTTP 206 with 128 bytes, got HTTP $range_status with $range_bytes bytes" >&2
    exit 1
  fi

  echo "=== Checking HTTP 416 Invalid Range ==="
  invalid_status="$(curl -sS -m 30 -o /dev/null -w "%{http_code}" \
    -H "Range: bytes=999999999999-999999999999" \
    "$SITE_URL")"
  echo "  Invalid range status: HTTP $invalid_status"
  if [ "$invalid_status" != "416" ]; then
    echo "FAIL: expected HTTP 416 for out-of-bounds range, got HTTP $invalid_status" >&2
    exit 1
  fi
  echo "PASS: chunked /site HEAD, 206 range, and 416 checks passed."
fi
