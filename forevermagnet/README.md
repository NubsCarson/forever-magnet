# ForeverMagnet

> Modified for Forever Seed to make the application service fee opt-in.

ForeverMagnet turns any nonempty file into a share page, a BitTorrent v1 magnet, and a standard `.torrent`. A Rust WebAssembly worker packs each file in the browser before upload. It compares Zstandard, Brotli, and DEFLATE on 256 KiB blocks and keeps raw bytes whenever compression would take more storage. The Rust gateway verifies the packed data, estimates the SOL cost, and publishes it through IQ Labs Code In after approval. All downloads and torrents reconstruct the original bytes.

## Run on localnet

Install Rust with the WebAssembly target and LLVM tools, Clang, Node.js 22+, and Agave's Solana tools. FFmpeg with libx264 and AAC is needed for optional compatible torrent playback. Run these commands from the ForeverMagnet directory. Use a fresh local keypair for the first launch.

```sh
rustup target add wasm32-unknown-unknown
rustup component add llvm-tools
mkdir -p .localnet
solana-keygen new --no-bip39-passphrase --silent -o .localnet/payer.json
solana-test-validator --ledger .localnet/ledger --rpc-port 18899 \
  --url devnet \
  --clone-upgradeable-program 9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs \
  --clone EWNSTD8tikwqHMcRNuuNbZrnYJUiJdKq9UXLXSEU4wZ1 \
  --limit-blockstore-size 8000000 \
  --mint "$(solana-keygen pubkey .localnet/payer.json)"
```

Reuse the ledger and payer on restart. Start the API/peer gateway and UI in two more terminals.

```sh
FM_SOLANA_RPC=http://127.0.0.1:18899 \
FM_IQ_KEYPAIR="$PWD/.localnet/payer.json" \
cargo run --locked
```

```sh
cd web
npm ci
npm run dev -- --hostname 127.0.0.1
```

Open [ForeverMagnet](http://127.0.0.1:3000), choose a file, and select **Compress and estimate**. The gateway simulates IQ writes through the configured Solana RPC and estimates the wallet debit for the packed file and manifest, including transaction fees, IQ charges, and account funding. Select **Publish to IQ** within 15 minutes to start the on-chain writes. Open the resulting magnet or `.torrent` in a BitTorrent client. The UI's inscription field can reopen a share from its IQ signature.

Publication quotes include the Solana transaction fees, Code In program charges, and required account funding. By default, the application adds zero service fees. Set `FM_SERVICE_FEE_RECIPIENT` to a Solana wallet public key to enable the optional service fee. The rate is 0.0001 SOL per MiB of original data, rounded up across the quoted transactions with a one-lamport minimum per transaction. The quote lists this fee and any one-time funding needed to bring the recipient to the rent-exempt minimum. The first publication transaction includes that funding. Use a recipient distinct from the gateway payer and the Code In program's fee receiver.

## Download, seed, and play torrents

Open [Torrents](http://127.0.0.1:3000/torrents) and paste a v1 magnet or select a `.torrent` containing v1 metadata. The Rust gateway downloads from the BitTorrent swarm and seeds the downloaded pieces while the transfer is active. Select a transfer to see its files, download them to your browser, or pause and resume seeding. Closing the browser leaves transfers active on the gateway.

Choose **Play** on an audio or video file to start before the download finishes. Direct playback uses verified pieces and HTTP byte ranges, and the client prioritizes pieces around the current playback position. **Compatible playback** converts video to fragmented H.264/AAC MP4 as it plays, with sequential playback. A torrent needs a reachable peer or seed to fetch missing pieces.

Transfers and downloaded files persist under `.localnet/torrents`. The workspace is available on loopback HTTP binds. It uses a separate listening TCP port from the IQ-backed seeder. Existing ForeverMagnet shares include a **Use in ForeverMagnet** link that fills in their magnet.

### Create a forever seed from an existing torrent

Add a public BitTorrent v1 magnet or `.torrent` and let all its files finish downloading. Select the transfer, choose **Create forever seed**, and approve the SOL estimate. ForeverMagnet verifies every original torrent piece, compresses the storage blocks losslessly when that saves bytes, and inscribes the blocks and original `info` dictionary on IQ. Single-file and multifile torrents retain their original v1 info hash. This flow uses `FM_MAX_UPLOAD_BYTES` and supports public v1 metadata. Private, v2, and hybrid torrents are currently unsupported.

The new magnet and `.torrent` include a ForeverMagnet tracker that directs clients to the IQ-backed peer. With DHT enabled and a publicly reachable `FM_BT_PUBLIC` address, the gateway also advertises the original info hash so clients using the existing magnet can find the seed through DHT. The gateway keeps an info-hash-to-inscription index for that advertisement across restarts. A fresh gateway can recover the same seed with the inscription signature and access to the original ledger's transaction history. It can serve all files without access to the original swarm or the workspace downloads.

## Storage and seeding

The gateway inscribes lossless storage blocks. A final IQ inscription records the ordered block signatures, codecs, SHA-1 and SHA-256 digests, filename, byte length, MIME type, and full file digest. BitTorrent piece hashes are calculated from the original bytes. The Rust IQ client signs both legacy and v1 transactions and selects v1 when the RPC reports its feature active.

The reader accepts inline, session, and linked-list Code-In objects. For linked-list objects from the IQLabs SDK it follows the confirmed chunk transactions to the Genesis pointer, checks each chunk's writer and the declared count, then decodes the reconstructed object in write order. The RPC needs transaction history for every linked chunk.

The share page encodes the IQ signature in its URL. The magnet's tracker URL also carries the signature, so a freshly started gateway can read the manifest when the first client announces. The tracker returns the gateway's TCP peer address. The peer supplies the standard BitTorrent metadata extension and serves verified blocks. A `.torrent` created from a direct file upload also includes an HTTP web seed supporting byte ranges. The upload workspace is temporary, and the seeding caches can be discarded. Reconstruction reads the manifest and all data blocks from the same Solana ledger.

The localnet links address the local machine. Distribution to other devices requires a reachable HTTPS gateway URL, a reachable TCP seed address, and a Solana RPC that retains the inscription transactions. For the same ledger and signature, another gateway can generate the same torrent infohash and advertise its own tracker and web-seed URLs. A gateway must remain reachable for clients that have no other peers, and the RPC must retain the full history for rebuilding the seed.

| Environment variable | Default or use |
|---|---|
| `FM_SOLANA_RPC` | `http://127.0.0.1:8899` |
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
| `NEXT_PUBLIC_FM_API_URL` | `http://127.0.0.1:8686`, set when building or running the Next.js UI |

The BitTorrent protocol behavior follows [BEP 3](https://www.bittorrent.org/beps/bep_0003.html), [BEP 9](https://www.bittorrent.org/beps/bep_0009.html), [BEP 10](https://www.bittorrent.org/beps/bep_0010.html), and [BEP 19](https://www.bittorrent.org/beps/bep_0019.html). IQ instruction layouts follow the [Code In IDL](https://github.com/IQCoreTeam/iqlabs-solana-sdk/blob/main/idl/code_in.json).
