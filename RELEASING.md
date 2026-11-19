# Forever Seed release checks

## Rehearse on Surfpool

Use the [static frontend build](forevermagnet/web/HOSTING.md) with the [local archive and probe demo](demo/surfpool/README.md). Serve the export on a static preview host and allow only that host and Surfpool in the browser. Use a disposable wallet to publish an archive, create a workspace, and link the archive. Reopen the workspace without a wallet and compare the download with the original payload.

Run the Rust gateway tests, the demo smoke checks, the IQ Gateway tests, and the Vibestack checks for the [application](spec/index.md), the [demo](demo/surfpool/spec/index.md), and the IQ Gateway checkout. Review the spec changes before accepting them. Code-In staging can reuse assets from a previous local manifest after checking their exact bytes and content type.

## Public launch gates

- Serve the wallet app on a dedicated HTTPS hostname. Verify that it serves the reviewed bundle and that the browser RPC returns the genesis hash pinned in the build. If hosting from a site inscription, also pin the reviewed site manifest at the host.
- Confirm the browser RPC retains the signature index and transaction history needed by workspace and Code-In reads and can handle the expected traffic. Test a historical archive and workspace from the real app origin. If serving legacy gateway archive routes, verify their RPC budgets separately.
- Review the production dependency advisories before release. In particular, the current Code-In SDK and Anchor dependency chain have reports without a compatible automatic fix. Audit results include advisories inherited by parent packages.
- Keep paid seeding out of the public release until the escrow has a refund and rent-recovery policy, the payee is a controlled wallet, and independent probe operators retain their keys across restarts. The Surfpool escrow and same-host probes exercise payout rules for a simulated campaign.

## Fees and donations

Browser publishing uses the regular IQ SDK Code-In charge and Solana transaction fees. It has no configured Forever Seed fee share. A donation address is a separate build setting and the dialog only copies a public key. Use a fresh wallet whose private key has been kept private.
