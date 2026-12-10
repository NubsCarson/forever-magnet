# Static hosting and Solana RPC

The browser app builds into `dist/` with relative JavaScript, stylesheet and worker URLs. Stock IQ Gateway serves the static files from a site manifest at `/site/<signature>/`. Keep the trailing slash when serving from a directory. The browser talks to Solana RPC for archive verification and wallet writes. A compatible IQ Gateway on the same ledger caches archive blocks and serves IQ-backed web seeds.

The static export includes `skill.md` from the [agent guide](../../.agents/skills/forever-magnet/SKILL.md). **Help → Agent guide** opens the Markdown beneath the site path. Run the commands in the repository checkout.

From this directory, use Node 24.x (recommended; Node 20.19+ in the 20.x line and Node 22.12+ are also supported) and a Rust toolchain with the `wasm32-unknown-unknown` target. Note that Node 24's zlib compresses `forevermagnet-codec.wasm.gz` to `627,277` bytes (~75 KB smaller than Node 26), which saves on-chain IQ Pages chunks. The codec build accepts the Rust `llvm-tools` component or system `llvm-ar`. Set `AR_wasm32_unknown_unknown` to an explicit archiver path when needed.

```sh
npm ci
rustup target add wasm32-unknown-unknown
VITE_FM_RPC_URL=http://127.0.0.1:19109 \
VITE_FM_RPC_WS_URL=ws://127.0.0.1:19110 \
VITE_FM_GATEWAY_URL=http://127.0.0.1:19136 npm run build
npm run preview
```

**Download** opens a Code-In archive through `VITE_FM_RPC_URL`, reconstructs and checks it in the browser, and saves the selected file. The RPC must allow browser requests from the app origin and retain the inscription transactions and any linked history. No wallet is needed. The example builds a viewer. Set the expected genesis hash to enable wallet writes to a known network.

Use **Connect Wallet** in the header to connect a Wallet Standard Solana wallet (such as Phantom, Solflare, or Backpack) or a compatible legacy browser wallet. When multiple wallets are detected, the header opens a wallet chooser. It shows the selected address and a **Disconnect** action. By default the wallet signs the IQ Code-In browser uploads directly.

### Upload fees (browser & CLI)

Set `VITE_FM_SERVICE_FEE_RECIPIENT` to a funded Solana wallet on the build's pinned network to enable a Forever Magnet fee of 0.005 SOL per MiB (`5,000,000` lamports/MiB) of original file data, rounded up to a lamport. The browser shows the fee, maximum burner funding, and any first-time IQ account rent before authorizing a deposit. A resumed funding session keeps its saved quote. IQ account rent stays in the IQ accounts. The browser returns the burner's spendable remainder to the same funding wallet, less the return transaction fee. **Return unused funds** is available on the Publish page for an interrupted upload.

The CLI (`scripts/forever-magnet.ts`) and `/skill.md` agent guide default to the same `0.005 SOL / MiB` (`5,000,000` lamports/MiB) atomic fee paid to `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7` on archive finalization. Local dev and self-hosters can opt out explicitly with `--no-fee` or `FM_NO_FEE=1`.

The wallet signs a message to unlock its reusable, site- and network-specific burner and a transaction to fund it. For hosted paid uploads, set `VITE_FM_UPLOAD_FEE_ORIGIN` to the app's dedicated HTTPS origin, using scheme and hostname with no trailing slash. Verify that the hostname serves only the approved app and its assets. A vanity hostname on shared IQ Wide Web (`*.sol.site`) MUST block direct `/site/*` (and `/table/*`, `/api/*`) routes so arbitrary on-chain `/site/<txId>` trees cannot execute same-origin JS and access browser storage. Loopback development works without this setting. Keep using the same origin and browser profile to resume an interrupted upload. A paid upload collects the service fee atomically with its final Code-In manifest. An existing archive can be reused without creating an on-chain write.

## Archive links and magnet lookups

Share an archive URL with the `id` query parameter to open the verified archive and its download. The recipient can open it without a wallet.

**Browse Torrents** lists verified archives from the shared on-chain catalog reference. New uploads enter the board through their existing manifest transaction. Use **Links → List on board** to list a previously published archive. Browsing and exact infohash lookup are public reads.

Choose **Add torrent → A magnet or .torrent** to publish a new IQ-backed copy. The browser can recover an indexed source from Solana or fetch metadata and pieces through WebTorrent from HTTP web seeds and WebRTC peers. A source needs browser-accessible metadata and bytes. For a TCP-only swarm, download the original file in a native client and supply it alongside the .torrent. Conversion supports public single-file v1 payloads within the archive block limit, including imported torrent metadata. Automatic conversion stages the source in browser disk storage. File uploads read directly from the selected file in 256 KiB slices. Review the fee and approve the upload to receive the new inscription link.

