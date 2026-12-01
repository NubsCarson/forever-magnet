# Forever Magnet MacBook handoff

Start here when moving from the Windows Surfpool demo to the MacBook.

The [Mainnet rehearsal budget](macbook-mainnet-rehearsal-budget.md) records the read-only funding estimates, ZIP checksum check, and 524,289-byte rehearsal fixture.

## What is ready

The browser publishes files and converts public single-file v1 torrents with a browser-reachable source. It verifies the bytes, writes through IQ Code-In, and gives the archive a share link. The CLI and agent guide share lookup and publication code.

The primary private Pages ZIP enables streamed web seeds and the browser upload fee. It uses the public Solana RPC defaults, `https://gateway.iqlabs.dev` as primary read gateway with `https://gateway.solanainternet.com` as secondary fallback, Wallet Standard multi-wallet support (Phantom, Solflare, Backpack, etc.), and best-effort `POST /table/<tablePda>/notify` cache notifications after confirmed catalog/seed writes. Its default web-seed endpoint is `https://gateway.solanainternet.com`. The endpoint responds today. Its streamed `/site` support still needs a Mainnet test. Selecting or explicitly confirming a Primary gateway in Settings (or Upload → Advanced) overrides the web-seed endpoint predictably; changing only RPC settings preserves `https://gateway.solanainternet.com`.

