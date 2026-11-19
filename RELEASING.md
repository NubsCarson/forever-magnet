# Forever Seed release checks

## Rehearse on Surfpool

Use the [static frontend build](forevermagnet/web/HOSTING.md) with the [local archive and probe demo](demo/surfpool/README.md). Serve the export on a static preview host and allow only that host and Surfpool in the browser. Use a disposable wallet to publish an archive, create a workspace, and link the archive. Reopen the workspace without a wallet and compare the download with the original payload.

Run the Rust gateway tests, the demo smoke checks, the IQ Gateway tests, and the Vibestack checks for the [application](spec/index.md), the [demo](demo/surfpool/spec/index.md), and the IQ Gateway checkout. Review the spec changes before accepting them. Code-In staging can reuse assets from a previous local manifest after checking their exact bytes and content type.

Run `npm ci`, `npm audit`, and `npm audit --omit=dev` in the browser and demo projects. Audit both Rust lockfiles with Cargo Audit. If the release uses IQ Gateway, check its Bun lockfile with `bun audit --production` and rerun its Linux tests. Run the demo and backend checks on an isolated Surfpool ledger so the running local campaign and probes can stay online.

The two npm projects scope overrides to Anchor's `toml` and web3.js's `jayson`. The patched versions sit outside the upstream version ranges. Recheck browser wallet writes, Code-In readback, and the local payout rehearsal when changing them. The optional Rust reference gateway still pulls `ringbuf` through `librqbit-utp`. Its current caller stores bytes, which have no destructor, but the advisory remains in the native lockfile. [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0293.html)

## Public launch gates

- Serve the reviewed wallet app on a dedicated HTTPS hostname. Pin the intended Solana genesis hash in the build. For an inscription-hosted site, pin the reviewed site manifest at the host as well.
- Configure the mainnet workspace root and its owner. From the intended HTTPS origin, publish a small archive with a controlled test wallet, create and share a workspace, and reopen both without a wallet. Confirm the actual creation fee and its 69% owner share in the confirmed transaction. The deployed instruction reads the fee at execution, so the browser quote does not impose an on-chain maximum.
- Verify the browser RPC serves the workspace's address index, its creation transaction, and older Code-In data. Test archival fallback and provider limits from the intended origin with a real compatible historical workspace. If serving legacy gateway archive routes, verify their RPC budgets separately.
- Review outstanding dependency advisories for the components included in the deployment. A static browser build uses IQ Gateway only when a deployment uses it to host assets or a visitor enables the optional block cache.
- For a paid-seeding launch, settle escrow refunds and rent recovery, verify control of the payout wallet, and test independent probe operators keeping their keys and signing across restarts. The Surfpool payout and same-host probe checks use simulated funds.

## Fees and donations

Browser publishing uses the regular IQ SDK Code-In charge and Solana transaction fees. It has no configured Forever Seed fee share. A donation address is a separate build setting and the dialog only copies a public key. Use a fresh wallet whose private key has been kept private.
