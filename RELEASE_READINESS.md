# Forever Magnet Release Readiness Report

**Status:** Ready for human sign-off (0 Mainnet SOL spent, 0 writes, 0 pushes, repo remains private)
**Repository:** `NubsCarson/forever-magnet` (`main` @ `1bb5f70`, local branch `release/stock-gateway-readiness` @ `a0a66c5`)
**Launch Strategy:** Stock `https://gateway.iqlabs.dev` Day-1 launch (zero self-hosted gateway ops or server bills). Single-object HTTP web seeds (`<=512 KiB`) and walletless browser downloads of larger archives work out of the box; `>512 KiB` streamed HTTP web seeding is already implemented in upstream `IQCoreTeam/iq-gateway#40` (`OPEN`) and will unlock automatically on `gateway.iqlabs.dev` once merged (optional self-hosted Akash path remains documented in `plan/gateway/akash-solanainternet-upgrade/README.md`).

## 1. Dry-Run Safety Attestation

- **Mainnet transactions signed:** `0` (`signed: 0`)
- **Mainnet transactions submitted:** `0` (`submitted: 0`)
- **Mainnet SOL spent:** `0`
- **Git pushes performed:** `0`
- **GitHub repository visibility changes:** `0` (remains private)
- **Private keys read or logged:** `0`
- **Local git commit author/committer:** `NubsCarson <nubs@nubs.site>` on `c365b83` and `a0a66c5` (`README.md`, `forevermagnet/web/HOSTING.md`)

## 2. Full Verification Suite Scorecard

| Check | Scope / Command | Result | Details |
| --- | --- | --- | --- |
| VibeStack install | `pnpm install --frozen-lockfile` (`Node v26.13.0`, `pnpm 9.12.3`) | PASS | Clean lockfile install + `vibestack link` |
| VibeStack doctor | `pnpm doctor` | PASS | Exit code `0`, `Dafny 4.11` detected |
| VibeStack proofs & spec | `pnpm check` | PASS | `next: all green`: 38 laws across 3 specs (`archive` 24, `gateway` 4, `hosting` 10), 36,000 simulated traces, 1,200 replay traces, 38/38 Dafny obligations proved, 26 rules and 10 stories reconciled |
| Rust workspace tests | `cd forevermagnet && cargo test --workspace --locked` (`rustc 1.97.1`) | PASS | `10 passed, 0 failed` |
| WASM codec build | `node --import tsx scripts/build-codec.ts` (`wasm32-unknown-unknown`) | PASS | Built `public/forevermagnet-codec.wasm.gz` (`627,277` bytes) |
| Web dependencies | `cd forevermagnet/web && npm ci` | PASS | Clean frozen install (see security audit note below) |
| Web TypeScript check | `npm run typecheck` (`tsconfig.json` + `tsconfig.worker.json`) | PASS | 0 errors |
| Web unit tests | `npm test` | PASS | `12 passed, 0 failed` (includes `txv1` upload-fee recovery, Wallet Standard, gateway fallback/notify) |
| Web production build | `VITE_FM_GENESIS_HASH=5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d VITE_FM_GATEWAY_URL=https://gateway.iqlabs.dev VITE_FM_DONATION_ADDRESS=USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7 npm run build` | PASS | Built in `1.32s`: `20` files, `1,963,066` uncompressed bytes |
| IQ Pages export check | `node --import tsx scripts/publish-local-site.ts --plan --git-tree` | PASS | Verified `index.html`, `iqpages.json` (`entry: "index.html"`), `compression-worker.js`, `forevermagnet-codec.wasm.gz`, `skill.md`, `LICENSE.txt`, `NOTICE.txt`, and all relative asset paths |
| Surfpool demo typecheck | `cd demo/surfpool && npm ci && npm run typecheck` | PASS | 0 vulnerabilities, 0 errors |
| Mainnet RPC + CORS preflight | `node --import tsx scripts/check-rehearsal-rpc.ts --origin https://forevermagnet.sol.site` | PASS | Read-only Mainnet genesis + `liveAccess: "cross-origin"` verified |

**Dependency audit note (`npm audit --omit=dev` in `forevermagnet/web`):** Reports 5 advisories (4 high, 1 critical) via `webtorrent` -> `torrent-discovery` -> `bittorrent-tracker` -> `ip` and `cross-spawn`. As documented in `plan/macbook-launch-handoff.md`, these Node-only tracker packages are absent from the Vite browser bundle; keep the browser entrypoint and review before introducing any server-side torrent client.

## 3. Local Offline Surfpool + Stock IQ Gateway E2E Rehearsal