## BitTorrent web seeds

**Get this torrent** opens the magnet in your registered torrent client. **Download** saves the original file in the browser. **Links → Save .torrent** exports verified metainfo with the gateway web seed. Open the exported file in qBittorrent for a peerless download. The full magnet URI on the archive page copies to the clipboard when clicked. The small magnet icons in Browse open the native magnet handler when the listing has enough metadata. On Surfpool, adding the HTTP .torrent URL directly to qBittorrent 5.0.0 retrieved both the metadata and payload. That client did not use the magnet's `xs` URL to acquire metadata. Both actions work without a wallet. Up to 512 KiB, new publications reuse a compatible raw block or add a raw object for stock gateway delivery. Larger publications can be downloaded in a browser, subject to its available memory. To serve them as streamed BitTorrent web seeds, set `VITE_FM_STREAMED_WEB_SEEDS=1` at build time and use a compatible IQ Gateway. The CLI enables this format with `--streamed-web-seed`. Older archives can discover seed manifests indexed by the file’s SHA-256 on the same ledger. **Links → Publish web seed** can add an indexed raw seed to an older eligible archive.

Day-1 launch defaults to `https://gateway.solanainternet.com` (with `https://gateway.iqlabs.dev` as secondary fallback), supporting single-object web seeds (`<=512 KiB`), `v7` single-session `/media/<sourceSig>` HTTP `206` web seeds, streamed chunked web seeds (`>512 KiB`, upstream [IQCoreTeam/iq-gateway#40](https://github.com/IQCoreTeam/iq-gateway/pull/40)), and opt-in `/tpu/blast` for `txv1` uploads. Operators who want to self-host can follow the Akash path in [`plan/gateway/akash-solanainternet-upgrade/README.md`](../../plan/gateway/akash-solanainternet-upgrade/README.md) and point **Settings** or `VITE_FM_WEB_SEED_GATEWAY_URL` at their gateway.

The browser uses the primary IQ Gateway from **Settings** or the build fallback `VITE_FM_WEB_SEED_GATEWAY_URL`. The gateway must serve the same Solana ledger as the app. When you select **Save .torrent**, the app checks the raw bytes and a byte-range response from the stock `/site` endpoint. It preserves the exact v1 info dictionary and places the web seed URL outside it. **Publish .torrent URL** optionally writes the metainfo and a separate site manifest, then verifies the gateway serves matching bytes. Paste that HTTPS URL into a compatible BitTorrent client to download, or into Forever Magnet to open the archive. A loopback URL works only on the test machine. [BitTorrent web seeds](https://www.bittorrent.org/beps/bep_0019.html)

The first read can be slow while a stock gateway reconstructs the raw object from transaction history. The 64 KiB Surfpool fixture took about 53 seconds on a cold stock gateway. The browser allows up to 75 seconds for the first response and 15 seconds of inactivity between chunks. If the gateway times out or is temporarily unavailable, retry with **Verify .torrent** or **Verify .torrent URL**. The browser keeps confirmed receipts so rechecking can reuse them.

New streamed archives use the generic IQ site chunk index. The gateway sees a standard file entry and raw chunks. The original BitTorrent info dictionary is stored separately, so the payload needs only one stored copy and imported torrents keep their infohash. Raw chunks can cost more to inscribe than compressed legacy archive blocks. The tree adds index levels as files grow. Large new torrents use adaptive piece sizes to stay within the v1 metainfo budget. Browser disk space, transaction costs, RPC performance, and client compatibility determine what can be transferred in practice.

Older archives written with the original streamed marker remain readable in the browser and CLI. Their old web-seed URLs require the retired format, so a generic gateway needs a new generic publication for peerless BitTorrent delivery.

For larger local Surfpool tests, start the loopback gateway with `SOLANA_ASSET_READ_RPS=30`. The default IQ SDK session reader fetches two transactions per second, which can exhaust the request timeout while reconstructing a cold manifest with hundreds of references.

### Solana transaction v1, `15k CU`, and opt-in `/tpu/blast`

A new paid browser upload or CLI publication uses the IQ SDK's v1 profile for payload and index objects when the selected RPC reports the activation gate. `txv1` `post_chunk` transactions request `15,000 CU` and can submit batches through an opt-in `/tpu/blast` relay (`VITE_FM_TPU_RELAY_URL`, `--tpu-relay`, or the Settings toggle), automatically falling back to standard RPC on any non-2xx, network, or partial rejection. On `https://gateway.solanainternet.com`, `tpuRelayUrl` defaults to `https://gateway.solanainternet.com/tpu/blast`. The wallet deposit, refund, and final archive transaction stay on the legacy path for approval and atomic fee settlement. Resuming a pre-upgrade paid upload keeps the original transaction profile and quote. Larger v1 transactions reduce chunk count. The Forever Magnet fee remains based on original file bytes.

## Pages packaging

The export includes root `iqpages.json` with `index.html` as its entry. The contents of `dist/` are the IQ Git site tree. The local `--git-tree` proof exercises the IQ Git tree structure and blob encoding through stock IQ Gateway. [IQ Git Pages format](https://github.com/IQCoreTeam/iq-git-cli#pages)

## `forevermagnet.sol` and `forevermagnet.sol.site`

Use the SNS name as the entry point to a reviewed IQ Git Pages release. The local Surfpool manifest rehearses the same static site format. Launch requires a Mainnet IQ Git Pages deployment (`iqgit -n mainnet pages deploy`) and the domain owner's approval to configure the SNS records.

1. Prepare the Mainnet browser build for the actual HTTPS origin (leave `VITE_FM_SERVICE_FEE_RECIPIENT` and `VITE_FM_UPLOAD_FEE_ORIGIN` unset for the Day-1 stock-gateway build; set `https://forevermagnet.sol.site` only for the paid `pages-paid-streaming` build after step 2 passes). Test RPC CORS against that origin and complete the [Mainnet rehearsal](../../RELEASING.md#mainnet-rehearsal-for-archives) once approved.
2. **Origin-isolation prerequisite (`iq-wide-web` `/site/*`):** Live `iq-wide-web` (`browser.iqlabs.dev`) currently excludes `/site/*` (as well as `/table/*` and `/api/*`) from its `*.sol.site` host-routing middleware matcher (`src/proxy.ts`). Until `iq-wide-web` blocks direct `/site/*` requests on `*.sol.site` hosts (or the paid origin is hosted on a dedicated isolated vhost/CDN), arbitrary on-chain `/site/<txId>` trees could run on the same origin and share `localStorage` with the paid upload burner. Do **not** open paid uploads on `https://forevermagnet.sol.site` until `GET https://forevermagnet.sol.site/site/<anyTxId>` is confirmed blocked (`404`).
3. Configure `forevermagnet.sol` for live IQ Pages (`*.sol.site`) routing using the repo's commit-table PDA `commitTablePda(owner, "forever-magnet")` (`git_commits:<owner>:forever-magnet`, printed by `iqgit -n mainnet pages status`):
   - **DNS / Sol.site CNAME** (via sns.id *Configure Sol.site*): `CNAME` → `sns.iqlabs.dev`
   - **SNS pointer record** (**required for `/sns/tls-check` and `iq-wide-web` host routing**): set `Record.SOL` (preferred) or `Record.TXT` (fallback) to `commitTablePda(owner, "forever-magnet")`.
   - **Do NOT rely on `Record.Url` for `.sol.site`:** Setting `Record.Url` to `https://gateway.iqlabs.dev/site/<sig>/index.html` **fails** IQ Gateway's `/sns/tls-check` (`403 Forbidden`) and `iq-wide-web`'s `*.sol.site` host router, and pins one static tree instead of following `iqgit push`. `Record.Url` is legacy / Brave native `.sol` resolution only.
4. Verify `GET https://gateway.iqlabs.dev/sns/forevermagnet.sol/record` returns the expected commit-table `pointer` and `GET https://gateway.iqlabs.dev/sns/tls-check?domain=forevermagnet.sol.site` returns `200`, then open `https://forevermagnet.sol.site/`, verify `GET https://forevermagnet.sol.site/site/invalid` is blocked (`404`), copy an archive link, open it in a wallet-free browser, and verify the downloaded bytes. [IQ Gateway resolver](https://gateway.iqlabs.dev/sns/forevermagnet.sol/record) · [SNS web resolution](https://guide.sns.id/domain-name/web-resolution.html) · [IQ Gateway integration](https://github.com/IQCoreTeam/iq-gateway#sns--solsite-integration)

## Direct RPC configuration

Serve the static export from any HTTPS origin with these build settings.

| Setting | Purpose |
| --- | --- |
| `VITE_FM_RPC_URL` | Browser-accessible live Solana JSON-RPC for reads and wallet transactions |
| `VITE_FM_RPC_WS_URL` | Optional browser-accessible WebSocket for transaction confirmation |
| `VITE_FM_GENESIS_HASH` | Expected genesis hash of the selected network. Required for browser wallet writes. The app verifies the live RPC against it before asking for a signature. |
| `VITE_FM_HISTORY_RPC_URL` | Optional archival JSON-RPC for missing Code-In transactions and signature history. Pinned mainnet builds with a remote HTTPS primary default to Solana’s public RPC for reads. The browser checks fallback genesis before use. |

### Visitor connection settings

**Settings** lets visitors supply a live Solana RPC, its optional WebSocket URL, an archive RPC, and an optional IQ Gateway. Overrides are saved in the visitor's browser for this app path and network. **Restore defaults** clears the override. The app checks that the live and archive RPCs share the site's configured network before saving them. Wallet actions still require the site's pinned genesis hash.

The live RPC in **Settings** submits all wallet and burner inscriptions. The archive RPC serves historical reads. The IQ Gateway settings select the read cache and optional web-seed host. Changing those gateway settings does not change where transactions are sent.

Set `VITE_FM_GATEWAY_URL` for the default read gateway. A Mainnet build defaults to `https://gateway.solanainternet.com` with `https://gateway.iqlabs.dev` as a secondary read fallback, and defaults `VITE_FM_TPU_RELAY_URL` to `https://gateway.solanainternet.com/tpu/blast` when using `gateway.solanainternet.com`. Use the loopback gateway for a Surfpool build. Visitors can set a primary URL, toggle `/tpu/blast`, and order alternatives in **Settings**, and can explicitly route BitTorrent web seeds through their primary gateway (or clear the primary gateway to disable web seeds and read through RPC alone). Confirmed catalog and web-seed writes send best-effort `POST <gateway>/table/<tablePda>/notify` notifications to configured gateways so cached indexes refresh promptly. The app uses gateway data for verified archive blocks, `v7` `/media/<sourceSig>` payloads, and catalog index hints, and uses RPC for signed transaction verification.

The optional IQ Gateway is a read cache for archive blocks. The app gets the signed archive manifest from Solana RPC and checks each block against it. If the cache is unavailable or returns different bytes, the app reads the block through RPC. [IQ Gateway API](https://gateway.iqlabs.dev/docs)

For the local demo, use `http://127.0.0.1:19137` as the **Primary gateway** for streamed payloads. The stock gateway on port `19136` serves single-object seeds. The browser uses the same Surfpool ledger through RPC port `19109` for archive manifests and wallet operations.

### Archive catalog

An exact v1 infohash lookup scans confirmed signatures at a deterministic read-only Solana reference, with the same-network archive RPC available for older results. The reference is attached to the normal IQ manifest transaction for new publications. It allocates no account and creates no table. The browser validates the underlying Code-In manifest and infohash before it offers a match. Before publication it also checks file size and SHA-256. [Solana reference keys](https://docs.solanapay.com/spec#reference)

Use the search box with a magnet or v1 infohash to open a matching archive. Older archives can be listed from their **Links** tab or the terminal. That writes a small IQ Code-In reference with the applicable IQ and Solana fees. Existing inscription links open directly even when the catalog cannot find them. A miss is bounded by the history and candidates the configured RPCs return.

### PublicNode and Old Faithful

A Mainnet-pinned Pages build defaults to PublicNode for live Solana RPC and IQ Gateway (`gateway.solanainternet.com`, falling back to `gateway.iqlabs.dev`) for reads that the browser can verify against confirmed archive data. The app uses Solana's public Mainnet RPC as a best-effort fallback. Wallet transactions still go to the configured live RPC. Older archives may need a visitor-provided archive RPC with matching genesis and indexed history. Verify the browser can reach the public defaults from the final HTTPS origin. [PublicNode's Solana endpoints](https://solana.publicnode.com/) · [Old Faithful RPC methods](https://docs.old-faithful.net/references/rpc-methods)

Old Faithful can serve missing transactions once the necessary epochs and `getGenesisHash` are available. Session-based Code-In objects also use `getSignaturesForAddress`, with account state read from the live RPC. An Old Faithful fallback for those signature lookups needs a GSFA address index spanning the relevant history and standard Solana signature records. A transaction-only node still helps linked Code-In reads. [Old Faithful's RPC setup](https://docs.old-faithful.net/usage/rpc-server)

Check CORS from the app origin. The native Old Faithful server tested here did not answer browser preflights. A static IQ Pages build needs an HTTPS archive endpoint that allows requests from its origin.

Solana Vibe Station's public `/historical` endpoint returned standard address-history pages and old transaction bodies in a bounded mainnet test. That route does not implement `getGenesisHash`. A local relay can verify genesis through the provider's base URL and route archived requests to `/historical`. The test did not establish capacity or retention for a public release. [Vibe Station historical RPC](https://docs.solanavibestation.com/api-reference/historical.md)

For a managed Triton endpoint, allow the exact frontend origin and use browser access without a backend token. Treat all `VITE_` values as public. Test actual `getTransaction` calls from the app origin and at the oldest slot your releases need. Solana's anonymous shared endpoint is rate-limited. See [Triton authentication](https://docs.triton.one/security/authentication#allowed-origins-frontend) and [Solana RPC selection](https://solana.com/docs/rpc/providers).

For a Pages build, test recent and old transactions and WebSocket confirmation from its HTTPS origin. Anonymous RPCs can prune older transaction history. Code-In and Solana transaction fees apply even with free RPC access. [Solana public endpoint limits](https://solana.com/docs/references/clusters)

The [Mainnet rehearsal checklist](../../RELEASING.md#mainnet-rehearsal-for-archives) covers the HTTPS origin, archival RPC preflight, wallet approval, and wallet-free recovery.

### Local Mainnet rehearsal profile

Copy [`.env.mainnet-rehearsal.example`](.env.mainnet-rehearsal.example) to `.env.mainnet-rehearsal.local` in `forevermagnet/web`. The file is ignored by Git. Keep the Surfpool configuration in its existing profile. The template pins Mainnet. The app selects its public RPC defaults and IQ Gateway when no endpoints are supplied. Visitors can set overrides in Settings.

- Set `FM_REHEARSAL_ORIGIN` to the intended HTTPS origin. If the app lives under a path such as `/forever-magnet/`, record that URL for the rehearsal and use just its origin for RPC CORS checks.
- Record a disposable wallet's public address in `FM_REHEARSAL_TEST_WALLET` and the total rehearsal budget in `FM_REHEARSAL_MAX_SPEND_LAMPORTS`. The budget is an operator limit. Keep wallet credentials in the wallet.
- For the paid rehearsal, set `VITE_FM_SERVICE_FEE_RECIPIENT` to the approved Mainnet public key and `VITE_FM_UPLOAD_FEE_ORIGIN` to the dedicated `FM_REHEARSAL_ORIGIN`.

Run the profile check from `forevermagnet/web` without network requests. It validates the archive profile offline.

```sh
node --env-file=.env.mainnet-rehearsal.local --import tsx scripts/check-rehearsal-rpc.ts --config-only
```

When preparing the reviewed artifact, keep the output separate from the Surfpool build.

```sh
npm run build -- --mode mainnet-rehearsal --outDir dist-mainnet-rehearsal
```

Surfpool signatures exist only on the local simulated ledger. Use an archive RPC serving that same ledger for local fallback tests. Old Faithful's public archives contain Solana mainnet data.

Set `VITE_FM_DONATION_ADDRESS` to show a public Solana address in the donation footer and a copy button in **About**.

## Optional local site inscription

With offline Surfpool on port 19109 and a stock IQ Gateway pointed at that ledger, inscribe and verify the static export. The example uses the demo's stock gateway port.

```sh
node --import tsx scripts/publish-local-site.ts --git-tree --gateway-port 19136
```

The script uses a new simulated wallet, inscribes each static file, then inscribes an IQ Gateway manifest. It checks the site's normalized manifest, response MIME types and exact asset bytes. Use `--gateway-port` for a different loopback HTTP port or `--report PATH` to save its JSON evidence. If gateway verification fails after the manifest was written, rerun with `--verify SIGNATURE` to check it without writing another inscription.

For a redesign of an existing local site, pass `--reuse PREVIOUS_SIGNATURE`. The script checks the previous manifest and reuses only files with the same path, MIME type, and exact bytes. It publishes a new manifest and verifies the whole site.

The publisher writes the IQ Git tree format to Surfpool. Open `/site/<signature>/index.html` to exercise the IQ Git Pages entry URL. Use `--plan --git-tree` to inspect the export without writing a transaction.

The manual Surfpool build sets `VITE_FM_SURFPOOL_WALLET=1` and pins the simulator genesis and RPC. At `http://127.0.0.1:19114`, **Connect test wallet** creates a disposable account in this tab and funds it with 10 local test SOL when its balance is below 1 SOL. Reloading the tab keeps the account. The wallet checks Surfpool again before each signature and asks for confirmation before signing a transaction. Leave this build flag unset when preparing Pages assets.
