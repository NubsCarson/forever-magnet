# MacBook Mainnet rehearsal budget

**Plan to have 0.60 SOL available across the two rehearsal wallets.** Set aside 0.10 SOL in the browser test wallet and 0.50 SOL in the IQ Git publishing wallet. The combined fresh-wallet estimate is about 0.50 SOL before extra headroom. These are planning amounts. Wait for Zo's review and your spend approval before funding or publishing. [Gateway PR #40](https://github.com/IQCoreTeam/iq-gateway/pull/40)

## Browser upload of 512 KiB + 1 byte

A fresh-burner quote from the app used live read-only Mainnet RPC data and selected Solana v1 for the payload. The test file contained two distinct 256 KiB chunks and a one-byte tail. The app planned seven objects, including the torrent metadata and indexes. Its funding quote was **0.074137405 SOL** plus a **0.000005 SOL** wallet signature fee for funding.

| Quote component | SOL |
| --- | ---: |
| First-use IQ accounts | 0.050586640 |
| Estimated IQ Code-In fees | 0.017000000 |
| Session rent | 0.002255520 |
| Forever Magnet fee to the USA address | 0.002500005 |
| Burner balance reserve | 0.000650240 |
| Network fee allowance and funding signature | 0.001150000 |
| Estimated maximum wallet debit | **0.074142405** |

The quote includes rent retained in IQ accounts and a network fee allowance. The app returns unused spendable burner funds after publication. Compare the amount shown in the browser with the approved cap before signing.

## First IQ Pages publication

The approved ZIP has 24 files and 2,049,484 uncompressed bytes. The model uses the pinned IQ Git CLI 0.1.12 and its legacy Solana SDK. Expect roughly 3,250 transactions for assets and about 3,265 in total after the site tree, rows, setup, and Pages fee. The shared IQ Git registry and Pages gallery accounts exist on Mainnet. The model assumes a new public IQ Git repo, a fresh publishing wallet, and all assets written from scratch.

| Estimate component | SOL |
| --- | ---: |
| One-time Pages registration fee | 0.20000 |
| Estimated IQ Code-In fees for assets, tree, and rows | 0.10500 |
| Session rent | 0.01579 |
| Estimated creation fees and rent for the repo list and commit tables | 0.03717 |
| First-use IQ account rent allowance | 0.05059 |
| Estimated base network fees | 0.01633 |
| Fresh-wallet total before extra headroom | **0.42487** |

Budget **about 0.43–0.45 SOL** for a first Pages publication. The suggested 0.50 SOL balance leaves room for account growth and fee variation. The `pages deploy` step alone has the 0.20 SOL registration fee plus the small row and network charges. Existing accounts or reusable assets can reduce the first-publication estimate. SNS record writes and hosting or RPC subscriptions have separate budgets.

The registration fee comes from the published CLI bundle. The estimates combine the exact ZIP layout, the current Mainnet rent floors for representative accounts, the app's IQ fee model, and a measured 5,000-lamport single-signature fee. The selected RPC did not return the older registration receipt. These figures estimate the live run. [Pinned IQ Git CLI](https://www.npmjs.com/package/@iqlabs-official/iq-git-cli/v/0.1.12) · [Pages deploy source](https://github.com/IQCoreTeam/iq-git-cli/blob/157801397c9c62986f2986456f9ecdc27553d9f5/src/commands/pages.ts) · [Solana fee structure](https://solana.com/docs/core/fees/fee-structure)

## Full Surfpool Pages rehearsal

IQ Git CLI 0.1.12 ran `init`, `create`, `add`, `commit`, `push`, `pages deploy`, and `pages status` using a disposable local wallet. The runner restricted network requests to the loopback Surfpool and Gateway endpoints. Gateway served all 24 files and 2,049,484 bytes exactly as extracted from the verified Mac ZIP. The local site tree signature was `6oS1m1CccZMwGYAkkaS3mcMKka5sgFQzcza1gbnoi5zkttXoUCGXUfhYaP4B7FwzZDifPL1xfqm9tv8KpkUznR9`.

| Step | Observed simulated SOL |
| --- | ---: |
| Repo setup | 0.144397520 |
| Publish assets and commit | 0.135244560 |
| Pages registration | 0.239039840 |
| Total | **0.518681920** |

The local run logged 3,268 transaction submissions. It created a shared Git registry table, a Pages root, and a Pages gallery table, totaling 0.062388120 simulated SOL in setup already present on Mainnet. Surfpool also used higher rent floors than the live Mainnet quote. The Mainnet planning balances above use the live rent floors and existing shared accounts.

## Prepare on the Mac without spending

From the private `qa/macbook-launch` checkout, verify the Pages ZIP and make a test file locally. The file is 524,289 bytes and the command creates it only if the path is unused.

```sh
(cd release && shasum -a 256 -c forever-magnet-pages.zip.sha256)
node -e 'const {randomBytes}=require("node:crypto"); require("node:fs").writeFileSync("mainnet-rehearsal.bin",randomBytes(524289),{flag:"wx"})'
wc -c mainnet-rehearsal.bin
```

After installing the web checkout dependencies, this command checks the pinned browser origin and Mainnet RPC transport using reads only.

```sh
cd forevermagnet/web
npm ci
node --import tsx scripts/check-rehearsal-rpc.ts --origin https://forevermagnet.sol.site
```

Record the browser test wallet's public key and the approved lamport cap in the ignored rehearsal profile before the paid test. Use the paid origin and fee recipient from `.env.pages-paid-streaming`. The local profile check validates this configuration. Review the actual browser funding amount separately before signing. The publishing keypair stays in the Mac's local IQ Git CLI configuration. [MacBook handoff](macbook-launch-handoff.md)

## After review and spend approval

1. Verify the intended Mainnet gateway serves the generic chunked path. Publish the verified Pages ZIP from the Mac and serve it at the dedicated HTTPS origin.
2. Upload the 524,289-byte file and capture the archive signature, the USA fee transfer, and the burner refund. Confirm the SHA-256 and a cold cross-chunk HTTP 206 response. Import the exported `.torrent` in qBittorrent with peer discovery disabled and verify the downloaded bytes.
3. Check the deployment row and fee transfer before retrying a Pages deploy that times out. The CLI writes the row and pays the fee in separate transactions. Point the SNS name at the site after the checks pass.
