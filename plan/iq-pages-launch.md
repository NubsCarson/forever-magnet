# Forever Magnet on IQ Git Pages

Host the Forever Magnet frontend on the IQLabs Git Pages stack and use `forevermagnet.sol` as the public entry point. The source repo stays private until Nubs approves opening it. The IQ Pages release will contain the reviewed static export from `forevermagnet/web`, including `index.html`, `iqpages.json`, the codec, and `skill.md`.

The current stage is local Surfpool QA. Start on the Mac with the [MacBook handoff](macbook-launch-handoff.md) before Mainnet writes, IQ Pages publishing, or SNS changes.

## Scrub before opening the source

Keep the GitHub repository private until Nubs reviews and approves a scrubbed release. Check the current tree and every ref and history intended for publication for credentials, key material, private configuration, personal data, and unpublished fixtures. Review GitHub issues, pull requests, release assets, and Actions logs and artifacts as well. Keep the license and valid upstream attribution in the release. Compare the scrubbed public tip against the tested private build before changing visibility.

## Launch scope

The Pages candidate uses stock IQ Gateway for the frontend, hosted `.torrent` metainfo, and single-object HTTP web seeds on uploads up to 512 KiB. Larger archives still publish and download in the browser. To publish a web seed for a larger archive, enable `VITE_FM_STREAMED_WEB_SEEDS=1` on a build whose gateway includes the [chunked-file patch](gateway/iq-gateway-chunked-site.patch) or an equivalent `/site` implementation. Verify the gateway's public byte-range responses and a peerless qBittorrent download against the original file.

The browser and CLI can recover archives directly from Solana RPC. Wallet writes go directly to the selected Solana RPC. Users can supply their own compatible live and archive RPCs.

The Pages candidate uses the public live and history RPC defaults and stock IQ Gateway for supported archive and catalog reads. Settings let visitors provide a primary gateway, alternatives, and custom RPCs. The selected live Solana RPC submits wallet and burner writes. The candidate charges IQ and Solana costs only. Enabling the Forever Magnet browser fee requires a separate build with a dedicated HTTPS origin and funded treasury public key, followed by an approved Mainnet payment rehearsal.

The stock `/data/<signature>` cache stores decoded Code-In objects. Stock `/site` can reuse those objects when serving a file. A cold cache still needs transaction history. BlockChan's `/table/<tablePda>/notify` refreshes IQ database row caches and reads the submitted transaction from RPC. Forever Magnet's Code-In archive publications use an address index and do not submit table notifications. [IQ Gateway API](https://github.com/IQCoreTeam/iq-gateway#api-reference)

Keep the main navigation focused on browsing, publishing, and importing magnets. Existing workspace links open in a read-only compatibility viewer when the build sets the original IQ root and owner.

Conversion retrieves a public single-file v1 source from an IQ archive, a web seed, or compatible WebRTC peers. It can also accept the original file with its metainfo. It verifies the pieces, quotes an IQ upload, and preserves the original infohash. Eligible archives also receive a gateway web seed. Open the exported `.torrent` in qBittorrent for a peerless download.

## 1. Prepare the release locally

- Pick the release commit from `main` after Nubs tests the browser and terminal flows. Use the [release checks](../RELEASING.md) and the [hosting guide](../forevermagnet/web/HOSTING.md).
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

The current `https://forevermagnet.sol.site/` response is an SNS profile. To serve the app there, confirm the required CNAME, host-routing record, and TLS setup with the IQ hosting operator. Check DNS, the certificate, and browser RPC CORS from the exact final HTTPS origin. [IQ Gateway SNS integration](https://github.com/IQCoreTeam/iq-gateway#sns--solsite-integration)

## 4. Verify the live release and retain a rollback target

- Confirm both the Pages URL and the configured domain serve the approved app and `skill.md`. Publish a small file after approving the rehearsal spend. Open the resulting archive link in a fresh browser without a wallet and compare the bytes with the original. Record the IQ and Solana costs. For a fee-enabled build, also record the Forever Magnet transfer and burner refund.
- Keep the last verified tree URL and export. If routing breaks, restore the last working SNS pointer. If the latest Pages build breaks, an approved corrective IQ Git commit can republish the known-good export.
- Verify the public IQ-backed `.torrent` and payload through stock gateway routes. Check exact bytes, matching infohash, and the HTTP `206` range response from the final gateway URL.