Executed 100% locally and offline on dedicated ephemeral loopback ports (`65182` RPC, `65183` WS, `65184` stock IQ Gateway, `65185` static HTTP preview; zero collision with port `65181`). All temporary processes and directories were stopped and verified clean (`0` listeners on `65182-65185`).

- **Offline ledger:** Surfpool `1.9.0` (`--offline --genesis-hash EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`), loaded IQ Code-In ELF `9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs` (`755,056` bytes) via `surfnet_writeProgram`
- **Local gateway:** Unmodified upstream stock `IQCoreTeam/iq-gateway` (`b39abf7`) pointed at `http://127.0.0.1:65182`
- **Session 1 (Browser publish via Wallet Standard):**
  - Ephemeral publisher wallet: `c12yUbVtvF8SacgSP8iueCsDudzD8bG57n9RBtjtyoE` (5 simulated SOL)
  - Payload: `forever-magnet-release-note.txt` (`2,359` bytes, compressed stored block `302` bytes via WASM codec, SHA-256 `8c9b1e4c8f58ffebe56accc2771080138409c701171b2220d47e7968c4cbec0c`)
  - Confirmed Surfpool archive inscription: `7YV9Sy4yMVuPHfJ784mNSxuZbVt4FVhQKJzrmqszriLdwVGXcgF1fBx9FjxCuP1ayNNdY9TC3AAewL6tAmoskcP`
  - BitTorrent v1 Infohash: `0bf326c6a4bbeb19fee048bda10a8d720cd1402e`
- **Session 2 (Fresh walletless browser context):**
  - Opened share link `http://127.0.0.1:65185/?id=7YV9Sy4yMVuPHfJ784mNSxuZbVt4FVhQKJzrmqszriLdwVGXcgF1fBx9FjxCuP1ayNNdY9TC3AAewL6tAmoskcP` with zero wallet extensions registered (`[Connect Wallet]` displayed)
  - Walletless Solana RPC download reconstructed `2,359` bytes with exact SHA-256 match (`8c9b1e4c8f58ffebe56accc2771080138409c701171b2220d47e7968c4cbec0c`) and displayed `Verified download`
  - Exported `forever-magnet-release-note.txt.torrent` (`261` bytes, `<=512 KiB` stock gateway web seed):
    - Parsed bencode `info` dictionary SHA-1 matched `0bf326c6a4bbeb19fee048bda10a8d720cd1402e`
    - `url-list` pointed to `http://127.0.0.1:65184/site/7YV9Sy4yMVuPHfJ784mNSxuZbVt4FVhQKJzrmqszriLdwVGXcgF1fBx9FjxCuP1ayNNdY9TC3AAewL6tAmoskcP/payload.bin`
    - Independent HTTP `200` GET matched original SHA-256 and HTTP `206` byte-range request (`Range: bytes=0-63`) returned exact 64-byte slice
- **Verified screenshots (visually inspected, non-blank `1280x860`):**
  - Publish UI: `/Users/nubs/.gemini/antigravity/brain/7d36b870-6e8d-40cc-b957-b7806988fab0/screenshots/forever-magnet-publish.png` (`81 KB`)
  - Walletless Download + `.torrent` UI: `/Users/nubs/.gemini/antigravity/brain/7d36b870-6e8d-40cc-b957-b7806988fab0/screenshots/forever-magnet-download.png` (`133 KB`)

## 4. 0-SOL Mainnet Dry-Run Publish Quote (`forevermagnet.sol`)

All Mainnet figures below were computed strictly read-only at `2026-12-03T04:36:55Z` against `https://solana-rpc.publicnode.com` (observed slot `476,839,226`, genesis `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`, `signed: 0`, `submitted: 0`).

### 4.1 Read-Only SNS and Mainnet Account Checks

| Target | Observed State | Notes |
| --- | --- | --- |
| `forevermagnet.sol` SNS Name Account | Exists (`9Lg24ZTmnLvUyHjKGfS5UueeHjrRWBsyfVezQBFUedsv`) | Owner: `Axo6KLwdT9ecCMMT3DMQTh67xxoiGdpusJwZdVoGJGLW` |
| SNS Records (`SOL`, `TXT`, `Url`, `CNAME`) | All unset | Clean slate for IQ Pages SNS configuration after approval |
| `GET https://gateway.iqlabs.dev/health` | HTTP `200` | `status: ok`, `mode: multi`, `118,953` cached entries |
| `GET https://gateway.iqlabs.dev/sns/forevermagnet.sol/record` | HTTP `404` | No IQ record configured on `forevermagnet.sol` yet |
| `GET https://gateway.iqlabs.dev/sns/tls-check?domain=forevermagnet.sol.site` | HTTP `403` | `no pointer record` (expected until `Record.SOL`/`TXT` is set) |
| `GET https://forevermagnet.sol.site/site/invalid` | HTTP `404` (`Caddy`) | Re-verify `404` after `CNAME -> sns.iqlabs.dev` before enabling paid uploads |
| `txv1` Feature Gate (`txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL`) | ACTIVE on Mainnet | Activated at slot `447,120,000` |
| Treasury / Donation Wallet (`USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7`) | Funded system account | `0.09739836 SOL` (`97,398,360` lamports), owner `11111111111111111111111111111111` |
| Upstream `IQCoreTeam/iq-gateway#40` | `OPEN` | "Serve verified chunked files through IQ Gateway site routes" (unlocks `>512 KiB` HTTP web seeds on merge) |

