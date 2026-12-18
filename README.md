# Forever Magnet

**Archive files on Solana, verify them with SHA-256, and download without connecting a wallet.**

Live app: **[https://forevermagnet.sol.site](https://forevermagnet.sol.site)**

Forever Magnet is an open-source static browser client and CLI for storing files on Solana through [IQLabs Code-In](https://github.com/IQCoreTeam/iqlabs-solana-sdk) and sharing them as verified archive links or standard BitTorrent `.torrent` HTTP web seeds. There is no backend server, database, or VPS to run: the static frontend deploys directly on IQ Pages (`forevermagnet.sol`), talks straight to Solana RPC, and defaults to our Solana Internet Gateway (`https://gateway.solanainternet.com`, with `https://gateway.iqlabs.dev` as fallback for supported reads) as a read cache, opt-in `/tpu/blast` relay, and BEP-19 HTTP web seed.

## What It Does

- **Walletless verified downloads:** Anyone with an archive share link (`?id=<signature>`) or BitTorrent v1 infohash can reconstruct the file in their browser with zero wallet extensions. Every block and reconstructed file is checked against its on-chain SHA-256 digest before saving.
- **Wallet-signed browser and CLI publishing:** Connect any Solana Wallet Standard wallet (Phantom, Solflare, Backpack) or compatible legacy wallet to compress blocks in-browser with WebAssembly and inscribe them through IQ Code-In. Automatically selects Solana `txv1` with `15,000 CU` on `post_chunk` transactions and opt-in `/tpu/blast` (auto-falling back to standard RPC) when active on the target cluster.
- **v7 Single-Session Reference Archives:** Catalog existing on-chain IQ Code-In inscriptions in 1 TX (~0.001 SOL, 0 re-upload) with `link-existing`, or publish large files as ONE single `txv1` session with `publish --single-session` (~0.00205 SOL/MiB, 12x cheaper than 256 KiB chunk splitting). Browser and CLI download via `${gateway}/media/<sourceSig>` (using binary-capable gateways like `gateway.solanainternet.com` for binary files such as `.gguf` and `.iso`) and strictly verify full SHA-256 against the signed on-chain manifest before saving.
- **BitTorrent web seeds.** A downloaded `.torrent` contains the original v1 info dictionary and a gateway URL. The production browser uses one payload object up to 512 KiB and an indexed tree for larger files. The gateway verifies chunks as it serves byte ranges.
- **Magnet startup.** For indexed uploads, the app checks the selected gateway’s metadata before adding a tracker. When a gateway only supports HTTP, download the `.torrent` from the archive page. Existing single-session models keep their `/media` and `/torrent` links.
- **Torrent conversion with infohash preservation:** Choose **Add torrent -> A magnet or .torrent** to ingest a public single-file v1 torrent from an existing IQ archive, HTTP web seed, WebRTC peers, or local file + metainfo, verify pieces, and publish an IQ-backed archive that keeps the original v1 infohash.
- **Zero-rent on-chain catalog:** New publications attach deterministic read-only reference keys to their manifest transaction so **Browse Torrents** and exact infohash search work via public RPC reads without allocating extra accounts.

## Architecture

```text
  [ Browser (Static IQ Pages on forevermagnet.sol) ]
     |-- Rust -> WASM Codec (627 KB gzip, Web Worker: Brotli / Deflate / Zstd + SHA-256)
     |-- Wallet Standard / CLI --> Solana RPC (IQ Code-In inline / linked / session, txv1)
     '-- Read & Verify ----------> Solana RPC (authoritative manifest + fallback reads)
                               --> IQ Gateway (gateway.solanainternet.com primary, gateway.iqlabs.dev fallback)
```

| Layer | Implementation | Role |
| --- | --- | --- |
| **Browser Codec** | `forevermagnet/codec` -> `forevermagnet-codec.wasm.gz` (`627 KB`, `627,277` B) | Rust-to-WASM (`wasm32-unknown-unknown`) lossless compression (`brotli`, `flate2`, `zstd`) running in `compression-worker.js` with SHA-256 verification. |
| **On-Chain Storage** | Solana + IQ Code-In (`@iqlabs-official/solana-sdk`, `txv1` `15k CU` + `/tpu/blast`) | Stores immutable archive blocks, v7 single-session references, manifest commitments, and optional raw web-seed objects. Supports `txv1` payloads (`3,600` chars/chunk vs `850` legacy) when active on-chain. |
| **Gateway Cache & Web Seed** | [IQ Gateway](https://github.com/IQCoreTeam/iq-gateway) (`https://gateway.solanainternet.com`, fallback `https://gateway.iqlabs.dev`) | Read cache for `/data/<sig>` blocks, `/media/<sourceSig>` v7 single-session delivery, opt-in `/tpu/blast` relay, catalog index refresh (`POST /table/<pda>/notify`), and [BEP-19](https://www.bittorrent.org/beps/bep_0019.html) HTTP web seeds. Browser verifies all bytes against signed Solana manifests and falls back on any mismatch or outage. |
| **Static Site Hosting** | IQ Pages (`forevermagnet/web/dist`) | Pure relative-URL static export with `iqpages.json` (`entry: "index.html"`), `skill.md`, `LICENSE.txt`, and `NOTICE.txt`, deployed via [IQ Git Pages](https://github.com/IQCoreTeam/iq-git-cli#pages) and routed at `forevermagnet.sol` / `forevermagnet.sol.site`. |
| **CLI & Agent Guide** | `forevermagnet/web/scripts/forever-magnet.ts` + `skill.md` | Terminal `find`, `download`, `publish` (`--single-session`), `link-existing`, and `list` commands sharing verification and Code-In logic with the browser app. |

## Formal Verification & Test Suite

Forever Magnet uses vendored [VibeStack](https://github.com/lalalune/vibestack/tree/v0.3.4) (`v0.3.4`, `specs-only` mode in `vibestack.json`) to model and prove archive recovery, gateway chunk verification, and static hosting invariants alongside Rust and TypeScript test suites.

| Gate | Command | Verified Baseline |
| --- | --- | --- |
| **VibeStack Formal Proofs & Specs** | `pnpm check` (Node 26 + Dafny 4.11) | `38/38` Dafny obligations proved across 3 specs (`archive` 24, `gateway` 4, `hosting` 10), `36,000` Quint simulated traces, `1,200` replay traces, `26` rules and `10` stories reconciled |
| **Rust Workspace Tests** | `cd forevermagnet && cargo test --workspace --locked` | `10/10` passed (codec, IQ client, archive/torrent handling) |
| **Web Typecheck & Unit Tests** | `cd forevermagnet/web && npm run typecheck && npm test` | `0` TS errors, `44/44` passed (`txv1` upload-fee recovery, `$WEIGHTS` fee tiers, Wallet Standard, gateway fallback/notify, v7 binary media guard, archive verification) |
| **Offline Surfpool E2E Rehearsal** | Local Surfpool + stock `IQCoreTeam/iq-gateway` | End-to-end browser publish, walletless SHA-256 reconstructed download, `.torrent` v1 infohash check, HTTP `200` full fetch, and HTTP `206` byte-range match |

Run the full verification suite locally:

```sh
# 1. VibeStack specs, Quint simulation/replay, and Dafny proofs (requires Node >=26, pnpm, Dafny 4.11)
pnpm install --frozen-lockfile
pnpm doctor
pnpm check

# 2. Rust workspace tests
cd forevermagnet
cargo test --workspace --locked

# 3. Web typecheck and unit tests
cd web
npm ci
npm run typecheck
npm test
```

## Quick Start

### 1. Local development & preview

Install Node `24.x` (recommended; Node `20.19+` or `22.12+` also supported) and a Rust toolchain with the `wasm32-unknown-unknown` target (plus `llvm-tools` or system `llvm-ar`):

```sh
rustup target add wasm32-unknown-unknown
rustup component add llvm-tools

cd forevermagnet/web
npm ci
VITE_FM_RPC_URL=http://127.0.0.1:19109 \
VITE_FM_RPC_WS_URL=ws://127.0.0.1:19110 \
VITE_FM_GATEWAY_URL=http://127.0.0.1:19136 \
npm run build
npm run preview
```

### 2. Offline Surfpool rehearsal

Point a local [Surfpool](demo/surfpool/README.md) ledger (loaded with the IQ Code-In program `9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs`) and a stock [IQ Gateway](https://github.com/IQCoreTeam/iq-gateway) at loopback ports, then inspect or stage the IQ Git Pages tree locally without spending Mainnet SOL:

```sh
cd forevermagnet/web

# Dry-run packaging plan (0 transactions written)
node --import tsx scripts/publish-local-site.ts --plan --git-tree

# Inscribe and verify the static IQ Git Pages tree on local Surfpool + loopback stock gateway
node --import tsx scripts/publish-local-site.ts --git-tree --gateway-port 19136
```

Publish a test file using a disposable local wallet, then open its `?id=<signature>` share link in a fresh walletless browser session to verify SHA-256 reconstruction and `.torrent` export. See [demo/surfpool/README.md](demo/surfpool/README.md) for the Surfpool setup and historical escrow probe harness.

### 3. Production static IQ Pages build (`gateway.solanainternet.com`)

Build the Mainnet export with Node 24 (`v24.18.0` compresses `forevermagnet-codec.wasm.gz` to `627,277` bytes, ~75 KB smaller than Node 26's zlib output). `forevermagnet/web/.env.production` already configures Mainnet (`gateway.solanainternet.com`, `weights.sol.site`, streamed web seeds, and `$WEIGHTS`-tiered paid uploads pinned to `https://forevermagnet.sol.site`):

```sh
cd forevermagnet/web
npm ci
npm run build

# Or pass explicit overrides (matching .env.production):
VITE_FM_GENESIS_HASH=5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d \
VITE_FM_RPC_URL=https://solana-rpc.publicnode.com \
VITE_FM_GATEWAY_URL=https://gateway.solanainternet.com \
VITE_FM_DONATION_ADDRESS=USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7 \
VITE_FM_SERVICE_FEE_RECIPIENT=USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7 \
VITE_FM_UPLOAD_FEE_ORIGIN=https://forevermagnet.sol.site \
VITE_FM_WEIGHTS_URL=https://weights.sol.site \
VITE_FM_STREAMED_WEB_SEEDS=1 \
npm run build

# Verify IQ Pages manifest, relative asset paths, and bundle size
node --import tsx scripts/publish-local-site.ts --plan --git-tree
```

See [forevermagnet/web/HOSTING.md](forevermagnet/web/HOSTING.md#forevermagnetsol-and-forevermagnetsolsite) for IQ Git Pages deployment (`iqgit -n mainnet pages deploy`), SNS `CNAME` + `Record.SOL`/`TXT` configuration for `forevermagnet.sol`, and RPC CORS preflight checks.

## Limitations & Security Notes

- **RPC history retention:** Archive recovery depends on a Solana RPC retaining the archive's Code-In transaction history. Default Mainnet builds use PublicNode and Solana's public RPC as best-effort fallbacks; visitors can configure custom live and archival RPCs (such as Old Faithful or Triton) in **Settings**.
- **Large files.** The paid browser uses the size of the original file to calculate its service fee. Network and storage costs depend on the number of objects and transactions. Source availability, browser storage, metadata size, gateway support and access to ledger history all matter. Publishing preserves the torrent identity. Existing clients need the new link or torrent file to learn about the added source.
- **`webtorrent` dependency audit (`forevermagnet/web`):** `npm audit --omit=dev` currently reports 5 advisories (4 high, 1 critical) in transitive Node-only tracker packages (`webtorrent -> torrent-discovery -> bittorrent-tracker -> ip` and `cross-spawn`). These Node tracker modules are excluded from the shipped Vite browser bundle; preserve the browser entrypoint and audit before introducing any server-side torrent client.
- **Network fees & optional service fee:** Browsing, searching, and downloading are free and require no wallet. Publishing pays standard Solana transaction/rent fees and IQ Code-In fees. Paid browser builds (`VITE_FM_SERVICE_FEE_RECIPIENT` + `VITE_FM_UPLOAD_FEE_ORIGIN`, requiring dedicated origin isolation where `/site/*` returns HTTP `404`) and the CLI (`scripts/forever-magnet.ts`) default to `0.005 SOL / MiB` paid to `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7`, with automatic `$WEIGHTS` (`9vv3fTog9tHyUV14QyxoRf1zT8WaerH7pLfCbYj6pump`, Token-2022) holder tiers: `100k+` gets `50% off` and `1M+` pays `0 SOL` app fee (Solana and IQ Code-In network fees still apply). Self-hosters and local dev can opt out in the CLI with `--no-fee` or `FM_NO_FEE=1`, or leave `VITE_FM_SERVICE_FEE_RECIPIENT` unset in custom web builds.

## Documentation

- [Static hosting, RPC settings, and `forevermagnet.sol` setup](forevermagnet/web/HOSTING.md)
- [Archive format and Rust reference tooling](forevermagnet/README.md)
- [VibeStack product stories and Quint/Dafny specifications](spec/index.md)
- [Terminal CLI and agent guide (`skill.md`)](.agents/skills/forever-magnet/SKILL.md)
- [Release checklist and Mainnet rehearsal steps](RELEASING.md)
- [Surfpool demo and probe settlement fixtures](demo/surfpool/README.md)
- [Contributing guide](CONTRIBUTING.md)

## Open Source, License, and Credits

Forever Magnet is developed in the open under the [MIT License](LICENSE). Contributions, issue reports, and archive/RPC compatibility improvements are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

This project incorporates and modifies the original ForeverMagnet code with permission from its author. See [NOTICE](NOTICE) for full provenance and third-party attributions (including the classic theme rules).
