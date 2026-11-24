# Forever Magnet on IQ Git Pages

Host the Forever Magnet frontend on the IQLabs Git Pages stack and use `forevermagnet.sol` as the public entry point. The source repo stays private until Nubs approves opening it. The IQ Pages release will contain the reviewed static export from `forevermagnet/web`, including `index.html`, `iqpages.json`, the codec, and `skill.md`.

The current stage is local Surfpool QA. Start on the Mac with the [MacBook handoff](macbook-launch-handoff.md) before Mainnet writes, IQ Pages publishing, or SNS changes.

## Scrub before opening the source

Keep the GitHub repository private until Nubs reviews and approves a scrubbed release. Check the current tree and every ref and history intended for publication for credentials, key material, private configuration, personal data, and unpublished fixtures. Review GitHub issues, pull requests, release assets, and Actions logs and artifacts as well. Keep the license and valid upstream attribution in the release. Compare the scrubbed public tip against the tested private build before changing visibility.

## Launch scope

IQ Git Pages and stock IQ Gateway can serve the frontend, hosted `.torrent` metainfo, and single-object HTTP web seeds. Large web seeds require the [chunked-file gateway patch](gateway/iq-gateway-chunked-site.patch) or an equivalent supported route. A compatible BitTorrent client can use the exported `.torrent` to fetch the original payload from the stock gateway. Verify the gateway's public byte-range responses against the original file.

The browser and CLI can recover archives directly from Solana RPC. Wallet writes go directly to the selected Solana RPC. Users can supply their own compatible live and archive RPCs.

Use stock IQ Gateway by default for supported archive and catalog reads. Offer a primary gateway and ordered alternatives, with advanced RPC fields for visitors who bring their own providers. The selected live Solana RPC submits wallet and burner writes. A dedicated HTTPS origin, approved fee wallet, and Mainnet payment rehearsal are required for enabling the browser upload fee.

Keep the main navigation focused on browsing, publishing, and importing magnets. Existing workspace links open in a read-only compatibility viewer when the build sets the original IQ root and owner.

Conversion retrieves a public single-file v1 source from an IQ archive, a web seed or compatible WebRTC peers (or accepts the original file with its metainfo). It verifies the pieces, quotes a paid IQ upload, and returns a new archive with the original infohash and a gateway web seed. The source transfer ends before publication. Downloading through the published .torrent uses the configured gateway web seed.

## 1. Prepare the release locally

- Pick the release commit from `main` after Nubs tests the browser and terminal flows. Use the [release checks](../RELEASING.md) and the [hosting guide](../forevermagnet/web/HOSTING.md).
- In the ignored [Mainnet rehearsal profile](../forevermagnet/web/HOSTING.md#local-mainnet-rehearsal-profile), record the intended HTTPS origin, live RPC, archival RPC, expected genesis hash, and the disposable rehearsal wallet and spend cap. For existing workspace links, also record the root and owner and check the archive provider's address history. Confirm the provider can serve older Code-In transactions from the release origin.
- Build and test the production export at both a root URL and a site subpath. Check the relative assets, WASM worker, `skill.md`, infohash catalog, archive share links, and IQ-hosted `.torrent` URLs. Keep the Mainnet artifact separate from the Surfpool preview. Inspect the artifact for local endpoints and private configuration before approving publication.
- From `forevermagnet/web`, inspect the asset list and transaction estimate with `node --import tsx scripts/publish-local-site.ts --plan --git-tree --dist dist-mainnet-rehearsal`. The dry run writes no transactions. Its estimate covers the local publisher's asset format, so budget separately for the IQ Git push, Pages registration, and SNS changes.

## 2. Publish the frontend to IQ Git Pages after approval

1. Use a separate IQ Git checkout for the reviewed static export. Copy the contents of `dist-mainnet-rehearsal/` into its root so `iqpages.json` points to `index.html`. Keep the bundled `LICENSE.txt` and `NOTICE.txt` with the release.
2. Verify the publisher wallet and publishing budget. Once authorized, use `iqgit init`, register a public `forever-magnet` **site** repo with `iqgit create` if needed, stage and commit the reviewed assets, and run `iqgit push`. The private GitHub repo is separate from the public IQ Git site repo.
3. Run `iqgit pages deploy` for the initial registration and use the read-only `iqgit pages status` to record the served URL. Record the IQ repo's commit-table address, the exact tree transaction, and the reviewed Git commit. Later IQ pushes update the registered site's latest tree. Keep the dedicated checkout's `.iqgit/` state for updates. [IQ Git Pages](https://github.com/IQCoreTeam/iq-git-cli#pages) · [BlockChan's deployment example](https://github.com/IQCoreTeam/iq-chan#iq-git-pages-solana)

## 3. Point `forevermagnet.sol` at the verified site

Ask Zo or the IQ hosting operator which production URL tracks the registered Pages repo's latest commit and whether it supports relative assets, deep links, and `skill.md`. IQ Wide Web documents routing by the repo's commit-table address. Verify that route on the deployed build before using it as the permanent SNS destination. [IQ Wide Web routing](https://github.com/IQCoreTeam/iq-wide-web#concrete-example--two-scenarios-for-an-sns-domain-owner)

Once the HTTPS site has passed its checks, the domain owner can set the SNS **URL** record to the verified Pages URL. If the available URL points to a specific `/site/<treeTxId>/index.html`, it pins the current release and needs an SNS update when the tree changes. Record the previous value before changing it. Test the bare name through an SNS-enabled browser. [SNS web resolution](https://guide.sns.id/domain-name/web-resolution.html) · [IQ Gateway SNS integration](https://github.com/IQCoreTeam/iq-gateway#sns--solsite-integration)

For an ordinary HTTPS hostname, confirm `https://forevermagnet.sol.site/` with the IQ hosting operator. Verify the required CNAME, host-routing record, and TLS setup for the chosen Pages route before changing records. Check DNS, the certificate, and browser RPC CORS from the exact final HTTPS origin. [IQ Gateway API](https://gateway.iqlabs.dev/docs)

## 4. Verify the live release and retain a rollback target

- Confirm both the Pages URL and the configured domain serve the approved app and `skill.md`. Open an archive share link in a fresh browser without a wallet and compare the downloaded bytes with the original. Run the approved wallet rehearsal from the same origin and record the fee and transaction evidence.
- Keep the last verified tree URL and export. If routing breaks, restore the last working SNS pointer. If the latest Pages build breaks, an approved corrective IQ Git commit can republish the known-good export.
- Verify the public IQ-backed `.torrent` and payload through stock gateway routes. Check exact bytes, matching infohash, and the HTTP `206` range response from the final gateway URL.
