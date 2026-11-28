# Akash Gateway Upgrade + Instant Rollback Pack (`gateway.solanainternet.com`)

**STRICTLY LOCAL PREPARATION PACK** — Do not deploy to Akash, push images, modify DNS/SNS, or spend Mainnet SOL until explicitly approved.

## 1. Current Baseline vs Target

| Field | Current Live Baseline | Target Upgrade (PR #40) |
| --- | --- | --- |
| Public Endpoint | `https://gateway.solanainternet.com` | `https://gateway.solanainternet.com` |
| Akash Lease / DSEQ | `28688125` | `28688125` (in-place update, preserve `/app/cache`) |
| Upstream Repo | `IQCoreTeam/iq-gateway` | `IQCoreTeam/iq-gateway` (`PR #40`, `OPEN`, `MERGEABLE`, `CLEAN`) |
| Commit / Base | `25427b3f50a4d0f8db365b6be0eb029358d1cda2` (2026-09-18) | `b39abf7e89ffba17b07d418c45bb68756f268689` (`main`) + `plan/gateway/iq-gateway-chunked-site.patch` = `987161ad35f26caaad908cc33739c34b61c36be8` |
| Mode | Single-chain Solana (`version: 0.2.2`, `heliusEnabled: false`, 159 disk cache entries / 3.02 MB observed read-only) | Pin `IQ_CHAIN=solana` to match single-chain footprint (`b39abf7` defaults to `multi` if unset) |
| Chunked `/site` Web Seeds (>512 KiB) | Not supported | Supported (`CACHE_DIR/site-verified-objects`, default `SITE_CHUNK_CACHE_BYTES=268435456`) |

### Verified Patch Applicability Matrix (`plan/gateway/iq-gateway-chunked-site.patch`)

Tested locally with read-only `git archive` + `git apply --check` (19 files, `+886 / -108` lines):

| Target Commit | `git apply --check` Result | Notes |
| --- | --- | --- |
| `b39abf7e89ffba17b07d418c45bb68756f268689` (`origin/main` as of 2026-11-27) | **PASS (`exit 0`)** | Applies cleanly; matches PR `#40` commit `987161ad35f26caaad908cc33739c34b61c36be8`. |
| `25427b3f50a4d0f8db365b6be0eb029358d1cda2` (Zo's live Akash pin) | **FAIL (`exit 1`)** | Fails on `src/chain/solana/reader.ts:142`, missing `src/routes/media.ts` (introduced later in PR `#32` `accfa1a`), and `src/routes/site.ts:129`. |

**Takeaway:** Do **not** try to apply `iq-gateway-chunked-site.patch` on top of `25427b3`. Build the upgrade candidate from `IQCoreTeam/iq-gateway` `main` (`b39abf7`) + `plan/gateway/iq-gateway-chunked-site.patch` (or directly from PR `#40` commit `987161a`, or upstream `main` once PR `#40` merges).

---

## 2. Critical Akash Gotcha: Classic Docker Manifest v2 Required

Read-only inspection of `ghcr.io/iqcoreteam/iq-gateway` confirmed:

- GitHub Actions builds (`.github/workflows/build.yml`) such as `sha-25427b3` and `latest` publish **OCI Image Index only** (`application/vnd.oci.image.index.v1+json` = HTTP 200) and return **HTTP 404** for `application/vnd.docker.distribution.manifest.v2+json`.
- Manual builds pushed via `iq-gateway/scripts/build-and-push.sh` (e.g. `v16`) return **HTTP 200** for **both** OCI and Docker manifest v2.

As noted in `iq-gateway/scripts/build-and-push.sh` and `DEVNOTES.md`, Akash provider container runtimes frequently reject OCI-only indexes with `404`. Always build and push the upgrade image with:

```bash
# Run from a clean iq-gateway checkout at commit 987161a (or b39abf7 + iq-gateway-chunked-site.patch)
docker buildx build \
  --platform linux/amd64 \
  --provenance=false \
  --sbom=false \
  --output="type=registry,oci-mediatypes=false" \
  -t ghcr.io/<ORG_OR_USER>/iq-gateway:pr40-987161a \
  .
```

(If pushing to `ghcr.io/iqcoreteam/iq-gateway`, `./scripts/build-and-push.sh pr40-987161a` sets those exact flags and verifies all three manifest Accept headers.)

Before updating Akash, verify the published tag returns HTTP 200 for Docker manifest v2:

```bash
bash plan/gateway/akash-solanainternet-upgrade/verify-gateway.sh \
  --check-image ghcr.io/<ORG_OR_USER>/iq-gateway:pr40-987161a
```

---

## 3. Pre-Flight Backup (Before Touching Akash Lease `28688125`)

1. **Record the live gateway health snapshot** (read-only):
   ```bash
   bash plan/gateway/akash-solanainternet-upgrade/verify-gateway.sh \
     --url https://gateway.solanainternet.com
   ```
2. **Export and save the exact currently running SDL** for DSEQ `28688125` from Akash Console (Deployments -> `28688125` -> **SDL** tab -> copy to a local ignored backup file `sdl-live-backup-28688125.yaml`, **never commit RPC keys or secrets**).
3. Record the exact current `image:` line (including tag or `@sha256:...` digest) and exact `resources` / `storage` / `env` blocks from the live SDL.
   - **Important for in-place Akash updates:** On Akash, changing `profiles.compute` resources or persistent `storage` sizes forces a new deployment/lease and loses the volume. Keep `profiles`, `placement`, and `storage` **byte-identical** to the live SDL and change **only** `image:` and `env:` (`IQ_CHAIN=solana`, `SITE_CHUNK_CACHE_BYTES=268435456`).

---

## 4. Upgrade Procedure (`25427b3` -> PR `#40` / `987161a`)

### Step A — Build the verified PR `#40` candidate locally (when approved)

Either check out PR `#40` directly (`987161ad35f26caaad908cc33739c34b61c36be8`) or apply the patch to a clean `b39abf7` checkout:

```bash
git clone https://github.com/IQCoreTeam/iq-gateway.git iq-gateway-pr40
cd iq-gateway-pr40
git checkout --detach b39abf7e89ffba17b07d418c45bb68756f268689
git apply --check /path/to/forever-seed/plan/gateway/iq-gateway-chunked-site.patch
git apply /path/to/forever-seed/plan/gateway/iq-gateway-chunked-site.patch
bun install --frozen-lockfile
bun run build
bun test tests/http-byte-source.test.ts tests/site-chunked-file.test.ts tests/site-parser.test.ts tests/verified-object-cache.test.ts tests/cache-network.test.ts
```

### Step B — Push classic Docker manifest v2 image (when approved)

```bash
docker buildx build \
  --platform linux/amd64 \
  --provenance=false \
  --sbom=false \
  --output="type=registry,oci-mediatypes=false" \
  -t ghcr.io/<ORG_OR_USER>/iq-gateway:pr40-987161a \
  .
```

*(Note: If DSEQ `28688125` currently runs from a git-checkout-at-boot command inside `oven/bun:1` instead of a prebuilt GHCR image, keep that exact pattern and swap only the checked-out commit ref from `25427b3` to `987161a` + `IQ_CHAIN=solana`.)*

### Step C — Apply in-place Akash update on DSEQ `28688125` (when approved)

Use `sdl-upgrade-pr40.template.yaml` as the diff reference against your exported `sdl-live-backup-28688125.yaml`:

1. Keep `profiles`, `placement`, `expose`, and `storage` identical to the live SDL (so `/app/cache` is preserved).
2. Update `services.gateway.image` to your verified `pr40-987161a` image (pinned by tag or digest).
3. Ensure `env:` explicitly includes:
   - `IQ_CHAIN=solana` (locks Solana-only mode matching `25427b3`, avoiding EVM startup/memory overhead)
   - `CACHE_DIR=/app/cache`
   - `SITE_CHUNK_CACHE_BYTES=268435456` (256 MiB verified chunk cache under `/app/cache/site-verified-objects`)
   - All existing `SOLANA_CLUSTER`, `SOLANA_RPC_ENDPOINT`, and optional `HELIUS_API_KEY` values from your live backup SDL.
4. Submit the update via Akash Console (**Update Deployment** on `28688125`) or CLI:
   ```bash
   provider-services tx deployment update sdl-upgrade-pr40.local.yaml --dseq 28688125 --from <KEY> --node <AKASH_RPC> --chain-id akashnet-2
   provider-services send-manifest sdl-upgrade-pr40.local.yaml --dseq 28688125 --provider <PROVIDER_ADDR> --from <KEY> --node <AKASH_RPC>
   ```

### Step D — Verify the upgraded live gateway (read-only)

```bash
# 1. Health + version check
bash plan/gateway/akash-solanainternet-upgrade/verify-gateway.sh \
  --url https://gateway.solanainternet.com

# 2. After a chunked Mainnet archive exists, verify HEAD, HTTP 206 range, HTTP 416 invalid range, and CORS
bash plan/gateway/akash-solanainternet-upgrade/verify-gateway.sh \
  --url https://gateway.solanainternet.com \
  --site-url "https://gateway.solanainternet.com/site/<CHUNKED_ARCHIVE_SIG>/payload" \
  --origin "https://forevermagnet.sol.site"
```

Confirm:
- `/health` returns HTTP 200 with `"status":"ok"` and Solana mode healthy.
- `HEAD /site/<SIG>/payload` returns HTTP 200 with exact `Content-Length` and `Accept-Ranges: bytes`.
- `GET` with `Range: bytes=0-127` returns HTTP `206` with `Content-Length: 128` and `Access-Control-Allow-Origin`.
- `GET` with an out-of-bounds `Range` returns HTTP `416`.
- Existing single-object `/site/<SIG>/...` and `/data/<SIG>` routes continue working.

---

## 5. Instant Rollback Plan

### Option 1 — 1-Step Akash Rollback Back to Zo's `25427b3`

Because PR `#40` stores verified chunked objects in an isolated subdirectory (`$CACHE_DIR/site-verified-objects`) and locking `IQ_CHAIN=solana` avoids creating EVM tables, reverting to `25427b3` is safe without wiping `/app/cache`:

1. In Akash Console for DSEQ `28688125`, click **Update Deployment**, paste your saved `sdl-live-backup-28688125.yaml` (or `sdl-rollback-25427b3.template.yaml` filled with your exact original `25427b3` image tag/digest and env), and confirm.
   Or via CLI:
   ```bash
   provider-services tx deployment update sdl-live-backup-28688125.yaml --dseq 28688125 --from <KEY> --node <AKASH_RPC> --chain-id akashnet-2
   provider-services send-manifest sdl-live-backup-28688125.yaml --dseq 28688125 --provider <PROVIDER_ADDR> --from <KEY> --node <AKASH_RPC>
   ```
2. Verify rollback succeeded:
   ```bash
   bash plan/gateway/akash-solanainternet-upgrade/verify-gateway.sh \
     --url https://gateway.solanainternet.com
   ```
   Confirm `/health` returns `"status":"ok"` with the `25427b3` schema (`rpc.queue`, `cache.disk`).

### Option 2 — Zero-Deploy Fallback in Forever Magnet UI Settings

If `gateway.solanainternet.com` is degraded or you need an immediate workaround without touching Akash:

1. **Normal browsing, search, and browser Downloads already work automatically:**
   - In `.env.pages-paid-streaming`, `DEFAULT_CONNECTION_SETTINGS.gateway` is **`https://gateway.iqlabs.dev`** (not `gateway.solanainternet.com`), and all verified browser downloads fall back directly to Solana RPC (`PublicNode` + Solana public fallback).
2. **Overriding the BitTorrent web-seed gateway in UI Settings (`forevermagnet/web/app/gateway.ts:113-120`):**
   - Open **Settings -> Connection settings -> Primary gateway** and enter any healthy compatible gateway URL (for example a backup gateway running PR `#40`), then click **Save**. The app checks `GET <gateway>/health` before applying and immediately routes both reads and new web-seed `.torrent` exports to that gateway.
   - **Important code-verified caveat (`gateway.ts:116-117`):**
     ```ts
     const selected = value ?? (gateway && gateway !== DEFAULT_CONNECTION_SETTINGS.gateway
       ? gateway : defaultSeedGateway || gateway);
     ```
     In the `pages-paid-streaming` build, `DEFAULT_CONNECTION_SETTINGS.gateway` is `https://gateway.iqlabs.dev` while `VITE_FM_WEB_SEED_GATEWAY_URL` is `https://gateway.solanainternet.com`.
     - Therefore, typing `https://gateway.iqlabs.dev` into **Primary gateway** leaves `gateway === DEFAULT_CONNECTION_SETTINGS.gateway`, so `.torrent` web seeds **still** target `https://gateway.solanainternet.com` (and `gateway.iqlabs.dev` currently does not have PR `#40` merged for >512 KiB chunked `/site` anyway).
     - To route web seeds away from `gateway.solanainternet.com` with zero deploy:
       - **For >512 KiB streamed web seeds:** enter a *different* PR `#40`-capable gateway URL in **Settings -> Primary gateway**.
       - **For <=512 KiB single-object web seeds on `gateway.iqlabs.dev`:** use the pinned stock-gateway ZIP (`dc6bdf70e4a5b8323a1ad86d74a372996dbd7041`), which has `VITE_FM_WEB_SEED_GATEWAY_URL` unset and uses `https://gateway.iqlabs.dev` natively.
       - **For wallet-free file recovery with zero gateway dependency:** clear **Primary gateway** in **Settings** (or use **Download** directly on any archive page) to read 100% via Solana RPC.

---

## 6. Code-Verified Fee Comparison (CLI / `skill.md` vs Browser)

Verified directly in `forevermagnet/web/app/upload-fee-config.ts`, `upload-fee.ts`, `publisher.ts`, and `scripts/forever-magnet.ts`:

| Surface | Forever Magnet Service Fee | Fee Recipient | Protocol / Network Fees |
| --- | --- | --- | --- |
| **CLI (`scripts/forever-magnet.ts`) & `skill.md` agent guide** | **0 SOL** (`ARCHIVE_UPLOAD_FEE_ENABLED` requires `typeof window !== "undefined"` in `upload-fee-config.ts:5`; CLI calls `publishArchive` without `quote`/`session`) | None | Standard IQ Code-In fees + Solana tx/rent fees only |
| **Browser paid Pages build (`.env.pages-paid-streaming`)** | **0.005 SOL / MiB** (`5,000,000` lamports per `1,048,576` original file bytes, rounded up to nearest lamport = `5.12 SOL / GiB`) settled atomically with the final archive manifest transaction | `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7` (kept as-is; also shown in donation footer) | Standard IQ Code-In fees + Solana tx/rent fees; unused spendable burner balance returned to funding wallet |
| **Browser downloads, browsing, search, catalog reuse** | **0 SOL** | None | None (read-only) |

Paid browser uploads are origin-locked to `VITE_FM_UPLOAD_FEE_ORIGIN=https://forevermagnet.sol.site` (plus loopback for local dev).

---

## 7. Exact MacBook Mainnet Launch Checklist (~0.60 SOL Budget)

Planning balances across two separate wallets: **~0.60 SOL total** (**0.50 SOL** in the Mac IQ Git CLI publishing keypair + **0.10 SOL** in the browser rehearsal wallet). Do not fund or spend until review and spend approval are granted.

### Phase 1 — Read-only Mac setup (0 SOL spent)
1. Clone private `qa/macbook-launch` branch and verify the staged Pages ZIP checksum (`995d0c19a6165111cdd2ab944b089c0a7403c1166b0a5bb8e90a2d99600aee97`, 24 files, 2,049,484 uncompressed bytes):
   ```sh
   git clone --branch qa/macbook-launch https://github.com/NubsCarson/forever-magnet.git
   (cd forever-magnet/release && shasum -a 256 -c forever-magnet-pages.zip.sha256)
   ```
2. Extract `release/forever-magnet-pages.zip` into a clean dedicated IQ Git Pages directory (`index.html`, `iqpages.json`, `skill.md`, `LICENSE.txt`, `NOTICE.txt`, assets).
3. Install pinned IQ Git CLI and check balance (read-only):
   ```sh
   npm install -g @iqlabs-official/iq-git-cli@0.1.12
   iqgit -n mainnet wallet balance
   ```
4. Create the 524,289-byte (512 KiB + 1 byte) rehearsal fixture locally:
   ```sh
   node -e 'const {randomBytes}=require("node:crypto"); require("node:fs").writeFileSync("mainnet-rehearsal.bin",randomBytes(524289),{flag:"wx"})'
   wc -c mainnet-rehearsal.bin
   ```
5. Run read-only rehearsal profile & Mainnet RPC CORS preflight from `forevermagnet/web`:
   ```sh
   cd forever-magnet/forevermagnet/web
   npm ci
   cp -n .env.mainnet-rehearsal.example .env.mainnet-rehearsal.local
   # Fill FM_REHEARSAL_ORIGIN=https://forevermagnet.sol.site, FM_REHEARSAL_TEST_WALLET, FM_REHEARSAL_MAX_SPEND_LAMPORTS,
   # VITE_FM_SERVICE_FEE_RECIPIENT=USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7, VITE_FM_UPLOAD_FEE_ORIGIN=https://forevermagnet.sol.site
   node --env-file=.env.mainnet-rehearsal.local --import tsx scripts/check-rehearsal-rpc.ts --config-only
   node --import tsx scripts/check-rehearsal-rpc.ts --origin https://forevermagnet.sol.site
   ```

### Phase 2 — Gateway & Dedicated Origin Readiness
6. Upgrade `https://gateway.solanainternet.com` (Akash DSEQ `28688125`) to PR `#40` per Sections 2-4 above (keeping `sdl-live-backup-28688125.yaml` ready for 1-step rollback to `25427b3`).
7. Confirm `https://forevermagnet.sol.site` serves **only** the approved site tree and blocks shared `/site/*` routes on that origin (required for paid burner origin isolation).

### Phase 3 — Mainnet Publish & Rehearsal (after spend approval)
8. **Publish IQ Git Pages (~0.43-0.45 SOL fresh-wallet estimate; 0.50 SOL budgeted, ~3,265 txs):**
   From the extracted ZIP directory:
   ```sh
   iqgit -n mainnet init
   iqgit -n mainnet create forever-magnet --public
   iqgit -n mainnet add .
   iqgit -n mainnet commit -m "Publish Forever Magnet"
   iqgit -n mainnet push
   iqgit -n mainnet pages deploy
   iqgit -n mainnet pages status
   ```
   *(If `pages deploy` times out, check the deployment row and 0.20 SOL fee transfer before retrying — they are separate transactions.)*
9. **Paid Browser Rehearsal at `https://forevermagnet.sol.site` (~0.07414 SOL max wallet debit estimate; 0.10 SOL budgeted):**
   - Upload `mainnet-rehearsal.bin` (524,289 bytes).
   - Verify exact `0.002500005 SOL` (`2,500,005` lamports) atomic fee transfer to `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7` and unused burner refund.
   - Open archive share link in a fresh wallet-free browser -> verify downloaded SHA-256 matches `mainnet-rehearsal.bin`.
   - Run `verify-gateway.sh` against the new `/site/<SIG>/payload` URL on `https://gateway.solanainternet.com` (verify HTTP 206 cross-chunk range and HTTP 416 invalid range).
   - Export `.torrent` via **Links -> Save .torrent** -> open in qBittorrent with DHT/PEX/LSD disabled -> verify zero-peer download SHA-256 matches.
10. **SNS Cutover (only after Step 9 passes):**
    - Record previous SNS URL record on `forevermagnet.sol` for rollback, then point `forevermagnet.sol` to the verified Pages URL.
    - Keep the private GitHub repo private until source scrub & explicit visibility approval (`plan/iq-pages-launch.md`).
