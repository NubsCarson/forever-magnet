# Torrent seeding on local Solana

This prototype runs one BitTorrent campaign at a time on offline Surfpool. Three separate probe processes use their own signing keys and fetch real torrent pieces over loopback TCP. Two valid attestations unlock a payout. The demo uses generated wallets and simulated SOL.

The [settlement spec](spec/index.md) defines the payout and probe rules in Vibestack's Markdown and Quint format.

## Test your torrent against the live demo

With the live service running, open PowerShell or WSL in this directory. Supply the `.torrent` and the complete local payload it describes.

```powershell
node --import tsx live-cli.ts status
node --import tsx live-cli.ts load --torrent "C:\path\to\my.torrent" --data "C:\path\to\my-payload"
node --import tsx live-cli.ts claim
```

For a single-file torrent, `--data` is the payload file. For a multi-file torrent, it is the torrent's top-level data folder, with the torrent's relative file paths beneath it. WSL users can supply Linux paths such as `/mnt/c/data/my.torrent`. The local seeder reads the supplied files as probes request blocks. Supported metainfo is BitTorrent v1 or hybrid with v1 hashes, up to 4 MiB.

`load` publishes a new manifest with Code-In and makes it the active campaign without restarting Surfpool or the probes. Metainfo up to 8 KiB is embedded in the inscription. Larger files are committed by SHA-256 and delivered locally to the probes for verification. `claim` asks all three processes to probe the active seeder and submits a payout using two passing signatures. `status` shows the PIDs, probe results, campaign details, and payout signatures.

## Test a Code-In archive through IQ Gateway

Run the IQ Gateway checkout with Forever Magnet enabled against the same offline Surfpool ledger. For the local gateway using HTTP port 19112 and BitTorrent port 19113, configure the probes as follows.

```sh
FOREVER_SEED_GATEWAY_HTTP_PORT=19112 FOREVER_SEED_GATEWAY_PEER_PORT=19113 bash start-live.sh
```

From another terminal, run the end-to-end test.

```sh
node --import tsx test-gateway.ts --gateway-port 19112
```

To use an archive that is already on this Surfpool ledger, load its inscription and claim.

```sh
node --import tsx live-cli.ts load-gateway --inscription SIGNATURE
node --import tsx live-cli.ts claim
```

`test-gateway.ts` publishes a synthetic archive using the IQLabs SDK's default string upload, checks the linked-list history, downloads the full payload through the gateway's BitTorrent peer, and tests the three live probes and the daily escrow. It leaves the tested archive selected and saves receipts in `run/live/gateway-proof.json`. `load-gateway` checks that the gateway's .torrent has the archive's v1 infohash. The campaign inscription commits the archive signature, torrent metadata, and gateway peer endpoint.

`FOREVER_SEED_GATEWAY_HTTP_PORT` and `FOREVER_SEED_GATEWAY_PEER_PORT` must match the gateway's loopback ports. For testing the reference Rust peer separately, `FOREVER_SEED_GATEWAY_BIN` still accepts its binary and defaults to ports 18686 and 16889.

## Advance a simulated day or reload the fixture

```powershell
node --import tsx live-cli.ts next-day
node --import tsx live-cli.ts claim
node --import tsx live-cli.ts fixture
```

`next-day` advances the local chain to the following UTC day. `fixture` loads a fresh campaign for the built-in test torrent. Each campaign starts with 30 simulated daily payouts funded. The startup fixture settles once automatically. Subsequent claims are manual. The latest manifest and status are saved under `run/live/`.

## Start or restart

From Linux or WSL, run `npm ci` once and use `bash start-live.sh` to keep Surfpool, the seeder, and the three probes running for the lifetime of the launcher. Use Surfpool 1.6.1 on `PATH` or set `SURFPOOL_BIN` to its executable. The CLI connects to loopback port 19111. To inspect or stop the Windows workspace's background service, run the following from PowerShell.

```powershell
Get-Content run/live/launcher.out,run/live/launcher.err -Tail 40
wsl -d Ubuntu -u linbox --cd /tmp --exec systemctl --user stop torrent-seed-surfpool
```

## One-shot regression demo

Use Linux or WSL with Node 20.19+, the Solana CLI and `cargo build-sbf`, Surfpool 1.6.1, and `curl`. Run these commands from this directory.

```sh
npm ci
bash run-local.sh
```

The launcher looks for Code-In at `target/deploy/iq_code_in.so`. If that binary is missing, provide a compatible local build via `IQ_CODE_IN_SO`, or fetch the deployed program bytes with this read-only command.

```sh
mkdir -p target/deploy
solana --url https://api.mainnet-beta.solana.com program dump \
  9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs target/deploy/iq_code_in.so
```

Set `SURFPOOL_BIN` to an alternate Surfpool executable or `ESCROW_SO` to a prebuilt escrow ELF if needed. By default the launcher builds the escrow if its ELF is missing. After editing Rust, rebuild with `cargo build-sbf --sbf-out-dir target/deploy -- --locked`.

Run `SURFPOOL_TX_V1=1 bash run-local.sh` to exercise the same settlement checks with transaction version 1 enabled on the offline ledger.

Both launchers start a fresh offline chain on ports 19109 and 19110, load the Code-In binary through a Surfpool test RPC, and deploy the escrow with the Solana CLI. They print the temporary directory containing the local SQLite chain and Surfpool log. The one-shot launcher stops the chain when its checks finish. Its fixture and receipts are in `run/`.

Set `SURFPOOL_RESUME_DIR` to a stopped live demo's printed runtime directory to reopen its SQLite ledger with the same escrow program and sponsor wallet. The controller starts with three fresh probe keys and a new campaign.

## Settlement

The escrow stores the manifest SHA-256, the chain identifier, one payout wallet, three distinct probe keys, the reward, and the last paid UTC day. Probes sign a SHA-256 digest over the report version, program, escrow account, chain identifier, manifest hash, payout wallet, and day. Solana verifies two Ed25519 instructions. The escrow checks that both instructions verified the expected report with distinct authorized keys, then uses Solana's clock to enforce one payment per UTC day.

The demo verifies byte-for-byte Code-In readback and settles two payments on consecutive simulated days. It also checks rejected claims for insufficient quorum, duplicate and unknown probe keys, an altered report, an invalid signature, a wrong recipient, a replay, out-of-period claims, and a vault with only rent remaining. The third key participates in the next-day payout. A separate probe after shutdown verifies that an offline seeder earns no attestation.

The one-shot regression harness runs its probe clients in-process. The live launcher starts one process per key. All three live processes run on this machine and measure sampled availability from loopback.

Keep these escrow fixtures on Surfpool with simulated SOL. The controller generates fresh probe keys each run and does not retain the demo recipient keypair. The vault has no refund or close instruction. A real-funded reward system needs a controlled recipient, persistent independent probes, and a reviewed recovery or refund policy. Archive publishing and seeding through IQ Gateway work independently of the reward demo.
