# Static hosting and Solana RPC

The browser app builds into `dist/` with relative JavaScript, stylesheet and worker URLs. Any static HTTP host can serve the export. The browser talks to Solana RPC for archive reads and wallet writes. IQ Gateway can also serve the static files from a site manifest at `/site/<signature>/`. Keep the trailing slash when serving from a directory.

The static export includes `skill.md` from the [agent guide](../../.agents/skills/forever-magnet/SKILL.md). **Help → Agent guide** opens the Markdown beneath the site path. Run the commands in the repository checkout.

From this directory, use Node 20.19+ in the 20.x line or Node 22.12+ and a Rust toolchain with the `wasm32-unknown-unknown` target. The codec build accepts the Rust `llvm-tools` component or system `llvm-ar`. Set `AR_wasm32_unknown_unknown` to an explicit archiver path when needed.

```sh
npm ci
rustup target add wasm32-unknown-unknown
VITE_FM_RPC_URL=http://127.0.0.1:19109 \
VITE_FM_RPC_WS_URL=ws://127.0.0.1:19110 npm run build
npm run preview
```

**Download** opens a Code-In archive through `VITE_FM_RPC_URL`, reconstructs and checks it in the browser, and saves the selected file. The RPC must allow browser requests from the app origin and retain the inscription transactions and any linked history. No wallet is needed. The example builds a viewer. Set the expected genesis hash to enable wallet writes to a known network.

Use **Connect Wallet** in the header to connect a compatible browser wallet. It shows the selected address and a **Disconnect** action. By default the wallet signs the IQ Code-In browser uploads directly.

### Browser upload fees

Set `VITE_FM_SERVICE_FEE_RECIPIENT` to a funded Solana wallet on the build's pinned network to enable a Forever Magnet fee of 0.005 SOL per MiB of original file data, rounded up to a lamport. The browser shows the fee, maximum burner funding, and any first-time IQ account rent before authorizing a deposit. A resumed funding session keeps its saved quote. IQ account rent stays in the IQ accounts. The browser returns the burner's spendable remainder to the same funding wallet, less the return transaction fee. **Return unused funds** is available on the Publish page for an interrupted upload.

The wallet signs a message to unlock its reusable, site- and network-specific burner and a transaction to fund it. For hosted paid uploads, set `VITE_FM_UPLOAD_FEE_ORIGIN` to the app's dedicated HTTPS origin, using scheme and hostname with no trailing slash. Verify that the hostname serves only the approved app and its assets. A vanity hostname may still expose the gateway's shared `/site` routes and let other sites use the same browser storage. Loopback development works without this setting. Keep using the same origin and browser profile to resume an interrupted upload. A paid upload collects the service fee atomically with its final Code-In manifest. The fee applies to this browser publish flow. An existing archive can be reused without creating an on-chain write.

## Forever Magnet links