### 4.2 Live Mainnet Rent Floors Used in Quote

- System 0-byte rent floor: `650,240` lamports (`0.00065024 SOL`)
- First-use IQ accounts (`CODE_ACCOUNT` `22,062,440` + `USER_INVENTORY` `22,052,280` + `USER_STATE` `6,471,920`): `50,586,640` lamports (`0.05058664 SOL`)
- Session account rent (`94` bytes): `1,127,760` lamports (`0.00112776 SOL`)
- Base single-signature network fee: `5,000` lamports (`0.000005 SOL`)

### 4.3 Production Pages Bundle Cost (`20` files, `1,963,066` uncompressed bytes)

The table below compares publishing the exact stock-gateway Mainnet export (`forevermagnet/web/dist`) under **`txv1`** (`V1_TX_PROFILE`: `3,600` encoded chars/chunk, `3,400` inline max) versus **`legacy`** (`LEGACY_TX_PROFILE`: `850` encoded chars/chunk, `700` inline max).

| Metric / Cost Component | `txv1` (`V1_TX_PROFILE`) | `legacy` (`LEGACY_TX_PROFILE`) |
| --- | ---: | ---: |
| Static bundle files | `20` | `20` |
| Uncompressed bundle bytes | `1,963,066` | `1,963,066` |
| Object mode breakdown (inline / linked / session) | `6 / 5 / 9` | `1 / 7 / 12` |
| Asset chunks (`iqgit-blob:` base64) | `736` | `3,090` |
| Asset transactions | `750` | `3,109` |
| Site tree + repo/Pages overhead transactions | `18` (`3` tree + `15` setup) | `23` (`8` tree + `15` setup) |
| **Total Mainnet transactions** | **`768`** | **`3,132`** |
| One-time IQ Pages registration fee | `0.20000000 SOL` | `0.20000000 SOL` |
| IQ Code-In protocol fees (assets + tree) | `0.06900000 SOL` | `0.08500000 SOL` |
| Session rent (`1,127,760` lamports per session object) | `0.01014984 SOL` | `0.01353312 SOL` |
| Repo list + commit table rent estimate | `0.03717000 SOL` | `0.03717000 SOL` |
| First-use IQ account rent allowance | `0.05058664 SOL` | `0.05058664 SOL` |
| Base network fees (`5,000` lamports/tx) | `0.00384000 SOL` | `0.01566000 SOL` |
| **Fresh-wallet first-publish total** | **`0.37074648 SOL`** | **`0.40194976 SOL`** |
| **Subsequent full redeploy (existing wallet + Pages)** | **`0.08292484 SOL`** | **`0.11412812 SOL`** |

**Tooling note:** Mainnet `txv1` is active (slot `447,120,000`) and reduces publication volume by `75.5%` (`768` vs `3,132` transactions, saving `0.03120328 SOL`). However, the currently pinned `@iqlabs-official/iq-git-cli@0.1.12` uses the legacy SDK write path (`~0.402 SOL`), while a `txv1`-enabled `@iqlabs-official/solana-sdk@0.3.7` publisher achieves the `~0.371 SOL` quote. Budget **`0.50 SOL`** on the publishing wallet to cover either path plus headroom.

### 4.4 Exact Production Export Manifest (`20` files, `1,963,066` bytes)

