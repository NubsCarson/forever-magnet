# Forever Magnet archive reference

> Modified for Forever Magnet to use wallet-signed browser publication and align the reference Rust gateway fee to 0.005 SOL/MiB (with `FM_NO_FEE=1` opt-out).

The [static frontend](web/HOSTING.md) prepares a local file or a public single-file v1 torrent, checks its contents and presents a fee review. Paid browser and CLI uploads default to `0.005 SOL / MiB` to `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7`, with automatic `$WEIGHTS` (`9vv3fTog9tHyUV14QyxoRf1zT8WaerH7pLfCbYj6pump`, Token-2022) holder tiers: `100k+` gets `50% off` and `1M+` pays `0 SOL` app fee. The connected wallet approves publication. Small archives can compress blocks with WebAssembly. The production browser stores larger files as indexed raw chunks for HTTP range downloads. The archive reader verifies the reconstructed bytes before saving.

The optional .torrent attachment preserves the infohash of a matching public single-file v1 torrent. Open **Content** to download individual files from older multi-file archives.

## Local Rust reference tooling

The Rust codec is built as WebAssembly for the static frontend. The native gateway runs in local archival and BitTorrent protocol tests. Its test APIs work independently of the browser. Publishing through the native test tool uses the optional `FM_IQ_KEYPAIR` and `FM_SERVICE_FEE_RECIPIENT` settings below.

For a native protocol test, run the reference gateway on loopback with an existing Surfpool ledger and Rust 1.89 or later.

```sh
FM_SOLANA_RPC=http://127.0.0.1:19109 FM_HTTP_BIND=127.0.0.1:19271 \
FM_BT_BIND=127.0.0.1:19272 FM_BT_PUBLIC=127.0.0.1:19272 \
FM_PUBLIC_URL=http://127.0.0.1:19271 FM_UI_ORIGIN=http://127.0.0.1:19114 \
FM_TORRENT_PORT=19273 FM_TORRENT_DHT=0 cargo run --locked
```

## Storage and native protocol tests

The publisher inscribes lossless storage blocks. A final IQ inscription records the ordered block signatures, codecs, SHA-1 and SHA-256 digests, filename, byte length, MIME type, and full file digest. BitTorrent piece hashes are calculated from the original bytes. The Rust IQ client signs both legacy and v1 transactions and selects v1 when the RPC reports its feature active.

The reader accepts inline, session, and linked-list Code-In objects. For linked-list objects from the IQLabs SDK it follows the confirmed chunk transactions to the Genesis pointer, checks each chunk's writer and the declared count, then decodes the reconstructed object in write order. The RPC needs transaction history for every linked chunk.

The browser share page encodes the IQ signature in its URL. In the native protocol tests, the test tracker's announce URL also carries the signature. The Rust reference reconstructs the archive from the same Solana ledger and advertises a loopback peer. It supplies the standard BitTorrent metadata extension and serves verified blocks. Reconstruction reads the manifest and all data blocks from the same Solana ledger.

In the browser release, stock IQ Gateway serves the HTTPS web seed using the public IQ site manifest. The web-seed URL sits outside the original BitTorrent info dictionary.

| Environment variable | Default or use |
|---|---|
| `FM_SOLANA_RPC` | `http://127.0.0.1:8899` for a standalone local run |
| `FM_SOLANA_GENESIS_HASH` | Optional network pin for the native reference. |
| `FM_SOLANA_FALLBACK_RPC` | Optional same-network read endpoint. A pinned mainnet HTTPS primary defaults to `https://api.mainnet-beta.solana.com`. An empty value disables automatic fallback. |
| `FM_IQ_KEYPAIR` | Set to a Solana keypair JSON to enable publishing. Unset for a download-only gateway. |
| `FM_SERVICE_FEE_RECIPIENT` | Solana wallet public key for the `0.005 SOL / MiB` (`5,000,000` lamports/MiB) application service fee. Defaults to `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7`. |
| `FM_NO_FEE` | Set to `1` to opt out of the application service fee for local development or self-hosting. |
| `FM_HTTP_BIND` | `127.0.0.1:8686` |
| `FM_BT_BIND` | `127.0.0.1:6889` |
| `FM_PUBLIC_URL` | `http://127.0.0.1:8686`, advertised in generated trackers and web seeds |
| `FM_BT_PUBLIC` | `127.0.0.1:6889`, advertised to torrent clients |
| `FM_UI_ORIGIN` | `http://127.0.0.1:3000`, allowed browser origin |
| `FM_UPLOAD_TOKEN` | Publisher access token for a gateway listening beyond loopback |
| `FM_MAX_UPLOAD_BYTES` | `104857600` |
| `FM_TORRENT_DIR` | `.localnet/torrents`, download and session storage |
| `FM_SEED_DIR` | `.localnet/iq-seeds`, local info hash index for the selected ledger |
| `FM_TORRENT_PORT` | `6890`, TCP listening port for workspace BitTorrent peers |
| `FM_TORRENT_DHT` | `1`, set to `0` to disable DHT and LAN discovery |
| `FM_TORRENT_WORKSPACE` | `1`, set to `0` to run the archive peer without the download workspace and its listener |

The BitTorrent protocol behavior follows [BEP 3](https://www.bittorrent.org/beps/bep_0003.html), [BEP 9](https://www.bittorrent.org/beps/bep_0009.html), [BEP 10](https://www.bittorrent.org/beps/bep_0010.html), and [BEP 19](https://www.bittorrent.org/beps/bep_0019.html). IQ instruction layouts follow the [Code In IDL](https://github.com/IQCoreTeam/iqlabs-solana-sdk/blob/main/idl/code_in.json).
