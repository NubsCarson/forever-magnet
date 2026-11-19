# Forever Seed release checks

## Rehearse on Surfpool

Use the [static frontend build and site verifier](forevermagnet/web/HOSTING.md) with the [local archive and probe demo](demo/surfpool/README.md). Verify every served asset against the export. Approve a new archive with a disposable browser wallet. Reopen it in a browser without a wallet, block the gateway archive routes, and compare the download from Solana with the original payload.

Run the Rust gateway tests, the demo smoke checks, the IQ Gateway tests, and the Vibestack checks for the [application](spec/index.md), the [demo](demo/surfpool/spec/index.md), and the IQ Gateway checkout. Review the spec changes before accepting them. Code-In staging can reuse assets from a previous local manifest after checking their exact bytes and content type.

## Public launch gates

- Serve the wallet app on a fresh, dedicated HTTPS hostname. Configure IQ Gateway with `FOREVER_SEED_PUBLIC_ORIGIN` and `FOREVER_SEED_SITE_MANIFEST` for the reviewed release, and preserve that host header through the proxy. Verify the wallet origin serves only the pinned app and its allowed routes. Use a browser RPC with the same genesis hash as the gateway's Code-In reader.
- Confirm the public gateway RPC retains Code-In transaction history and can handle the expected traffic. The current SDK reader can walk linked or session history without a hard per-object RPC budget. Add or verify a bounded, cancellable reader before exposing archive routes to untrusted public traffic.
- Review the production dependency advisories before release. In particular, the current Code-In SDK and Anchor dependency chain have reports without a compatible automatic fix. Audit results include advisories inherited by parent packages.
- Keep paid seeding out of the public release until the escrow has a refund and rent-recovery policy, the payee is a controlled wallet, and independent probe operators retain their keys across restarts. The Surfpool escrow and same-host probes exercise payout rules for a simulated campaign.

## Fees and donations

Browser publishing uses the regular IQ SDK Code-In charge and Solana transaction fees. It has no configured Forever Seed fee share. A donation address is a separate build setting and the dialog only copies a public key. Use a fresh wallet whose private key has been kept private.
