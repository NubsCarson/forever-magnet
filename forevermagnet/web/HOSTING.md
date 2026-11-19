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

The frontend uses same-origin IQ Gateway by default. Set `VITE_FM_API_URL` at build time only if the gateway lives on a different origin. These build settings are visible to every browser.

Set `VITE_FM_DONATION_ADDRESS` to a Solana public key to show an optional copyable address in **About**. Leave it unset to hide the donation section. The app uses the address only in that dialog.

With offline Surfpool on port 19109 and the local IQ Gateway on port 19112, inscribe and verify the static export.

```sh
node scripts/publish-local-site.mjs
```

The script uses a new simulated wallet, inscribes each static file, then inscribes an IQ Gateway manifest. It checks the site's normalized manifest, response MIME types and exact asset bytes. Use `--gateway-port` for a different loopback HTTP port or `--report PATH` to save its JSON evidence. If gateway verification fails after the manifest was written, rerun with `--verify SIGNATURE` to check it without writing another inscription.

For a redesign of an existing local site, pass `--reuse PREVIOUS_SIGNATURE`. The script checks the previous manifest and reuses only files with the same path, MIME type, and exact bytes. It publishes a new manifest and verifies the whole site.
