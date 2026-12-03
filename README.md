# Forever Magnet

**Publish files to Solana. Share archives anyone can download without a wallet.**

Forever Magnet is a browser archive client built by the IQLabs community. Publish a file with your Solana wallet to store its compressed blocks through IQLabs Code-In. Share the archive link so the recipient's browser can read the transaction history, check the content hashes, and reconstruct the original file.

Archive recovery depends on an RPC retaining the relevant transaction history. Visitors can supply their own live and archive RPCs. The frontend is a static build and the IQ Gateway block cache is optional.

Choose **Add torrent → A magnet or .torrent** to convert a public single-file v1 torrent. Paged archive limits come from the block index and torrent metadata format. Web seeding above 512 KiB requires an IQ Gateway that supports streamed payloads. The browser retrieves and verifies the source, then your wallet approves publication of a new Forever Magnet. The new page has its own Solana inscription and the torrent retains its infohash. Use Search to open an existing archive for free.

## Run it locally

1. Start or reuse a local Surfpool ledger with the IQ Code-In program and simulated funds. Point a [stock IQ Gateway](https://github.com/IQCoreTeam/iq-gateway) at that ledger for site hosting and web-seed tests.
2. Build the [browser app](forevermagnet/web/HOSTING.md) and start its static preview.
3. Publish a small file and open its share link in a second browser session. Publishing incurs IQ and Solana fees on a real network. Downloads are available without a wallet.

## Host public torrents

The [IQ Git Pages setup](forevermagnet/web/HOSTING.md#pages-packaging) launches on stock `https://gateway.iqlabs.dev` first with zero self-hosted gateway ops or server bills. For supported public single-file v1 archives, use **Links → Save .torrent** to share metainfo with an IQ Gateway HTTP web seed. Stock `gateway.iqlabs.dev` serves single-object HTTP web seeds up to 512 KiB today, while streamed HTTP web seeding above 512 KiB is already implemented in upstream [IQCoreTeam/iq-gateway#40](https://github.com/IQCoreTeam/iq-gateway/pull/40) and will unlock automatically on `gateway.iqlabs.dev` once merged (self-hosting on Akash remains documented in [HOSTING.md](forevermagnet/web/HOSTING.md#bittorrent-web-seeds) as an optional alternative). A compatible BitTorrent client uses that `.torrent` to fetch the archived bytes over HTTP. Browser archive links also offer a verified download without a wallet for any supported archive size.

## Project and contributions

- [Archive format and historical Rust prototype](forevermagnet/README.md)
- [Product stories and Quint rules](spec/index.md)
- [Agent guide and terminal commands](.agents/skills/forever-magnet/SKILL.md)
- [Contribution guide](CONTRIBUTING.md)
- [Release and hosting checks](RELEASING.md)
- [Historical Surfpool probe and escrow tests](demo/surfpool/README.md)

The repository will open after Nubs manually tests and approves the release. The planned site address is `forevermagnet.sol`. See the [domain setup](forevermagnet/web/HOSTING.md#forevermagnetsol) for the Mainnet hosting steps.

## License and credits

Forever Magnet is available under the [MIT License](LICENSE). The project incorporates the original ForeverMagnet code with permission from its author. See [NOTICE](NOTICE) for attribution and provenance.
