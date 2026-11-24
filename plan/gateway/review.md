# IQ Gateway chunked site files

The patch adds a generic chunked file entry to the existing Solana `/site` manifest. Publishers commit a file length, a chunk size, and the SHA-256 of an index. The route verifies the requested chunks and serves ordinary HTTP byte ranges. A site can mix existing single-object paths with chunked files.

## What changed

- The route verifies index nodes and payload chunks before serving them. Short ranges keep their memory reservation while assembling and draining the body. Completion, cancellation, and failed reads release the reservation.
- Chunk and index reads reuse the verified cache and can also use objects already present in the gateway's `/data` cache. Reused bytes must match the signed index. A cache miss or mismatch falls back to the standard Code-In reader.
- No new dependency, archive format parser, peer service, or contract is required by the patch. IQ database rows continue using their existing `/table/<pda>/notify` route. File publishers submit their usual Code-In transactions.

## Reviewable changes

The gateway commit is `987161ad35f26caaad908cc33739c34b61c36be8` on local branch `codex/iq-gateway-chunked-site`, based on IQCoreTeam/iq-gateway `b39abf7e89ffba17b07d418c45bb68756f268689`. The [patch](iq-gateway-chunked-site.patch) passed a clean apply check against that base. Use the gateway's existing build and test tools.

The exact candidate and test evidence are submitted for upstream review. [IQ Gateway PR #40](https://github.com/IQCoreTeam/iq-gateway/pull/40)

```sh
git apply --check /path/to/iq-gateway-chunked-site.patch
git apply /path/to/iq-gateway-chunked-site.patch
bun install --frozen-lockfile
bun run build
bun test tests/http-byte-source.test.ts tests/site-chunked-file.test.ts tests/site-parser.test.ts tests/verified-object-cache.test.ts tests/cache-network.test.ts
```

## Local evidence

| Check | Result |
| --- | --- |
| Gateway production bundle | Built successfully on Windows with Bun 1.3.13. |
| Focused Windows suite | All 23 tests passed. |
| Full Windows suite | 175 passed. The one failing image-cache test also failed on the clean upstream baseline, where 162 passed. |
| Linux build and suite | Built successfully with Bun 1.3.8. The default suite passed 174 of 176 tests. The image-cache and table catch-up tests exceeded five seconds and both passed when rerun with a 20-second runner timeout. The image-cache test also timed out on the clean Linux baseline. |
| Concurrent ranges | Eight cold concurrent requests returned exact bytes with HTTP 206 and the expected content length. Ordinary HTML and SPA routes worked. HEAD returned the file length, and an invalid range returned 416. |
| Response memory | Tests held a second range at HTTP 503 while a buffered response was waiting or partially drained. Reading the rest, canceling, and aborting released the reservation. |
| Shared data cache | After warming the 525,201-byte fixture's manifest, index, and chunks through `/data`, the full file and a cross-chunk range via `/site` took **zero additional RPC calls**. The cold path still required RPC. |
| Persistent cache | The same file and range required zero RPC calls after restarting the test gateway with its cache. |
| qBittorrent 5.0.0 | Received 1,073,742,737 exact bytes through the HTTP web seed alone. The client recorded zero trackers and zero BitTorrent peers. The synthetic fixture reused three raw objects across 4,097 logical chunks. |

The 525,201-byte fixture digest was `213d531a5c1affcf59cbc2f4d80f4eaa4d521e747c68ec5f05b292788bbbe80e`. The 1 GiB fixture digest was `ccafd866c59106bc2be617a6890c5b7dfb0930eb0817790211a356e8631adcef`. Tests ran on Surfpool. The large download exercises delivery and verification. A fresh large upload and a cold read using the intended Mainnet RPC remain launch checks.

Vibestack requirements and the formal model live in [Forever Magnet's spec](../../spec/gateway/). The current upstream Vibestack pin, `bfd405f`, passed simulation, replay, and all 33 proof obligations. Manual spec review remains open. The gateway patch uses the existing Bun test suite.
