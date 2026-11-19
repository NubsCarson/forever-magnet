# Static hosting through IQ Gateway

The browser app builds into `dist/` with relative JavaScript, stylesheet and worker URLs. The worker loads the gzip-compressed WebAssembly from the same directory and decompresses it in the browser. IQ Gateway can serve the bundle from a site manifest at `/site/<signature>/`. The trailing slash gives the browser the correct base for these URLs.

From this directory, use Node 20.19+ in the 20.x line or Node 22.12+ and a Rust toolchain with the `wasm32-unknown-unknown` target. The codec build accepts the Rust `llvm-tools` component or system `llvm-ar`. Set `AR_wasm32_unknown_unknown` to an explicit archiver path when needed.

```sh
npm ci
rustup target add wasm32-unknown-unknown
VITE_FM_RPC_URL=http://127.0.0.1:19109 \
VITE_FM_RPC_WS_URL=ws://127.0.0.1:19110 npm run build
node scripts/publish-local-site.mjs --plan
```

**Download** opens a Code-In archive through `VITE_FM_RPC_URL`, reconstructs and checks it in the browser, and saves the selected file. The RPC must allow browser requests from the app origin and retain the inscription transactions and any linked history. No wallet is needed. The frontend uses same-origin IQ Gateway for app configuration and workspace listings by default. Set `VITE_FM_API_URL` at build time if that gateway lives on another origin. These build settings are visible to every browser.

## Direct RPC configuration

Serve the static export from any HTTPS origin with these build settings.

| Setting | Purpose |
| --- | --- |
| `VITE_FM_RPC_URL` | Browser-accessible live Solana JSON-RPC for reads and wallet transactions |
| `VITE_FM_RPC_WS_URL` | Optional browser-accessible WebSocket for transaction confirmation |
| `VITE_FM_GENESIS_HASH` | Expected genesis hash of the selected network. When set, the writer checks the RPC directly and does not need IQ Gateway's `/api/config`. |
| `VITE_FM_HISTORY_RPC_URL` | Optional archival JSON-RPC for missing Code-In transactions. The browser checks its genesis hash before sending it a transaction lookup. |

An archive RPC fallback handles `getTransaction` only. Recovery of an older Code-In session still needs account state and indexed signature history from the live endpoint. Old Faithful can serve history through its JSON-RPC server. Configure its epoch coverage and `getGenesisHash`, using its upstream proxy if necessary. The public CAR file host serves archival data rather than JSON-RPC. See [Old Faithful's RPC setup](https://docs.old-faithful.net/usage/rpc-server).

For a managed Triton endpoint, allow the exact frontend origin and use browser access without a backend token. Treat all `VITE_` values as public. Test actual `getTransaction` calls from the app origin and at the oldest slot your releases need. Solana's anonymous shared endpoint is rate-limited. See [Triton authentication](https://docs.triton.one/security/authentication#allowed-origins-frontend) and [Solana RPC selection](https://solana.com/docs/rpc/providers).

This mode covers publishing and downloading individual archives. Shared workspace row listings still use IQ Gateway. If you serve the HTML and assets from an IQ site inscription, a site host is also needed to deliver the initial web page. Surfpool signatures exist only on the local simulated ledger.

Set `VITE_FM_DONATION_ADDRESS` to a Solana public key to show an optional copyable address in **About**. Leave it unset to hide the donation section. The app uses the address only in that dialog.

## Shared workspaces on Surfpool

Start the existing [offline demo](../../demo/surfpool/README.md) and install its Node dependencies in addition to this directory's dependencies. Run the workspace proof with an archive signature that IQ Gateway can already open.

```sh
node scripts/test-local-workspace.mjs --archive SIGNATURE --report /path/to/workspace-proof.json
```

The test creates a disposable app database root with a 3,000,000-lamport table fee. A separate wallet opens a workspace. The test records the confirmed transfers, changes to both recipient balances, rent, and network fee. It also adds a reference with the invited editor and simulates a write from an unauthorized wallet.

Use `root.id` and `root.creator` from the report as `VITE_FM_WORKSPACE_ROOT` and `VITE_FM_WORKSPACE_OWNER` when building the local preview. Set `VITE_FM_API_URL=http://127.0.0.1:19112` for a preview served on a different port than IQ Gateway. Open **Workspaces** and use the workspace ID in the report, or append it as `?workspace=<id>` to the preview URL.

Creation requires a configured on-chain table fee override. The app checks the database root owner and the fee before and after wallet approval. The current table instruction does not take a maximum-fee argument. The table lists existing Code-In archives, and viewers can open the share link without a wallet. The workspace creator can add one optional editor at creation.

To add an archive from a link, paste it in **Open inscription**, then return to **Workspaces** and select **Add selected archive**. A legacy Forever Seed torrent URL or matching magnet can identify its existing inscription.

## Local site inscription

With offline Surfpool on port 19109 and the local IQ Gateway on port 19112, inscribe and verify the static export.

```sh
node scripts/publish-local-site.mjs
```

The script uses a new simulated wallet, inscribes each static file, then inscribes an IQ Gateway manifest. It checks the site's normalized manifest, response MIME types and exact asset bytes. Use `--gateway-port` for a different loopback HTTP port or `--report PATH` to save its JSON evidence. If gateway verification fails after the manifest was written, rerun with `--verify SIGNATURE` to check it without writing another inscription.

For a redesign of an existing local site, pass `--reuse PREVIOUS_SIGNATURE`. The script checks the previous manifest and reuses only files with the same path, MIME type, and exact bytes. It publishes a new manifest and verifies the whole site.
