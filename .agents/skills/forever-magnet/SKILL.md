---
name: forever-magnet
description: Find, verify, download, and publish Forever Magnet archives on Solana. Use for v1 infohash or torrent lookup, wallet-signed IQ Code-In, read-only access to existing workspaces, and sharing IQ-backed torrents.
---

# Forever Magnet

Use the local checkout of [Forever Magnet](https://github.com/NubsCarson/forever-magnet). If you received this guide from `/skill.md`, get access to that checkout before running commands. The guide is static and the commands run on the user's PC.

## Pick the network

- Use the user's selected Solana network and live RPC. The terminal defaults to the local Surfpool RPC at `http://127.0.0.1:19109`. Get the expected genesis hash from the trusted local demo status or the selected cluster's documentation before any write.
- Read operations need no wallet. For an authorized write, use the path to a user-selected Solana keypair JSON already on the PC. Ask only for its path and, when needed, its public address. Keep keys and recovery phrases out of chat, logs, commands, and HTTP requests. Verify or derive the public key with `solana-keygen pubkey PATH`.
- A Surfpool keypair and balance are for the simulated ledger. Use the approved wallet and spend limit if the user requests Mainnet writes. Tell the user what will be public and show the applicable fee or quote before sending. For an uncertain send, check the known transaction before considering a retry.

## Terminal commands

From `forevermagnet/web`, run `npm ci` and build the codec with `node --import tsx scripts/build-codec.ts` if it is missing. Use Node 20.19+ or 22.12+ and the WASM Rust toolchain described in `forevermagnet/web/HOSTING.md`. Invoke `node --import tsx scripts/forever-magnet.ts --help` for the flags. You can use `--codec PATH` for a known, locally built codec.

| Request | Command after `node --import tsx scripts/forever-magnet.ts` |
| --- | --- |
| Find an archive | `find INFOHASH_OR_LINK` or `find --torrent PATH`. Quotes preserve a complete magnet or share URL. |
| Download a file | `download INFOHASH_OR_LINK --out PATH`. Use `--entry NAME` for a multi-file archive. The verified download writes a new file and protects an existing output. |
| Prepare a publication | `publish FILE` with optional `--torrent PATH`. Review the duplicate check and number of Code-In objects first. |
| Publish after approval | Repeat `publish` with `--wallet PATH --genesis HASH --send`. An exact match defaults to reuse. Use `--another-copy` only if the user chooses another upload. |
| List an older archive | `list ARCHIVE_SIGNATURE` checks first. Add `--wallet PATH --genesis HASH --send` to write the small IQ receipt and pay its applicable fees. |
| Read an existing workspace | `workspace WORKSPACE_ID --root ID --owner PUBKEY`. The workspace ID is the `workspace` query value, separate from the database root ID. Use `--before CURSOR` for the next page. |

For another network pass `--rpc URL` and its optional `--ws URL`. Use `--archive-rpc URL` when the live RPC lacks older indexed transactions. If a catalog search finds nothing, describe the result as limited to the indexed history. Continue to support exact inscription links for older archives.

Report the archive signature, infohash and output path for a download, or the confirmed inscription or catalog transaction for a write. The terminal publishes ordinary IQ Code-In and optional catalog listings.

## Share with a BitTorrent client

Use the original v1 infohash to look up an existing archive. For a supported public single-file archive with a web seed, open its browser archive link and choose **Links → Save .torrent**. The browser can save the `.torrent` and, with separate approval for the additional write, publish its URL. A BitTorrent client with HTTP web-seed support fetches the payload from IQ Gateway. Web seeds above 512 KiB require a gateway that supports streamed payloads. Follow `forevermagnet/web/HOSTING.md` to check the gateway and network before approving writes.
