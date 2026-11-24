# Forever Magnet release checks

## Rehearse on Surfpool

Use the [static frontend build](forevermagnet/web/HOSTING.md) with a Surfpool ledger loaded with IQ Code-In. Serve the export on a static preview host and through a stock IQ Gateway pointed at the same ledger. Limit browser requests to the test hosts and Surfpool. Use a disposable wallet to publish an archive. Reopen its share link without a wallet and compare the download with the original payload. Search its exact infohash and confirm it opens the same archive. Use a [Surfpool fixture](forevermagnet/web/HOSTING.md#existing-workspace-links) to check the read-only workspace viewer. For a fee-enabled build, verify the app recipient's credit, the burner's refund, and recovery after a lost finalization response.

For a public single-file v1 fixture, save the IQ-backed `.torrent` and publish its optional URL. Download the metainfo and payload through the stock gateway. Check the infohash, payload digest, and HTTP `206` response for a byte range. Reopen the page and verify the saved publication without signing again. Code-In staging can reuse assets from a previous local manifest after checking their exact bytes and content type.

Run `npm ci`, `npm run typecheck`, `npm audit`, and `npm audit --omit=dev` in the browser project. Build and exercise the WASM codec, review its Rust dependencies, and run the Vibestack checks for the [application](spec/index.md). Review spec changes before accepting them. For a self-hosted stock IQ Gateway, check the exact upstream build's Bun lockfile and run its tests.

The browser npm project scopes overrides to Anchor's `toml` and web3.js's `jayson`. The patched versions sit outside the upstream version ranges. Recheck browser wallet writes and Code-In readback when changing them. The [historical Rust peer and probe fixtures](demo/surfpool/README.md) are development tests outside the release workflow.

## Mainnet rehearsal for archives

1. Fill in the [local Mainnet profile](forevermagnet/web/HOSTING.md#local-mainnet-rehearsal-profile) and check it offline. The Mainnet build uses public endpoints when the profile omits RPC URLs. Keep visitor-provided overrides browser-safe. Build in `mainnet-rehearsal` mode with the Mainnet genesis hash pinned. For an inscription-hosted site, pin the reviewed site manifest at the host.
2. Run the read-only preflight from `forevermagnet/web` with `--origin` for the live endpoint. To sample older history, also pass an archived transaction and an address with enough indexed history for two pages. Use an older `--before` cursor when the head of the index would only test recent records.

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

- Complete the Mainnet rehearsal and check provider rate limits against expected traffic.
- Verify the staged frontend and archive share links at the HTTPS origin that will serve [`forevermagnet.sol`](forevermagnet/web/HOSTING.md#forevermagnetsol). Set the site's SNS record only after the Mainnet deployment has been approved and checked.
- To enable the browser upload fee, verify the funded treasury address and rehearse an upload from the app's dedicated HTTPS origin with an approved budget. Keep the paid settings empty on a shared site-hosting origin.
- Review outstanding dependency advisories for the exact stock IQ Gateway deployment. The frontend uses it for catalog hints, cached archive blocks, and optional web-seeded `.torrent` hosting. The browser verifies archive reads through Solana and can choose direct RPC reads in Settings.
- Open the published `.torrent` from the intended stock gateway in a BitTorrent client with HTTP web-seed support. Compare the downloaded file with the original payload.

## Public repository handoff

The GitHub repository is `forever-magnet` and stays private pending review. Its description is below.

> Publish files to Solana. Share archives anyone can download without a wallet.

After Nubs manually tests and approves the release, confirm the commit that should be the public default branch. Review every ref and history that would become public, along with GitHub issues, pull requests, release assets, and Actions logs and artifacts. Keep the [MIT license](LICENSE) and [attribution notice](NOTICE) with the source and release packages. The static export includes both as plain-text assets. [GitHub visibility changes](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)

Complete the [scrub in the launch plan](plan/iq-pages-launch.md#scrub-before-opening-the-source), verify the resulting source against the tested private build, and change visibility after the owner's approval.

## Fees and donations

Browser publishing uses the regular IQ SDK Code-In charge and Solana transaction fees. Setting the [browser fee recipient and origin](forevermagnet/web/HOSTING.md#browser-upload-fees) enables a 0.005 SOL per MiB service fee collected from the browser burner on archive finalization. The Surfpool recipient is a test account. A production fee build uses an approved, funded treasury address on Mainnet. The donation setting displays a separate public address in About.

Catalog search and the existing-workspace viewer are read-only. New publications add an infohash reference to the existing manifest transaction. Listing an older archive writes a small Code-In reference and pays the applicable fees.
