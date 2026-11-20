# Forever Magnet release checks

## Rehearse on Surfpool

Use the [static frontend build](forevermagnet/web/HOSTING.md) with the [local archive and probe demo](demo/surfpool/README.md). Serve the export on a static preview host and through the stock IQ Gateway. Limit browser requests to the test hosts and Surfpool. Use a disposable wallet to publish an archive. Reopen its share link without a wallet and compare the download with the original payload. Use a [Surfpool fixture](forevermagnet/web/HOSTING.md#existing-workspace-links) to check the read-only workspace viewer. For a fee-enabled build, verify the app recipient's credit, the burner's refund, and recovery after a lost finalization response.

Run the Rust gateway tests, the demo smoke checks, the IQ Gateway tests, and the Vibestack checks for the [application](spec/index.md), the [demo](demo/surfpool/spec/index.md), and the IQ Gateway checkout. Review the spec changes before accepting them. Code-In staging can reuse assets from a previous local manifest after checking their exact bytes and content type.

Run `npm ci`, `npm run typecheck`, `npm audit`, and `npm audit --omit=dev` in the browser and demo projects. Audit both Rust lockfiles with Cargo Audit. If the release uses IQ Gateway, check its Bun lockfile with `bun audit --production` and rerun its Linux tests. Run the demo and backend checks on an isolated Surfpool ledger so the running local campaign and probes can stay online.

The two npm projects scope overrides to Anchor's `toml` and web3.js's `jayson`. The patched versions sit outside the upstream version ranges. Recheck browser wallet writes, Code-In readback, and the local payout rehearsal when changing them. The optional Rust reference gateway still pulls `ringbuf` through `librqbit-utp`. Its current caller stores bytes, which have no destructor, but the advisory remains in the native lockfile. [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0293.html)

## Mainnet rehearsal for archives

1. Fill in the [local Mainnet profile](forevermagnet/web/HOSTING.md#local-mainnet-rehearsal-profile) and check it offline. Use browser-safe HTTPS RPC URLs and a WSS URL when the provider needs a separate socket endpoint. Build in `mainnet-rehearsal` mode with the Mainnet genesis hash pinned. For an inscription-hosted site, pin the reviewed site manifest at the host.
2. Run the read-only preflight from `forevermagnet/web`. Pick an archived transaction and an address with enough indexed history for two pages. Use an older `--before` cursor when the head of the index would only test recent records.

   ```sh
   node --env-file=.env.mainnet-rehearsal.local --import tsx scripts/check-rehearsal-rpc.ts \
     --address "$PUBLIC_INDEXED_ADDRESS" \
     --signature "$ARCHIVED_TRANSACTION" \
     --before "$HISTORICAL_CURSOR"
   ```

   This checks Mainnet genesis on both endpoints, browser CORS response headers for the proposed origin, and the supplied historical data on the archive endpoint. Use a Code-In v1 transaction for the archived sample when available. An unrelated public transaction or table can prove RPC transport. App-level compatibility is tested in the browser.
3. Review the test-wallet budget for the HTTPS build. After Mainnet writes are authorized, publish a small file and record its confirmed inscription and fees. Reopen the archive share link in a wallet-free browser and compare the downloaded bytes with the original file.
4. From that same origin, open an older archive. Confirm the archive RPC served any missing history and that the download matches the payload digest. If the build serves existing workspace links, open one without a wallet and verify that it opens its linked archive.

## Public launch gates

- Complete the Mainnet rehearsal and check provider rate limits against expected traffic. If serving legacy gateway archive routes, verify their RPC budgets separately.
- Verify the staged frontend and archive share links at the HTTPS origin that will serve [`forevermagnet.sol`](forevermagnet/web/HOSTING.md#forevermagnetsol). Set the site's SNS record only after the Mainnet deployment has been approved and checked.
- To enable the browser upload fee, verify the funded treasury address and rehearse an upload from the app's dedicated HTTPS origin with an approved budget. Keep the paid settings empty on a shared site-hosting origin.
- Review outstanding dependency advisories for the exact IQ Gateway and standalone BitTorrent peer builds in the deployment. The Mainnet frontend uses stock IQ Gateway for catalog hints and cached archive blocks by default and verifies reads through Solana. Browsers can switch to direct RPC reads in Settings.
- For a paid-seeding launch, settle escrow refunds and rent recovery, verify control of the payout wallet, and test independent probe operators keeping their keys and signing across restarts. The Surfpool payout and same-host probe checks use simulated funds.

## Public repository handoff

The GitHub repository is `forever-magnet` and stays private pending review. Its description is below.

> Publish files to Solana. Share archives anyone can download without a wallet.

After Nubs manually tests and approves the release, confirm the commit that should be the public default branch. Review every ref and history that would become public, along with GitHub issues, pull requests, release assets, and Actions logs and artifacts. Keep the [MIT license](LICENSE) and [attribution notice](NOTICE) with the source and release packages. The static export includes both as plain-text assets. [GitHub visibility changes](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)

Complete the [scrub in the launch plan](plan/iq-pages-launch.md#scrub-before-opening-the-source), verify the resulting source against the tested private build, and change visibility after the owner's approval.

## Fees and donations

Browser publishing uses the regular IQ SDK Code-In charge and Solana transaction fees. Setting the [browser fee recipient and origin](forevermagnet/web/HOSTING.md#browser-upload-fees) enables a 0.005 SOL per MiB service fee collected from the browser burner on archive finalization. The Surfpool recipient is a test account. A production fee build uses an approved, funded treasury address on Mainnet. The donation setting displays a separate public address in About.

Catalog search and the existing-workspace viewer are read-only. New publications add an infohash reference to the existing manifest transaction. Listing an older archive writes a small Code-In reference and pays the applicable fees.
