# Forever Magnet archive reference

> Modified for Forever Magnet to use wallet-signed browser publication and make the reference Rust gateway fee opt-in.

The [static frontend](web/HOSTING.md) compresses a local file with WebAssembly and uses the connected wallet to publish its archive through the IQLabs SDK. Open a share URL or Code-In signature and select **Download from Solana** to reconstruct and save the original file in the browser. Start with the [Surfpool demo](../demo/surfpool/README.md) for local testing.

The optional .torrent attachment preserves the infohash of a matching public single-file v1 torrent. Open **Content** to download individual files from older multi-file archives.

## Reference Rust gateway

The Rust gateway and codec remain in this directory. To run the reference gateway against Surfpool on port 19109, use Rust 1.89 or later with `cargo run --locked` and set `FM_SOLANA_RPC=http://127.0.0.1:19109`. The reference gateway can also download from a swarm and publish its workspace transfers using its own HTTP API. Those flows use the optional `FM_IQ_KEYPAIR` and `FM_SERVICE_FEE_RECIPIENT` settings below. The static browser app uses the wallet flow.

For the gateway-backed browser demo, run the standalone peer on loopback with the existing Surfpool ledger.

```sh
FM_SOLANA_RPC=http://127.0.0.1:19109 FM_HTTP_BIND=127.0.0.1:19271 \
FM_BT_BIND=127.0.0.1:19272 FM_BT_PUBLIC=127.0.0.1:19272 \
FM_PUBLIC_URL=http://127.0.0.1:19271 FM_UI_ORIGIN=http://127.0.0.1:19114 \
FM_TORRENT_PORT=19273 FM_TORRENT_DHT=0 cargo run --locked
```

Build the browser app with `VITE_FM_SEED_PEER_URL=http://127.0.0.1:19271`. The helper imports public v1 magnets and serves verified archives over BitTorrent. The browser wallet publishes the IQ archive. The helper can run without `FM_IQ_KEYPAIR` for both operations.

## Public mainnet deployment

Point a DNS name at a public host and allow inbound TCP on ports 80, 443, and 6889. Run this from the repository root, with the hostname and public IPv4 address substituted.

```sh
FM_DOMAIN=seed.example.com FM_PUBLIC_IP=203.0.113.10 \
  docker compose -f forevermagnet/deploy/compose.yaml up --build -d
```

Caddy serves the static app and proxies the tracker and torrent downloads on the same HTTPS origin. The app uses that origin for its seed links. The Rust peer serves BitTorrent over TCP on 6889 and reconstructs original bytes from mainnet IQ Code-In. The public peer runs without a signing key. Users publish with their browser wallets. The public deployment serves archived torrents. Importing magnets from arbitrary swarms uses the local torrent workspace.

Set `FM_SOLANA_RPC` on the host to a mainnet RPC with complete history for the Rust peer. `FM_BROWSER_RPC` selects the browser's public RPC at build time. Both default to PublicNode. The official Solana public mainnet RPC is the default read fallback. Older inscriptions still depend on an RPC with the relevant history, and public RPCs are rate-limited. For an IQ Pages frontend on a separate origin, set `FM_UI_ORIGIN` on the peer to allow that frontend. Build the paid browser frontend with the dedicated origin and recipient settings in the [hosting guide](web/HOSTING.md#browser-upload-fees).

Open a known archive from another network, copy its magnet into a BitTorrent client, and verify the downloaded bytes. A second host can seed the same archive with the same infohash.

## Storage and seeding

The publisher inscribes lossless storage blocks. A final IQ inscription records the ordered block signatures, codecs, SHA-1 and SHA-256 digests, filename, byte length, MIME type, and full file digest. BitTorrent piece hashes are calculated from the original bytes. The Rust IQ client signs both legacy and v1 transactions and selects v1 when the RPC reports its feature active.

The reader accepts inline, session, and linked-list Code-In objects. For linked-list objects from the IQLabs SDK it follows the confirmed chunk transactions to the Genesis pointer, checks each chunk's writer and the declared count, then decodes the reconstructed object in write order. The RPC needs transaction history for every linked chunk.

The share page encodes the IQ signature in its URL. The magnet's tracker URL also carries the signature, so a freshly started gateway can read the manifest when the first client announces. The tracker returns the gateway's TCP peer address. The peer supplies the standard BitTorrent metadata extension and serves verified blocks. Single-file torrents also include an HTTP web seed with byte-range support. The web seed URL sits outside the original BitTorrent info dictionary. The upload workspace is temporary, and the seeding caches can be discarded. Reconstruction reads the manifest and all data blocks from the same Solana ledger.

The localnet links address the local machine. Distribution to other devices requires a reachable HTTPS gateway URL, a reachable TCP seed address, and a Solana RPC that retains the inscription transactions. For the same ledger and signature, another gateway can generate the same torrent infohash and advertise its own tracker and web-seed URLs. A gateway must remain reachable for clients that have no other peers, and the RPC must retain the full history for rebuilding the seed.

| Environment variable | Default or use |
|---|---|
| `FM_SOLANA_RPC` | `http://127.0.0.1:8899` for a standalone local run |
| `FM_SOLANA_GENESIS_HASH` | Optional network pin. The public deployment pins mainnet. |
| `FM_SOLANA_FALLBACK_RPC` | Optional same-network read endpoint. A pinned mainnet HTTPS primary defaults to `https://api.mainnet-beta.solana.com`. An empty value disables automatic fallback. |
| `FM_IQ_KEYPAIR` | Set to a Solana keypair JSON to enable publishing. Unset for a download-only gateway. |
| `FM_SERVICE_FEE_RECIPIENT` | Optional Solana wallet public key. Unset or empty disables the application service fee. |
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
