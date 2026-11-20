# Forever Magnet

**Publish files to Solana. Share archives anyone can download without a wallet.**

Forever Magnet is a browser archive client built by the IQLabs community. Publish a file with your Solana wallet to store its compressed blocks through IQLabs Code-In. Share the archive link so the recipient's browser can read the transaction history, check the content hashes, and reconstruct the original file.

Archive recovery depends on an RPC retaining the relevant transaction history. Visitors can supply their own live and archive RPCs. The frontend is a static build and the IQ Gateway block cache is optional.

Use **Import magnet** to search the catalog by v1 infohash, magnet, or local .torrent. Preparing a new archive checks for an existing copy before asking for wallet approval.

## Run it locally

1. Start the [Surfpool demo](demo/surfpool/README.md) for a local Solana ledger with simulated funds.
2. Build the [browser app](forevermagnet/web/HOSTING.md) and start its static preview.
3. Publish a small file and open its share link in a second browser session. Publishing incurs IQ and Solana fees on a real network. Downloads are available without a wallet.

The Surfpool demo also includes an experimental BitTorrent probe and escrow program for testing seed payouts. Archive download uses Solana RPC.

## Host public torrents

The [standalone deployment configuration](forevermagnet/README.md#public-mainnet-deployment) serves the website, HTTPS tracker and archive downloads from one hostname, with the BitTorrent peer on TCP port 6889. The IQ Git Pages setup can serve the website and web-seeded `.torrent` links using stock IQ Gateway.

## Project and contributions

- [Archive format and Rust reference](forevermagnet/README.md)
- [Product stories and Quint rules](spec/index.md)
- [Agent guide and terminal commands](.agents/skills/forever-magnet/SKILL.md)
- [Contribution guide](CONTRIBUTING.md)
- [Release and hosting checks](RELEASING.md)

The repository will open after Nubs manually tests and approves the release. The planned site address is `forevermagnet.sol`. See the [domain setup](forevermagnet/web/HOSTING.md#forevermagnetsol) for the Mainnet hosting steps.

## License and credits

Forever Magnet is available under the [MIT License](LICENSE). The project incorporates the original ForeverMagnet code with permission from its author. See [NOTICE](NOTICE) for attribution and provenance.
