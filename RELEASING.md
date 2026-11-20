# Forever Magnet release checks

## Rehearse on Surfpool

Use the [static frontend build](forevermagnet/web/HOSTING.md) with the [local archive and probe demo](demo/surfpool/README.md). Serve the export on a static preview host and allow only that host and Surfpool in the browser. Use a disposable wallet to publish an archive, create a workspace, and link the archive. Reopen the workspace without a wallet and compare the download with the original payload.

Run the Rust gateway tests, the demo smoke checks, the IQ Gateway tests, and the Vibestack checks for the [application](spec/index.md), the [demo](demo/surfpool/spec/index.md), and the IQ Gateway checkout. Review the spec changes before accepting them. Code-In staging can reuse assets from a previous local manifest after checking their exact bytes and content type.

Run `npm ci`, `npm run typecheck`, `npm audit`, and `npm audit --omit=dev` in the browser and demo projects. Audit both Rust lockfiles with Cargo Audit. If the release uses IQ Gateway, check its Bun lockfile with `bun audit --production` and rerun its Linux tests. Run the demo and backend checks on an isolated Surfpool ledger so the running local campaign and probes can stay online.

The two npm projects scope overrides to Anchor's `toml` and web3.js's `jayson`. The patched versions sit outside the upstream version ranges. Recheck browser wallet writes, Code-In readback, and the local payout rehearsal when changing them. The optional Rust reference gateway still pulls `ringbuf` through `librqbit-utp`. Its current caller stores bytes, which have no destructor, but the advisory remains in the native lockfile. [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0293.html)

## Mainnet rehearsal for archives and workspaces

1. Fill in the [local Mainnet profile](forevermagnet/web/HOSTING.md#local-mainnet-rehearsal-profile) and check it offline. Use browser-safe HTTPS RPC URLs and a WSS URL when the provider needs a separate socket endpoint. Build in `mainnet-rehearsal` mode with the Mainnet genesis hash pinned. For an inscription-hosted site, pin the reviewed site manifest at the host.
2. Run the read-only preflight from `forevermagnet/web`. Pick an archived transaction and an address with enough indexed history for two pages. Use an older `--before` cursor when the head of the index would only test recent records.

   ```sh
   node --env-file=.env.mainnet-rehearsal.local --import tsx scripts/check-rehearsal-rpc.ts \
     --address "$PUBLIC_INDEXED_ADDRESS" \
     --signature "$ARCHIVED_TRANSACTION" \
     --before "$HISTORICAL_CURSOR"
   ```

   This checks Mainnet genesis on both endpoints, browser CORS response headers for the proposed origin, and the supplied historical data on the archive endpoint. Use a Code-In v1 transaction for the archived sample when available. An unrelated public transaction or table can prove RPC transport. App-level compatibility is tested in the browser.
3. In the reviewed HTTPS build, inspect the actual IQ root owner and fee with **Review workspace fee** and review the test-wallet budget. The deployed instruction reads the fee at execution, so the browser quote does not impose an on-chain maximum. After Mainnet writes are authorized, publish a small file, create a workspace, and link the archive. Record the confirmed workspace creation transaction and verify the 69% owner share and protocol balance change separately from rent and network fees. Reopen the link in a wallet-free browser and compare the downloaded bytes with the original file.
4. From that same origin, open a compatible older workspace and download one of its archived files. Confirm the archive RPC served any missing index pages or transactions and that the resulting bytes match the payload digest. Record the workspace and archive signatures along with the rehearsal results.

## Public launch gates

- Complete the Mainnet rehearsal and check provider rate limits against expected traffic. If serving legacy gateway archive routes, verify their RPC budgets separately.
- Verify the staged frontend and workspace share links at the HTTPS origin that will serve [`forevermagnet.sol`](forevermagnet/web/HOSTING.md#forevermagnetsol). Set the site's SNS record only after the Mainnet deployment has been approved and checked.
- Review outstanding dependency advisories for the exact IQ Gateway and standalone BitTorrent peer builds in the deployment. The Mainnet frontend uses stock IQ Gateway for catalog hints and cached archive blocks by default and verifies reads through Solana. Browsers can switch to direct RPC reads in Settings.
- For a paid-seeding launch, settle escrow refunds and rent recovery, verify control of the payout wallet, and test independent probe operators keeping their keys and signing across restarts. The Surfpool payout and same-host probe checks use simulated funds.

## Public repository handoff

The GitHub repository is `forever-magnet` and stays private pending review. Its description is below.

> Publish files to Solana. Share archives and workspaces anyone can download without a wallet.

After Nubs manually tests and approves the release, confirm the commit that should be the public default branch. Review every ref and history that would become public, along with GitHub issues, pull requests, release assets, and Actions logs and artifacts. Keep the [MIT license](LICENSE) and [attribution notice](NOTICE) with the source and release packages. The static export includes both as plain-text assets. [GitHub visibility changes](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)

Complete the [scrub in the launch plan](plan/iq-pages-launch.md#scrub-before-opening-the-source), verify the resulting source against the tested private build, and change visibility after the owner's approval.

## Fees and donations

Browser publishing uses the regular IQ SDK Code-In charge and Solana transaction fees. It has no configured Forever Magnet fee share. A donation address is a separate build setting and the dialog only copies a public key. Use a fresh wallet whose private key has been kept private.

Catalog search is read-only. New publications add an infohash reference to the existing manifest transaction. Listing an older archive writes a small Code-In reference and pays the applicable fees. Workspaces still use one table per collection. On Surfpool a configured 0.003 SOL table fee sent 0.00207 SOL to the root owner and 0.00093 SOL to the IQ protocol receiver. Treat this as a rehearsal amount. Verify the actual root owner and the live fee before Mainnet use.