| File | Bytes | `txv1` Chunks (Mode / Txs) | `legacy` Chunks (Mode / Txs) | SHA-256 (prefix) |
| --- | ---: | ---: | ---: | --- |
| `forevermagnet-codec.wasm.gz` | `627,277` | `233` (session / `234`) | `984` (session / `985`) | `f260c8e418b2` |
| `assets/index-DMB2Hyms.js` | `353,283` | `131` (session / `132`) | `555` (session / `556`) | `70b4eaf2fd67` |
| `assets/index.browser.esm-DnU-3CIT.js` | `266,782` | `99` (session / `100`) | `419` (session / `420`) | `bd3530f59793` |
| `assets/webtorrent.min-W6MQA3ou.js` | `218,795` | `82` (session / `83`) | `344` (session / `345`) | `b56acf137cae` |
| `assets/browser-DsRLp240.js` | `163,838` | `61` (session / `62`) | `258` (session / `259`) | `6cfd0d87bb19` |
| `assets/writer-DnN0vknF.js` | `101,942` | `38` (session / `39`) | `160` (session / `161`) | `56fca98590fc` |
| `forever-magnet-engraved.webp` | `84,290` | `32` (session / `33`) | `133` (session / `134`) | `a78fbc607012` |
| `assets/index-Yg4LuQqH.css` | `47,184` | `18` (session / `19`) | `75` (session / `76`) | `0bed96081662` |
| `assets/contract-N5K47_d2.js` | `41,571` | `16` (session / `17`) | `66` (session / `67`) | `ce28f9f853e3` |
| `assets/dist-BMV0AVj4.js` | `20,830` | `8` (linked / `9`) | `33` (session / `34`) | `809f2827178f` |
| `assets/session_speed-B1HZMVbF.js` | `13,338` | `5` (linked / `6`) | `21` (session / `22`) | `2630f0358ee4` |
| `assets/upload-fee-BqSrzwzz.js` | `10,699` | `4` (linked / `5`) | `17` (session / `18`) | `70edcb028f11` |
| `skill.md` | `4,689` | `2` (linked / `3`) | `8` (linked / `9`) | `010361ceaae1` |
| `compression-worker.js` | `2,592` | `1` (linked / `2`) | `5` (linked / `6`) | `4c033abbc97d` |
| `assets/utils-km2frqSn.js` | `1,781` | `1` (inline / `1`) | `3` (linked / `4`) | `7400b0397756` |
| `forever-magnet.svg` | `1,175` | `1` (inline / `1`) | `2` (linked / `3`) | `45abba21718b` |
| `LICENSE.txt` | `1,103` | `1` (inline / `1`) | `2` (linked / `3`) | `40234ddd13b1` |
| `NOTICE.txt` | `1,084` | `1` (inline / `1`) | `2` (linked / `3`) | `d86d9b868774` |
| `index.html` | `652` | `1` (inline / `1`) | `2` (linked / `3`) | `3a9db4ba9292` |
| `iqpages.json` | `161` | `1` (inline / `1`) | `1` (inline / `1`) | `ba1e8b5a7e02` |

## 5. Remaining Human Sign-Off Items (Before Mainnet Launch / Public Repo)

1. **Git branch merge:** Review local branch `release/stock-gateway-readiness` (`a0a66c5`, 2-file doc polish in `README.md` and `forevermagnet/web/HOSTING.md`), merge into `main`, and push when ready.
2. **Mainnet IQ Git Pages spend approval:** Approve funding (~`0.50 SOL` budget covering `0.371 SOL` `txv1` or `0.402 SOL` legacy `iq-git-cli@0.1.12`) and run `iqgit -n mainnet` (`init`, `create forever-magnet --public`, `add .`, `commit`, `push`, `pages deploy`, `pages status`) from a clean directory containing only the reviewed `forevermagnet/web/dist/` export.
3. **SNS configuration (`forevermagnet.sol`):** Using owner wallet `Axo6KLwdT9ecCMMT3DMQTh67xxoiGdpusJwZdVoGJGLW`, set `CNAME -> sns.iqlabs.dev` and `Record.SOL` (or `Record.TXT`) -> `commitTablePda(owner, "forever-magnet")` (do NOT use `Record.Url`), then confirm `GET https://gateway.iqlabs.dev/sns/tls-check?domain=forevermagnet.sol.site` returns HTTP `200`.
4. **Origin-isolation gate (only if enabling paid browser uploads later):** After `forevermagnet.sol.site` resolves via `iq-wide-web`, confirm `GET https://forevermagnet.sol.site/site/invalid` still returns HTTP `404` before switching from the Day-1 stock-gateway build to a paid build with `VITE_FM_SERVICE_FEE_RECIPIENT` + `VITE_FM_UPLOAD_FEE_ORIGIN`.
5. **Public GitHub visibility scrub:** Complete the remote branch cleanup (`origin/pr/fix-upload-fee-txv1` merged, `origin/qa/macbook-launch` binary ZIP staging branch, review `origin/codex/forever-magnet-slot-hints` and `origin/archive/direct-rpc-seed-demo`), review internal Akash DSEQ notes in `plan/gateway/akash-solanainternet-upgrade/` and GitHub issues/PRs/Actions logs per `plan/iq-pages-launch.md`, and approve flipping `NubsCarson/forever-magnet` public only after manual Mainnet smoke testing passes.
