# Forever Magnet MacBook handoff

Start here when moving from the Windows Surfpool demo to the MacBook.

## What is ready

The browser publishes files and converts public single-file v1 torrents with a browser-reachable source. It verifies the bytes, writes through IQ Code-In, and gives the archive a share link. The CLI and agent guide share lookup and publication code. In qBittorrent, open the exported .torrent to use a gateway web seed without peers.

The Windows Surfpool QA run reconstructed and downloaded a 1 GiB + 513-byte archive byte-for-byte in qBittorrent. The later 2 GiB verified disk-cache run made zero Solana RPC calls after restarting the gateway with the whole archive cached. The Mac does not need the Windows cache or test wallet.

The [gateway patch](gateway/iq-gateway-chunked-site.patch) applies to IQCoreTeam/iq-gateway commit b39abf7e89ffba17b07d418c45bb68756f268689. It adds generic HTTP serving for verified multi-object site files and a compatibility reader for the existing Forever Magnet archive format. It includes the disk-cache and verified-root changes. Zo can review it separately. Those changes must be available on the gateway used for large web seeds. Stock IQ Gateway supports the single-object web seeds and IQ Pages hosting. The patch includes no tracker or peer listener.

## On the Mac

1. Clone the private GitHub repo, or fetch it if you already cloned it. Check out the QA branch below and use the browser wallet installed on the Mac.

   ```sh
   git clone --branch qa/macbook-launch https://github.com/NubsCarson/forever-magnet.git
   cd forever-magnet/forevermagnet/web
   npm ci
   npm run typecheck
   ```

2. Choose the exact release HTTPS origin and gateway. If the launch includes large web seeds, confirm the selected gateway serves the chunked route. To activate browser fees, use a dedicated HTTPS origin for the app.
3. Copy .env.mainnet-rehearsal.example to .env.mainnet-rehearsal.local. Fill in the exact HTTPS origin, Mac test wallet public key, and spend cap in lamports. The Mainnet build uses the public RPC defaults and IQ Gateway. Leave the RPC fields unset unless you explicitly want endpoint overrides. If enabling fees, set the approved funded fee recipient and set VITE_FM_UPLOAD_FEE_ORIGIN to the exact dedicated origin. Browser endpoint URLs are public. Keep wallet secrets inside the wallet.

   ```sh
   cp -n .env.mainnet-rehearsal.example .env.mainnet-rehearsal.local
   node --env-file=.env.mainnet-rehearsal.local --import tsx scripts/check-rehearsal-rpc.ts --config-only
   ```

4. Follow the [Mainnet rehearsal](../RELEASING.md#mainnet-rehearsal-for-archives). Validate the public live RPC from that origin. An older archive test may still need a visitor-provided archive RPC in Settings if the public endpoints lack its history. Approve one small paid test upload in the wallet and verify the fee transfer and refund. The full asset build needs the [Rust WASM toolchain](../forevermagnet/web/HOSTING.md).
5. After rehearsal, follow the [IQ Pages and SNS launch steps](iq-pages-launch.md). Verify the hosted site and .torrent from the chosen gateway before pointing forevermagnet.sol at it. Keep this GitHub repository private. Its rewritten branches are scrubbed, but superseded commits still resolve by hash. If GitHub does not purge them, open source from a separately verified clean repository.

## Fees and transaction formats

- **Forever Magnet** receives 0.005 SOL per MiB of original file bytes, rounded up to the nearest lamport, on successful fee-enabled browser publication. That is 0.005 SOL for 1 MiB or 0.05 SOL for 10 MiB. A torrent conversion uses the same fee. The burner pays the configured public recipient atomically with the final archive transaction. The local fee test used simulated SOL. The USA address in the template footer is a donation address. Configure a funded fee recipient separately.
- **IQ and Solana** have separate costs. The browser planner estimates IQ Code-In charges by object using 0.001 SOL for inline, 0.003 SOL for linked writes, or 0.005 SOL plus session rent for session writes. Solana transaction fees and any required account rent add to the quoted funding. The unused spendable burner balance is returned. Verify actual Mainnet amounts in rehearsal.
- **CLI, agent guide, and downloads.** CLI publications currently use the IQ and network fees without the Forever Magnet surcharge. The guide uses that CLI flow. Downloads and searches do not collect an app fee.
- **Technology in this build.** The browser uses the IQ SDK for Code-In, including inline, linked, and session writes, and Solana RPC for verification. IQ Git Pages hosts the proposed release. Local Surfpool and qBittorrent QA cover the on-chain readback and HTTP web seeds. For compatible Solana networks and RPCs, fresh browser-burner uploads and CLI keypair publications use Solana transaction v1 for payload and index objects. IQ Code-In uses up to 3,600 encoded bytes per chunk inside the 4,096-byte transaction envelope. Wallet approvals, fee settlement, refunds, and catalog finalization use legacy transactions. BitTorrent v1 is the independently verified torrent format.

## QA notes

The pinned Vibestack checkout and spec commands are in [Contributing](../CONTRIBUTING.md#vibestack-spec-checks). The current Surfpool rehearsal verified browser-burner and CLI writes with v1 transactions up to 3,955 bytes, exact archive readback, and a legacy root. The browser collected the quoted fee exactly once and kept the archive in the catalog. PublicNode passed the read-only transport check without RPC fields. The older Mainnet sample remains unverified with the default public RPCs. All 30 Vibestack model obligations passed. Manual review remains open. The web typecheck and static build passed. The gateway builds and 41 focused tests passed. The npm audit finding in WebTorrent's Node tracker dependency is absent from the shipped browser bundle according to the distribution source map. Keep the browser entrypoint when building and review the dependency before adding a server-side torrent client.