The [pinned stock-gateway ZIP](https://github.com/NubsCarson/forever-magnet/tree/dc6bdf70e4a5b8323a1ad86d74a372996dbd7041/release) remains available. It supports single-object HTTP web seeds up to 512 KiB, larger browser downloads, and IQ and Solana charges without a Forever Magnet fee.

The generic-only gateway served a 1 GiB + 913-byte Surfpool fixture in qBittorrent with a matching SHA-256 and zero BitTorrent peers. The fixture reused three raw Code-In objects across 4,097 logical chunks. Exact HTTP 206 reads crossed an index boundary and the partial final chunk. A separate generic fixture showed zero additional RPC reads for the same file after a gateway restart with its verified disk cache. The Mac does not need the Windows cache or test wallet.

The [gateway patch](gateway/iq-gateway-chunked-site.patch) applies to IQCoreTeam/iq-gateway commit b39abf7e89ffba17b07d418c45bb68756f268689. It adds generic HTTP serving and a verified disk cache for multi-object site files. New streamed archives point to one generic tree of raw payload chunks and store the exact torrent info bytes separately. The gateway can serve those files without knowing the archive format. Stock IQ Gateway supports single-object web seeds and IQ Pages hosting. Existing archives remain readable in the app and CLI. A large torrent created with the old streamed format needs a fresh generic publication to get a new peerless web-seed URL.

## On the Mac

1. Download `release/forever-magnet-pages.zip` and its SHA-256 file from the [private QA branch](https://github.com/NubsCarson/forever-magnet/tree/qa/macbook-launch/release). Verify the digest and extract the ZIP into a new directory dedicated to IQ Git Pages. The upload tree starts at `index.html` and `iqpages.json`. The Mac can publish that export without a frontend rebuild or Rust installation.

2. Install the reviewed IQ Git CLI on the Mac and prepare a funded Solana publishing keypair in its local config. The IQ Git CLI signs with a keypair JSON file. Use your browser wallet separately for the app rehearsal. Configure the CLI's Mainnet RPC when prompted. Browsers loading the app use the public RPC defaults and IQ Gateway from the export.

   ```sh
   shasum -a 256 -c forever-magnet-pages.zip.sha256
   npm install -g @iqlabs-official/iq-git-cli@0.1.12
   iqgit -n mainnet wallet balance
   ```

3. Confirm `https://gateway.solanainternet.com` runs the streamed gateway patch (PR `#40`) and verify the **`iq-wide-web` `/site/*` origin-isolation prerequisite**: live `iq-wide-web` currently excludes `/site/*` from its `*.sol.site` middleware matcher, so direct `https://forevermagnet.sol.site/site/<txId>` routes MUST be blocked (`404`) on `iq-wide-web` before opening paid uploads on `https://forevermagnet.sol.site` (or host the paid origin on a dedicated isolated vhost/CDN). Configure `forevermagnet.sol` using the live IQ Pages SNS format: `CNAME` → `sns.iqlabs.dev` plus `Record.SOL` (or `Record.TXT`) → `commitTablePda(owner, "forever-magnet")` (do **not** use `Record.Url`, which fails `/sns/tls-check` and is legacy Brave-only). Follow the [IQ Pages deployment commands](iq-pages-launch.md#2-publish-the-frontend-to-iq-git-pages-after-approval) after the publishing spend is approved.

4. When the Mainnet rehearsal spend is approved, follow the [Mainnet rehearsal](../RELEASING.md#mainnet-rehearsal-for-archives) at `https://forevermagnet.sol.site`. Verify the browser fee transfer, burner refund, and wallet-free download. Use an existing streamed archive or a file one byte over 512 KiB to check HTTP ranges and a zero-peer qBittorrent download through the live gateway. Fill in the exact HTTPS origin, test wallet public key, and spend cap in the ignored local profile. Leave the app RPC URL fields empty to use the public defaults. An older archive may require a visitor-provided archive RPC in Settings if the public endpoints lack its history. Use the private QA checkout for the rehearsal tooling.

   ```sh
   git clone --branch qa/macbook-launch https://github.com/NubsCarson/forever-magnet.git
   cd forever-magnet/forevermagnet/web
   npm ci
   cp -n .env.mainnet-rehearsal.example .env.mainnet-rehearsal.local
   node --env-file=.env.mainnet-rehearsal.local --import tsx scripts/check-rehearsal-rpc.ts --config-only
   ```

5. If the reviewed ZIP needs to change, rebuild with the [Rust WASM toolchain](../forevermagnet/web/HOSTING.md) using `npm run build -- --mode pages-paid-streaming --outDir dist-pages-paid-streaming`. The paid build targets exactly `https://forevermagnet.sol.site`. Shared IQ Pages URLs can preview the static export. Open the dedicated hostname for paid browser uploads.

6. Keep this GitHub repo private. Superseded commits still resolve by hash. Use a separately verified clean repository for public source if GitHub has not purged those commits.

## Fees and transaction formats

- **Forever Magnet** receives 0.005 SOL per MiB of original file bytes, or 5.12 SOL per GiB, rounded up to the nearest lamport. A torrent conversion uses the same fee. The burner pays `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7` atomically with the final archive transaction. This public key also appears in the donation footer. A read-only check confirmed it is a funded Mainnet system account. The fee transfer and refund have been tested with Surfpool's simulated SOL.
- **IQ and Solana** have separate costs. The browser planner estimates IQ Code-In charges by object using 0.001 SOL for inline, 0.003 SOL for linked writes, or 0.005 SOL plus session rent for session writes. Solana transaction fees and any required account rent add to the quoted funding. The unused spendable burner balance is returned. Verify actual Mainnet amounts in rehearsal.
- **CLI, agent guide, and downloads.** CLI (`scripts/forever-magnet.ts`) and `/skill.md` agent publications default to the same **0.005 SOL / MiB** (`5,000,000` lamports/MiB) atomic Forever Magnet fee paid to `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7` on archive finalization. Local dev and self-hosters can opt out explicitly with `--no-fee` or `FM_NO_FEE=1`. Downloads, browsing, searches, and catalog reuse charge 0 app fee.
- **Technology in this build.** The browser uses the IQ SDK for Code-In, including inline, linked, and session writes, and Solana RPC for verification. On compatible Solana networks and RPCs, fee-enabled browser-burner uploads and CLI keypair publications use Solana transaction v1 for payload and index objects. IQ Code-In uses up to 3,600 encoded bytes per chunk inside the 4,096-byte transaction envelope. Wallet approvals, fee settlement, refunds, and catalog finalization use legacy transactions. BitTorrent v1 is the torrent metadata format.

## QA notes

The pinned Vibestack checkout and spec commands are in [Contributing](../CONTRIBUTING.md#vibestack-spec-checks). The current Surfpool rehearsal verified browser-burner and CLI writes with v1 transactions up to 3,955 bytes, exact archive readback, and a legacy root. The browser collected the quoted fee exactly once and kept the archive in the catalog. PublicNode passed the read-only transport check without RPC fields. The older Mainnet sample remains unverified with the default public RPCs. All 30 Vibestack model obligations passed. Manual review remains open. The web typecheck and static build passed. The gateway builds and 41 focused tests passed. The npm audit finding in WebTorrent's Node tracker dependency is absent from the shipped browser bundle according to the distribution source map. Keep the browser entrypoint when building and review the dependency before adding a server-side torrent client.

The latest desktop and mobile Surfpool preview checks opened Browse, applied the Audio filter, searched by file name, and opened a matching archive with I'm Feeling Lucky. Browse showed its first row within half a second and read about 355 RPC responses per page, down from about 4,700 before the manifest-only listing change. Stock IQ Gateway recovered a v1 payload and served an exact HTTP 206 range. With `/data` warmed, the same gateway served the range from its cache after restart without fetching Solana history again.

A 512 KiB + 1-byte browser conversion published the generic format on Surfpool, preserved the original infohash, and transferred 2,500,005 simulated lamports to the USA recipient exactly once. The generic-only gateway served the original file and an exact cross-chunk HTTP range. The browser recovered the same bytes from the archive link.

The [gateway review and evidence](gateway/review.md) cover the updated response memory budget, reuse of the gateway data cache, rebuild from a clean base, and the repeated zero-peer qBittorrent test.
