---
name: forever-magnet
description: Find, verify, download, and publish Forever Magnet archives on Solana. Use for v1 infohash or torrent lookup, wallet-signed IQ Code-In, and sharing IQ-backed torrents.
---

# Forever Magnet

Use the local checkout of [Forever Magnet](https://github.com/NubsCarson/forever-magnet). If you received this guide from `/skill.md`, get access to that checkout before running commands. The guide is static and the commands run on the user's PC.

## Pick the network

- Use the user's selected Solana network and live RPC. The terminal defaults to the local Surfpool RPC at `http://127.0.0.1:19109`. Get the expected genesis hash from the trusted local demo status or the selected cluster's documentation before any write.
- Read operations need no wallet. For an authorized write, use the path to a user-selected Solana keypair JSON already on the PC. Ask only for its path and, when needed, its public address. Keep keys and recovery phrases out of chat, logs, commands, and HTTP requests. Verify or derive the public key with `solana-keygen pubkey PATH`.
- A Surfpool keypair and balance are for the simulated ledger. Use the approved wallet and spend limit if the user requests Mainnet writes. Tell the user what will be public and show the applicable fee or quote before sending. For an uncertain send, check the known transaction before considering a retry.

## Upload fees

- By default, CLI and agent `publish --send` uploads include the same **0.005 SOL / MiB** (`5,000,000` lamports per `1,048,576` original file bytes, rounded up to the nearest lamport) atomic Forever Magnet fee paid to `USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7` on finalization as the browser UI, on top of standard IQ Code-In and Solana transaction fees.
- Running `publish FILE` without `--send` prints `appFeeLamports` and `feeRecipient` alongside the object count and duplicate check so the user can review the exact cost before approving `--send`.
- For local development or self-hosting, opt out explicitly with `--no-fee` (or set `FM_NO_FEE=1`). Downloads, searches, and reusing an existing archive charge no app fee.

## Terminal commands

From `forevermagnet/web`, run `npm ci` and build the codec with `node --import tsx scripts/build-codec.ts` if it is missing. Use Node 20.19+ or 22.12+ and the WASM Rust toolchain described in `forevermagnet/web/HOSTING.md`. Invoke `node --import tsx scripts/forever-magnet.ts --help` for the flags. You can use `--codec PATH` for a known, locally built codec.

| Request | Command after `node --import tsx scripts/forever-magnet.ts` |
| --- | --- |
| Find an archive | `find INFOHASH_OR_LINK` or `find --torrent PATH`. Quotes preserve a complete magnet or share URL. |
| Download a file | `download INFOHASH_OR_LINK --out PATH`. Use `--entry NAME` for a multi-file archive. The verified download writes a new file and protects an existing output. |
| Prepare a publication | `publish FILE` with optional `--torrent PATH`. Review `appFeeLamports`, `feeRecipient`, the duplicate check, and number of Code-In objects first. |
| Publish after approval | Repeat `publish` with `--wallet PATH --genesis HASH --send`. An exact match defaults to reuse. Use `--another-copy` only if the user chooses another upload. Pass `--no-fee` (or `FM_NO_FEE=1`) to opt out of the `0.005 SOL / MiB` app fee for local dev or self-hosting. |
| Publish as single txv1 session (v7) | `publish FILE --single-session` inscribes the file in ONE `txv1` session (`15,000 CU` + opt-in `/tpu/blast`, ~0.00205 SOL/MiB) and writes a compact `v7` catalog manifest referencing that `sourceSig`. Add `--name`, `--category`, `--description`, and `--wallet PATH --genesis HASH --send` after reviewing the dry-run quote. |
| Catalog an existing inscription (v7) | `link-existing --sig SOURCE_SIG [--file LOCAL_PATH] [--name NAME] [--category CAT] [--description TEXT]` computes exact `bytes`, `sha256`, and BitTorrent v1 piece hashes (fetching from `${gateway}/media/<sig>` if `--file` is omitted) and writes ONLY a 1-TX `v7` catalog manifest (~0.001 SOL, 0 re-upload) when `--send` is passed. |
| List an older archive | `list ARCHIVE_SIGNATURE` checks first. Add `--wallet PATH --genesis HASH --send` to write the small IQ receipt and pay its applicable fees. |

For another network pass `--rpc URL`, `--gateway URL` (Mainnet default `https://gateway.solanainternet.com`, fallback `https://gateway.iqlabs.dev`), optional `--tpu-relay URL` (defaults to `<gateway>/tpu/blast` on `gateway.solanainternet.com`; pass `off` to disable), and optional `--ws URL`. Use `--archive-rpc URL` when the live RPC lacks older indexed transactions. If a catalog search finds nothing, describe the result as limited to the indexed history. Continue to support exact inscription links for older archives.

Report the archive signature, infohash and output path for a download, or the confirmed inscription or catalog transaction and fee summary for a write. Confirmed catalog writes send best-effort `POST /table/<pda>/notify` hints to configured IQ Gateways.

## Share with a BitTorrent client

Use the original v1 infohash to look up an existing archive. For a supported public single-file archive with a web seed, open its browser archive link and choose **Links → Save .torrent**. The browser can save the `.torrent` and, with separate approval for the additional write, publish its URL. A BitTorrent client with HTTP web-seed support fetches the payload from IQ Gateway. Web seeds above 512 KiB require a gateway that supports streamed payloads. Follow `forevermagnet/web/HOSTING.md` to check the gateway and network before approving writes.
