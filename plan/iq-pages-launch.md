# Forever Magnet on IQ Git Pages

Host the Forever Magnet frontend on the IQLabs Git Pages stack and use `forevermagnet.sol` as the public entry point. The source repo stays private until Nubs approves opening it. The IQ Pages release will contain the reviewed static export from `forevermagnet/web`, including `index.html`, `iqpages.json`, the codec, and `skill.md`.

The primary release is staged as a ZIP in the private `qa/macbook-launch` branch. The generic gateway patch is under upstream review. Production gateway verification, frontend deployment, and SNS routing remain open. Start on the Mac with the [MacBook handoff](macbook-launch-handoff.md). [IQ Gateway PR #40](https://github.com/IQCoreTeam/iq-gateway/pull/40)

## Scrub before opening the source

Keep the GitHub repository private until Nubs reviews and approves a scrubbed release. Check the current tree and every ref and history intended for publication for credentials, key material, private configuration, personal data, and unpublished fixtures. Review GitHub issues, pull requests, release assets, and Actions logs and artifacts as well. Keep the license and valid upstream attribution in the release. Compare the scrubbed public tip against the tested private build before changing visibility.

## Launch scope

The primary `pages-paid-streaming` build enables single-object and generic chunked HTTP web seeds. Its planned web-seed endpoint is `https://gateway.solanainternet.com`. Verify that the public Mainnet endpoint includes the [generic chunked-file patch](gateway/iq-gateway-chunked-site.patch) or an equivalent `/site` implementation, then confirm exact HTTP byte ranges and a peerless download in qBittorrent. A healthy gateway response only verifies reachability. A compatible primary gateway selected in Settings overrides the build default.

The [stock gateway build](https://github.com/NubsCarson/forever-magnet/tree/dc6bdf70e4a5b8323a1ad86d74a372996dbd7041/release) remains available for single-object web seeds up to 512 KiB and browser downloads of larger archives. That build only charges the applicable IQ and Solana costs.

The browser and CLI can recover archives directly from Solana RPC. Wallet writes go directly to the selected Solana RPC. Users can supply their own compatible live and archive RPCs.

The primary build uses the public live and history RPC defaults and `https://gateway.iqlabs.dev` for supported archive and catalog reads. Settings let visitors provide a primary gateway, alternatives, and custom RPCs. The selected live Solana RPC submits wallet and burner writes. The browser publication fee is 0.005 SOL per MiB of original file bytes, or 5.12 SOL per GiB, paid to `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7` on successful archive finalization. CLI publications use the applicable IQ and Solana charges only.

The `/data/<signature>` cache stores decoded Code-In objects. The chunked `/site` route can reuse those objects after verifying their hashes, so visitors who hit both routes avoid duplicate RPC reads. A cold cache still needs transaction history. BlockChan's `/table/<tablePda>/notify` refreshes IQ database row caches and reads the submitted transaction from RPC. Forever Magnet's archive writes use ordinary Code-In and an address index. [Gateway review and evidence](gateway/review.md) · [IQ Gateway API](https://github.com/IQCoreTeam/iq-gateway#api-reference)

Keep the main navigation focused on browsing, publishing, and importing magnets. Existing workspace links open in a read-only compatibility viewer when the build sets the original IQ root and owner.

Conversion retrieves a public single-file v1 source from an IQ archive, a web seed, or compatible WebRTC peers. It can also accept the original file with its metainfo. It verifies the pieces, quotes an IQ upload, and preserves the original infohash. Eligible archives also receive a gateway web seed. Open the exported `.torrent` in qBittorrent for a peerless download.

## 1. Prepare the release locally

- Confirm the source commit and compare the ZIP digest from the private QA branch after Nubs tests the browser and terminal flows. Use the [release checks](../RELEASING.md) and the [hosting guide](../forevermagnet/web/HOSTING.md).
- In the ignored [Mainnet rehearsal profile](../forevermagnet/web/HOSTING.md#local-mainnet-rehearsal-profile), record the intended HTTPS origin, expected genesis hash, and the disposable rehearsal wallet and spend cap. For existing workspace links, also record the root and owner and check the archive provider's address history. Confirm the provider can serve older Code-In transactions from the release origin.
- Build and test the production export at both a root URL and a site subpath. Check the relative assets, WASM worker, `skill.md`, infohash catalog, archive share links, and IQ-hosted `.torrent` URLs. Keep the Mainnet artifact separate from the Surfpool preview. Inspect the artifact for local endpoints and private configuration before approving publication.
- From `forevermagnet/web`, inspect the exact export with `node --import tsx scripts/publish-local-site.ts --plan --git-tree --dist /path/to/pages-export`. The local estimate uses the Surfpool publisher's asset format. Budget separately for the actual IQ Git push, Pages registration, and SNS changes.

## 2. Publish the frontend to IQ Git Pages after approval

1. Extract the reviewed ZIP into a dedicated directory containing only the static export. Run the commands from the directory containing `index.html` and `iqpages.json`. Keep `LICENSE.txt` and `NOTICE.txt` in the site tree. The private GitHub source checkout remains separate from the public IQ Git site repo.
2. Verify the publishing keypair and spend budget. The Mac's IQ Git CLI uses a local Solana keypair and its own Mainnet RPC setting. Once authorized, run this sequence for a new site.

   ```sh
   iqgit -n mainnet init
   iqgit -n mainnet create forever-magnet --public
   iqgit -n mainnet add .
   iqgit -n mainnet commit -m "Publish Forever Magnet"
   iqgit -n mainnet push
   iqgit -n mainnet pages deploy
   iqgit -n mainnet pages status
   ```

   `create`, `push`, and the first `pages deploy` write to Mainnet and spend SOL. `pages status` is read-only. The CLI prints a latest-commit browser URL and, when it can resolve the current tree, a gateway URL pinned to that tree. Record both, the commit-table address, and the reviewed Git commit. Keep `.iqgit/` for later updates. Sync the new export into the same directory, then add, commit, and push. Pages follows the latest pushed commit after the first registration. [IQ Git Pages](https://github.com/IQCoreTeam/iq-git-cli#pages) · [Pinned CLI source](https://github.com/IQCoreTeam/iq-git-cli/blob/157801397c9c62986f2986456f9ecdc27553d9f5/src/commands/pages.ts) · [BlockChan deployment](https://github.com/IQCoreTeam/iq-chan#iq-git-pages-solana)

## 3. Point `forevermagnet.sol` at the verified site

Test the latest-commit URL printed by `pages status`. Confirm it serves relative assets, archive links, and `skill.md` before using it as the permanent SNS destination. IQ Wide Web documents routing by the repo's commit-table address. [IQ Wide Web routing](https://github.com/IQCoreTeam/iq-wide-web#concrete-example--two-scenarios-for-an-sns-domain-owner)

Once the HTTPS site has passed its checks, the domain owner can set the SNS **URL** record to the verified Pages URL. If the available URL points to a specific `/site/<treeTxId>/index.html`, it pins the current release and needs an SNS update when the tree changes. Record the previous value before changing it. Test the bare name through an SNS-enabled browser. [SNS web resolution](https://guide.sns.id/domain-name/web-resolution.html) · [IQ Gateway SNS integration](https://github.com/IQCoreTeam/iq-gateway#sns--solsite-integration)

The current `https://forevermagnet.sol.site/` response is an SNS profile. The paid ZIP pins the browser burner to that exact HTTPS origin. Coordinate DNS, host routing, and TLS with the IQ hosting operator. Configure the edge to serve only the approved site tree and its assets, and verify that requests to generic gateway `/site` routes cannot serve other applications on that origin. Check the certificate and browser RPC CORS at the final hostname. The shared IQ Pages URL can serve a preview of this ZIP. To test or use paid uploads, open the dedicated origin. [IQ Gateway SNS integration](https://github.com/IQCoreTeam/iq-gateway#sns--solsite-integration)

## 4. Verify the live release and retain a rollback target

- Confirm both the Pages URL and the configured domain serve the approved app and `skill.md`. At `https://forevermagnet.sol.site`, publish a small file after approving the rehearsal spend. Open the resulting archive link in a fresh browser without a wallet and compare the bytes with the original. Record IQ and Solana costs, the Forever Magnet fee transfer, and the burner refund.
- Keep the last verified tree URL and export. If routing breaks, restore the last working SNS pointer. If the latest Pages build breaks, an approved corrective IQ Git commit can republish the known-good export.
- Verify the public IQ-backed `.torrent` and large payload through the selected Mainnet gateway. Check exact bytes, matching infohash, and the HTTP `206` range response. Use a reusable Mainnet fixture for this gateway check where available. Any new large publication needs its own approved spend.