The [standalone deployment](../README.md#public-mainnet-deployment) sets `VITE_FM_SEED_PEER_URL` to the HTTPS origin shared by its frontend and Rust peer. A frontend hosted on IQ Git Pages can point that setting to an external Forever Magnet peer and set the peer's `FM_UI_ORIGIN` to the frontend origin. Leave the setting empty for archive downloads and IQ Gateway web seeds alone. For a local demo it can be a loopback HTTP URL. **Copy Forever Magnet** verifies the peer's archive identity before using its tracker. For public sharing, the peer's tracker and advertised BitTorrent port must both be reachable by the recipient.

**Browse Torrents** lists verified archives from the shared on-chain catalog reference. New uploads enter the board through their existing manifest transaction. Use **Links → List on board** to list a previously published archive. Browsing and exact infohash lookup are public reads.

On the local preview at port 19114, the [reference peer](../README.md#reference-rust-gateway) can serve HTTP on port 19271 and BitTorrent on port 19272. When a pasted public v1 magnet has no match, **Clone magnet from peers** uses that loopback helper and prepares the downloaded file with its original infohash. Review the prepared archive before publishing with the browser wallet. The helper needs no signing key to import or serve torrents. The app and CLI can still recover archives by RPC.

## BitTorrent web seeds

Open an archive and choose **Get IQ-backed .torrent**, then **Publish web seed**. The export supports public single-file v1 archives up to 512 KiB, the Code-In object read limit. The browser publishes a site manifest and uses an existing compatible raw IQ blob when available. Other archives need a raw Code-In copy. The wallet signs applicable IQ and Solana fees.

Set `VITE_FM_WEB_SEED_GATEWAY_URL` in the build or choose an IQ Gateway in **Settings**. The gateway must serve the same Solana ledger as the app. Before offering **Save .torrent**, the app checks the raw bytes and a byte-range response from the stock `/site` endpoint. It preserves the exact v1 info dictionary and places the web seed URL outside it. **Publish .torrent URL** optionally writes the metainfo and a separate site manifest, then verifies the gateway serves matching bytes. Paste that HTTPS URL into a compatible BitTorrent client to download, or into Forever Magnet to open the archive. A loopback URL works only on the test machine. [BitTorrent web seeds](https://www.bittorrent.org/beps/bep_0019.html)

The first read can be slow while a stock gateway reconstructs the raw object from transaction history. The 64 KiB Surfpool fixture took about 53 seconds on a cold stock gateway. The browser allows up to 75 seconds for the full read. If the gateway times out or is temporarily unavailable, retry with **Verify .torrent** or **Verify .torrent URL**. The browser keeps confirmed receipts so rechecking can reuse them.

## Pages packaging

- **GitHub Pages:** Use the contents of `dist/` as the static artifact. A project site can serve it under `/<repository>/` because scripts, styles, the worker, and share links resolve beneath the app URL. Use `npm run build` on the builder so the codec gets compiled. GitHub Pages from a private repository requires an eligible plan, and the site can be public even when the source repository is private. [GitHub Pages publishing sources](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
- **IQ Git Pages:** The export includes root `iqpages.json` with `index.html` as its entry. The contents of `dist/` are the IQ Git site tree. The local `--git-tree` proof exercises the IQ Git tree structure and blob encoding through the existing local gateway. [IQ Git Pages format](https://github.com/IQCoreTeam/iq-git-cli#pages)

## `forevermagnet.sol`

Use the SNS name as the entry point to a reviewed release. The local Surfpool manifest rehearses the same static site format. Launch requires a Mainnet manifest and the domain owner's approval to change the SNS record.

1. Prepare the Mainnet browser build for the actual HTTPS origin. For a shared IQ Gateway site URL, use `FM_REHEARSAL_ORIGIN=https://gateway.iqlabs.dev` for the RPC CORS checks. Test the dedicated HTTPS origin separately before enabling the browser upload fee. Stage the build locally and finish the [Mainnet rehearsal](../../RELEASING.md#mainnet-rehearsal-for-archives) once approved.
2. After the release is authorized, publish the reviewed static build as a Mainnet IQ site. Check the exact entry and assets on the gateway. Use the confirmed Mainnet site manifest signature in the SNS **URL** record on `forevermagnet.sol`.

   ```text
   https://gateway.iqlabs.dev/site/<MAINNET_SITE_MANIFEST_SIGNATURE>/index.html
   ```

3. Open `forevermagnet.sol` in an SNS-enabled browser and check the DNS-compatible IQ Gateway resolver. Confirm that both reach the reviewed entry. Copy an archive link from the app, open it in a wallet-free browser, and verify the downloaded bytes. The app creates links on the HTTPS URL that serves it. [IQ Gateway resolver](https://gateway.iqlabs.dev/sns/forevermagnet.sol/record) · [SNS web resolution](https://guide.sns.id/domain-name/web-resolution.html) · [IQ Gateway integration](https://github.com/IQCoreTeam/iq-gateway#sns--solsite-integration)

`forevermagnet.sol.site` is an optional follow-up for a branded HTTPS origin. IQ Gateway documents a CNAME to `sns.iqlabs.dev`. Its public API also describes a TLS gate that requires an SNS host-routing pointer. Confirm the appropriate pointer and TLS setup with the gateway operator before changing those records. If enabled, repeat the RPC CORS, asset, and share-link checks on that HTTPS origin. [IQ Gateway API](https://gateway.iqlabs.dev/docs)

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

Set `VITE_FM_GATEWAY_URL` for the default read gateway. A Mainnet build defaults to the stock public IQ Gateway. Use the loopback gateway for a Surfpool build. Visitors can set a primary URL and order alternatives in **Settings**. The app uses gateway data for verified archive blocks and catalog index hints, and uses RPC for signed transaction verification. Visitors can clear the gateway list to read through RPC alone.

The optional IQ Gateway is a read cache for archive blocks. The app gets the signed archive manifest from Solana RPC and checks each block against it. If the cache is unavailable or returns different bytes, the app reads the block through RPC. [IQ Gateway API](https://gateway.iqlabs.dev/docs)

For the local Surfpool demo, use `http://127.0.0.1:19112` in the **Primary gateway** field in Settings. The same loopback gateway can host the site. The browser uses the Surfpool RPC on port `19109` for archive manifests and wallet operations.

### Archive catalog

An exact v1 infohash lookup scans confirmed signatures at a deterministic read-only Solana reference, with the same-network archive RPC available for older results. The reference is attached to the normal IQ manifest transaction for new publications. It allocates no account and creates no table. The browser validates the underlying Code-In manifest and infohash before it offers a match. Before publication it also checks file size and SHA-256. [Solana reference keys](https://docs.solanapay.com/spec#reference)

Use **Import magnet** with a magnet, infohash, or local .torrent. Older archives can be listed from their **Links** tab or the terminal. That writes a small IQ Code-In reference with the applicable IQ and Solana fees. Existing inscription links open directly even when the catalog cannot find them. A miss is bounded by the history and candidates the configured RPCs return. The catalog does not fetch from trackers or the swarm.

### PublicNode and Old Faithful

For a mainnet Pages build, PublicNode can serve live account state and recent transactions. Set `VITE_FM_RPC_URL=https://solana-rpc.publicnode.com`, `VITE_FM_RPC_WS_URL=wss://solana-rpc.publicnode.com` for wallet confirmations, and `VITE_FM_GENESIS_HASH=5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`. Point `VITE_FM_HISTORY_RPC_URL` at a browser-accessible Old Faithful RPC serving the same genesis hash. [PublicNode's Solana endpoints](https://solana.publicnode.com/) · [Old Faithful RPC methods](https://docs.old-faithful.net/references/rpc-methods)

Old Faithful can serve missing transactions once the necessary epochs and `getGenesisHash` are available. Session-based Code-In objects and existing workspace links also use `getSignaturesForAddress`, with account state read from the live RPC. An Old Faithful fallback for those signature lookups needs a GSFA address index spanning the relevant history and standard Solana signature records. For a workspace link, the app requires overlap with the live page or enough archival coverage to reach the table's latest update if the live page is empty. A transaction-only node still helps linked Code-In reads. [Old Faithful's RPC setup](https://docs.old-faithful.net/usage/rpc-server)

Check CORS from the app origin. The native Old Faithful server tested here did not answer browser preflights. A self-hosted site can route the RPC on its own origin. GitHub Pages serves static files, so that Pages build needs a separate HTTPS archive endpoint that allows its origin. [GitHub Pages hosting](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)

Solana Vibe Station's public `/historical` endpoint returned standard address-history pages and old transaction bodies in a bounded mainnet test. That route does not implement `getGenesisHash`. A local relay can verify genesis through the provider's base URL and route archived requests to `/historical`. The test did not establish capacity or retention for a public release. [Vibe Station historical RPC](https://docs.solanavibestation.com/api-reference/historical.md)

For a managed Triton endpoint, allow the exact frontend origin and use browser access without a backend token. Treat all `VITE_` values as public. Test actual `getTransaction` calls from the app origin and at the oldest slot your releases need. Solana's anonymous shared endpoint is rate-limited. See [Triton authentication](https://docs.triton.one/security/authentication#allowed-origins-frontend) and [Solana RPC selection](https://solana.com/docs/rpc/providers).

For a Pages build, test recent and old transactions and WebSocket confirmation from its HTTPS origin. Test the workspace signature index if the build serves existing workspace links. Anonymous RPCs can prune older transaction history. Code-In and Solana transaction fees apply even with free RPC access. [Solana public endpoint limits](https://solana.com/docs/references/clusters)

The [Mainnet rehearsal checklist](../../RELEASING.md#mainnet-rehearsal-for-archives) covers the HTTPS origin, archival RPC preflight, wallet approval, and wallet-free recovery.

### Local Mainnet rehearsal profile

Copy [`.env.mainnet-rehearsal.example`](.env.mainnet-rehearsal.example) to `.env.mainnet-rehearsal.local` in `forevermagnet/web`. The file is ignored by Git. Keep the Surfpool configuration in its existing profile. The template pins Mainnet and supplies PublicNode as a live RPC candidate. Set the archive URL after selecting an endpoint with address-index and transaction history.

- Set `FM_REHEARSAL_ORIGIN` to the intended HTTPS origin. If the app lives under a path such as `/forever-magnet/`, record that URL for the rehearsal and use just its origin for RPC CORS checks.
- To serve existing workspace links, set `VITE_FM_WORKSPACE_ROOT` to the original Mainnet IQ database root ID and `VITE_FM_WORKSPACE_OWNER` to the creator's public address. These settings are optional for archive publishing and downloads.
- Record a disposable wallet's public address in `FM_REHEARSAL_TEST_WALLET` and the total rehearsal budget in `FM_REHEARSAL_MAX_SPEND_LAMPORTS`. The budget is an operator limit. Keep wallet credentials in the wallet.
- For the paid rehearsal, set `VITE_FM_SERVICE_FEE_RECIPIENT` to the approved Mainnet public key and `VITE_FM_UPLOAD_FEE_ORIGIN` to the dedicated `FM_REHEARSAL_ORIGIN`.

Run the profile check from `forevermagnet/web` without network requests. It validates the archive profile and derives the workspace root PDA if both workspace settings are present.

```sh
node --env-file=.env.mainnet-rehearsal.local --import tsx scripts/check-rehearsal-rpc.ts --config-only
```

When preparing the reviewed artifact, keep the output separate from the Surfpool build.

```sh
npm run build -- --mode mainnet-rehearsal --outDir dist-mainnet-rehearsal
```

Surfpool signatures exist only on the local simulated ledger. Use an archive RPC serving that same ledger for local fallback tests. Old Faithful's public archives contain Solana mainnet data.

Set `VITE_FM_DONATION_ADDRESS` to a Solana public key to show an optional copyable address in **About**. Leave it unset to hide the donation section. The app uses the address only in that dialog.

## Existing workspace links

An existing `?workspace=<id>` URL opens a read-only collection. Configure the original root and owner for that ledger to resolve its archive links.

For a disposable fixture, start the [offline demo](../../demo/surfpool/README.md) and install its Node dependencies in addition to this directory's dependencies. Run the historical workspace test with an archive signature on the Surfpool ledger.

```sh
node --import tsx scripts/test-local-workspace.ts --archive SIGNATURE --report /path/to/workspace-proof.json
```

The test creates a disposable IQ root and a workspace, adds the archive reference, and reads it back through Solana RPC. Use `root.id`, `root.creator`, and `genesisHash` from the report as `VITE_FM_WORKSPACE_ROOT`, `VITE_FM_WORKSPACE_OWNER`, and `VITE_FM_GENESIS_HASH` when building the local preview. Append the workspace ID as `?workspace=<id>` and open its linked archive in a wallet-free browser.

## Optional local site inscription

With offline Surfpool on port 19109 and the local IQ Gateway on port 19112, inscribe and verify the static export.

```sh
node --import tsx scripts/publish-local-site.ts
```

The script uses a new simulated wallet, inscribes each static file, then inscribes an IQ Gateway manifest. It checks the site's normalized manifest, response MIME types and exact asset bytes. Use `--gateway-port` for a different loopback HTTP port or `--report PATH` to save its JSON evidence. If gateway verification fails after the manifest was written, rerun with `--verify SIGNATURE` to check it without writing another inscription.

For a redesign of an existing local site, pass `--reuse PREVIOUS_SIGNATURE`. The script checks the previous manifest and reuses only files with the same path, MIME type, and exact bytes. It publishes a new manifest and verifies the whole site.

For an IQ Git Pages rehearsal, add `--git-tree`. The publisher writes the Git tree format to Surfpool and verifies the served files. Open `/site/<signature>/index.html` to exercise the IQ Git Pages entry URL. Use `--plan --git-tree` to inspect the export without writing a transaction.
