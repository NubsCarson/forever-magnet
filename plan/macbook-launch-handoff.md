# Forever Magnet MacBook handoff

Start here when moving from the Windows Surfpool demo to the MacBook.

## What is ready

The browser publishes files and converts public single-file v1 torrents with a browser-reachable source. It verifies the bytes, writes through IQ Code-In, and gives the archive a share link. The CLI and agent guide share lookup and publication code.

The Pages candidate uses the public Solana RPC defaults and stock IQ Gateway. Up to 512 KiB, the browser can publish a single-object HTTP web seed. Open its exported `.torrent` in qBittorrent to download over HTTP with zero peers. Larger files still publish and download in the browser. Enabling web seeds for those files requires `VITE_FM_STREAMED_WEB_SEEDS=1` and a gateway that supports streamed `/site` files.

The Windows Surfpool QA run reconstructed and downloaded a 1 GiB + 513-byte archive byte-for-byte in qBittorrent. The later 2 GiB verified disk-cache run made zero Solana RPC calls after restarting the gateway with the whole archive cached. The Mac does not need the Windows cache or test wallet.

The [gateway patch](gateway/iq-gateway-chunked-site.patch) applies to IQCoreTeam/iq-gateway commit b39abf7e89ffba17b07d418c45bb68756f268689. It adds generic HTTP serving for verified multi-object site files and a compatibility reader for the existing Forever Magnet archive format. It includes the disk-cache and verified-root changes. Zo can review it separately. Those changes must be available on the gateway used for large web seeds. Stock IQ Gateway supports the single-object web seeds and IQ Pages hosting. The patch includes no tracker or peer listener.

## On the Mac

1. Download `release/forever-magnet-pages.zip` and its SHA-256 file from the private `qa/macbook-launch` branch. Verify the digest and extract the ZIP into a new directory dedicated to IQ Git Pages. The upload tree starts at `index.html` and `iqpages.json`. The Mac does not need to rebuild the frontend or install Rust to publish that export.

2. Install the reviewed IQ Git CLI on the Mac and prepare a funded Solana publishing keypair in its local config. The IQ Git CLI signs with a keypair JSON file. Use your browser wallet separately for the app rehearsal. Configure the CLI's Mainnet RPC when prompted. Browsers loading the app use the public RPC defaults and IQ Gateway from the export.

   ```sh
   shasum -a 256 -c forever-magnet-pages.zip.sha256
   npm install -g @iqlabs-official/iq-git-cli@0.1.12
   iqgit -n mainnet wallet balance
   ```

3. Start with the stock IQ Pages URL or an operator-confirmed dedicated HTTPS origin. Follow the [IQ Pages deployment commands](iq-pages-launch.md#2-publish-the-frontend-to-iq-git-pages-after-approval) once you approve the publishing spend. Test the served assets, a small `.torrent` through stock IQ Gateway, and a wallet-free browser download before setting the SNS record.

4. When the small Mainnet app rehearsal is approved, follow the [Mainnet rehearsal](../RELEASING.md#mainnet-rehearsal-for-archives). If you need the rehearsal tooling or want to rebuild, use the private QA checkout and the [Rust WASM toolchain](../forevermagnet/web/HOSTING.md). Fill in the exact HTTPS origin, test wallet public key, and spend cap in the ignored local profile. Leave the app RPC URL fields empty to use the public defaults. An older archive may require a visitor-provided archive RPC in Settings if the public endpoints lack its history.

   ```sh
   git clone --branch qa/macbook-launch https://github.com/NubsCarson/forever-magnet.git
   cd forever-magnet/forevermagnet/web
   npm ci
   cp -n .env.mainnet-rehearsal.example .env.mainnet-rehearsal.local
   node --env-file=.env.mainnet-rehearsal.local --import tsx scripts/check-rehearsal-rpc.ts --config-only
   ```

5. The Pages candidate leaves the Forever Magnet fee off. To turn it on, approve a funded treasury public key and a dedicated HTTPS origin serving only the app and its assets. Rebuild with `VITE_FM_SERVICE_FEE_RECIPIENT` and `VITE_FM_UPLOAD_FEE_ORIGIN`, then rehearse a paid upload at that origin and verify the fee transfer and refund. A shared gateway or Pages hostname is suitable for the fee-free archive build.

6. Keep this GitHub repo private. Superseded commits still resolve by hash. Use a separately verified clean repository for public source if GitHub has not purged those commits.

## Fees and transaction formats

- **Forever Magnet** receives 0.005 SOL per MiB of original file bytes, rounded up to the nearest lamport, on successful fee-enabled browser publication. That is 0.005 SOL for 1 MiB or 0.05 SOL for 10 MiB. A torrent conversion uses the same fee. The burner pays the configured public recipient atomically with the final archive transaction. The local fee test used simulated SOL. The USA address in the template footer is a donation address. Configure a funded fee recipient separately.
- **IQ and Solana** have separate costs. The browser planner estimates IQ Code-In charges by object using 0.001 SOL for inline, 0.003 SOL for linked writes, or 0.005 SOL plus session rent for session writes. Solana transaction fees and any required account rent add to the quoted funding. The unused spendable burner balance is returned. Verify actual Mainnet amounts in rehearsal.
- **CLI, agent guide, and downloads.** CLI publications currently use the IQ and network fees without the Forever Magnet surcharge. The guide uses that CLI flow. Downloads and searches do not collect an app fee.
- **Technology in this build.** The browser uses the IQ SDK for Code-In, including inline, linked, and session writes, and Solana RPC for verification. On compatible Solana networks and RPCs, fee-enabled browser-burner uploads and CLI keypair publications use Solana transaction v1 for payload and index objects. IQ Code-In uses up to 3,600 encoded bytes per chunk inside the 4,096-byte transaction envelope. Direct browser wallet writes in the fee-free candidate, wallet approvals, fee settlement, refunds, and catalog finalization use legacy transactions. BitTorrent v1 is the torrent metadata format.

## QA notes

The pinned Vibestack checkout and spec commands are in [Contributing](../CONTRIBUTING.md#vibestack-spec-checks). The current Surfpool rehearsal verified browser-burner and CLI writes with v1 transactions up to 3,955 bytes, exact archive readback, and a legacy root. The browser collected the quoted fee exactly once and kept the archive in the catalog. PublicNode passed the read-only transport check without RPC fields. The older Mainnet sample remains unverified with the default public RPCs. All 30 Vibestack model obligations passed. Manual review remains open. The web typecheck and static build passed. The gateway builds and 41 focused tests passed. The npm audit finding in WebTorrent's Node tracker dependency is absent from the shipped browser bundle according to the distribution source map. Keep the browser entrypoint when building and review the dependency before adding a server-side torrent client.

The latest desktop and mobile Surfpool preview checks opened Browse, applied the Audio filter, searched by file name, and opened a matching archive with I'm Feeling Lucky. Browse showed its first row within half a second and read about 355 RPC responses per page, down from about 4,700 before the manifest-only listing change. Stock IQ Gateway recovered a v1 payload and served an exact HTTP 206 range. With `/data` warmed, the same gateway served the range from its cache after restart without fetching Solana history again.
