# Frontend hosting

## Story: Use the app from a static host

> As a downloader or publisher, I want the app to talk directly to Solana RPC after loading from a static host.

### Static assets and Solana RPC are sufficient for runtime operations

The browser reads archive objects through Solana RPC. It checks a pinned network before its first wallet write. A static host serves the bundled files and worker at a root or project subpath. Stock IQ Gateway can load the same files from a site inscription or an IQ Git tree whose `iqpages.json` shows the app entry. Stock IQ site routes serve the torrent metainfo and any web-seeded file bytes. The browser does not depend on a Forever Magnet server.

The Help menu links to the repository's agent guide at `skill.md` relative to the frontend. The static export includes the same Markdown bytes under that name. Help opens the About dialog, which links to the Forever Magnet source repository on GitHub. GitHub manages repository access. The header has one control each for Settings and Help. The browser checks that the two Help choices fit inside the viewport and that Escape returns focus to Help.

The home page, inner-page header, About dialog, and browser tab use the same ship artwork from the static export. The header and dialog crop the wordmark because each already shows the site name as text. About explains how Code-In archives, browser verification, and IQ Gateway web seeds work. The About footer places the 이끌림 note beside Close and lets the text wrap on narrow screens.

The logo, main navigation and site controls use the same header layout across every view. Search and category forms are part of the page below the header. The browser checks that navigating between views preserves the header and control positions at each viewport width.

Action buttons show a small pixel icon alongside their text. The icons are decorative and the existing text or accessible label identifies each control. The static export includes the icons when served at a root or subpath.

The archive detail links to its IQ-backed .torrent export. Each button keeps its accessible name.

The static export includes plain-text copies of the project's MIT license and attribution notice. A packaging check compares the files served by the local preview with the repository documents.

The local Surfpool demo can explicitly enable a disposable browser wallet. Connect creates or reopens a tab-scoped test account and funds it with local test SOL. Signing and airdrops require the demo origin, its configured loopback RPC, the pinned genesis, and a live Surfpool response. The release build uses the visitor's wallet provider. The browser, local simulator, and RPC responses supply these observations.

```quint
type RuntimeDeps = { staticAssetsServed: bool, solanaRpcAvailable: bool, requiresAppServer: bool }
pure val staticRuntime: RuntimeDeps = { staticAssetsServed: true, solanaRpcAvailable: true, requiresAppServer: false }
pure val depsValues = Set(
  staticRuntime,
  { ...staticRuntime, staticAssetsServed: false },
  { ...staticRuntime, solanaRpcAvailable: false },
  { ...staticRuntime, requiresAppServer: true }
)
pure def staticHostCanRun(deps: RuntimeDeps): bool =
  deps.staticAssetsServed and deps.solanaRpcAvailable and not(deps.requiresAppServer)
pure def lawNoForeverMagnetServerRequired(deps: RuntimeDeps): bool =
  deps.requiresAppServer implies not(staticHostCanRun(deps))
```

### Connection overrides keep the site's network

A Mainnet-pinned build defaults to the public Live RPC on PublicNode, `https://gateway.iqlabs.dev` as primary read gateway, and `https://gateway.solanainternet.com` as secondary fallback gateway. The Solana Foundation public endpoint is a best-effort historical fallback. No custom RPC is required in the build profile. Visitors can override endpoints in Settings. A public endpoint may reject or lack an older transaction. The app uses a confirmed Solana manifest to authorize archive bytes, checks index nodes and payload blocks against that manifest, and tries IQ Gateway for both. A payload whose verified blocks are entirely available at the gateway does not open a new Solana connection for its download.

The settings panel stores per-browser endpoint overrides at the app path. Before applying an override, the browser checks HTTP access to the live RPC and compares its genesis hash when the build pins a network. A build without a pin allows reads and disables wallet writes. A configured archive RPC must report the live RPC's genesis hash. When gateways are configured, at least one must answer its health check. The user can restore build defaults. The model observes endpoint verification results from those HTTP requests. An absent optional endpoint satisfies its check.

```quint
type ConnectionOverride = { liveVerified: bool, onPinnedNetwork: bool, archiveVerified: bool, gatewayReachable: bool }

pure val verifiedOverride: ConnectionOverride =
  { liveVerified: true, onPinnedNetwork: true, archiveVerified: true, gatewayReachable: true }
pure val settingsValues = Set(
  verifiedOverride,
  { ...verifiedOverride, liveVerified: false },
  { ...verifiedOverride, onPinnedNetwork: false },
  { ...verifiedOverride, archiveVerified: false },
  { ...verifiedOverride, gatewayReachable: false }
)

pure def overrideCanApply(settings: ConnectionOverride): bool =
  settings.liveVerified and settings.onPinnedNetwork and settings.archiveVerified and settings.gatewayReachable

pure def lawOverrideRequiresTheConfiguredNetwork(settings: ConnectionOverride): bool =
  not(settings.onPinnedNetwork) implies not(overrideCanApply(settings))
```

### Gateways can accelerate reads without authorizing writes

The settings panel shows the primary gateway, an ordered list of alternatives, and advanced live and archive RPC settings. The browser tries the configured gateways for archive blocks and for catalog address-index hints. It verifies returned blocks against the signed archive and checks catalog candidates through Solana. After confirmed catalog and web-seed writes, the app sends best-effort `POST /table/<tablePda>/notify` notifications to configured gateways so cached indexes refresh without failing the write if a gateway is unreachable. RPC provides fresh board history when gateway data is unavailable or stale. Wallet writes use the visitor's wallet and the pinned live RPC. The model observes successful gateway responses and the existing signature and digest checks.

Both upload forms provide an Advanced gateway setting for the same primary gateway shown in Settings. Applying an override checks the chosen gateway directly before saving the browser preference. Canceling or failing validation leaves the existing connection in use. The RPC continues to supply the pinned ledger for publication. The gateway health endpoint confirms reachability from the browser. Serving an archive also requires access to the ledger where it was published.

A build can set a separate default gateway for BitTorrent web seeds while keeping its primary gateway for reads. Explicitly selecting or confirming a primary gateway in Settings (or Upload → Advanced) overrides both defaults—even when the chosen URL matches the default read gateway—and clearing the primary gateway disables web seeds instead of silently falling back to the build default. A per-call seed endpoint takes precedence when supplied. Changing only an RPC setting preserves the configured seed gateway, and restoring defaults restores both defaults.

Board pages and exact infohash searches try a bounded live RPC signature page first. A usable page or verified match skips the gateway's full signature index. The browser can ask for a gateway index hint when the live RPC cannot supply the result. File downloads continue to try the gateway's verified block cache.

```quint
type GatewayRead = { gatewayAvailable: bool, contentVerified: bool }
pure val availableGatewayRead: GatewayRead = { gatewayAvailable: true, contentVerified: true }
pure val readValues = Set(
  availableGatewayRead,
  { ...availableGatewayRead, gatewayAvailable: false },
  { ...availableGatewayRead, contentVerified: false }
)
pure def servesVerifiedGatewayContent(read: GatewayRead): bool =
  read.gatewayAvailable and read.contentVerified
pure def lawGatewayContentRequiresVerification(read: GatewayRead): bool =
  not(read.contentVerified) implies not(servesVerifiedGatewayContent(read))

type WebSeedSelection = { perCallProvided: bool, customGateway: bool, primaryNonEmpty: bool, defaultSeedConfigured: bool }
pure val selValues = Set(
  { perCallProvided: true, customGateway: false, primaryNonEmpty: false, defaultSeedConfigured: false },
  { perCallProvided: false, customGateway: false, primaryNonEmpty: true, defaultSeedConfigured: true },
  { perCallProvided: false, customGateway: true, primaryNonEmpty: true, defaultSeedConfigured: true },
  { perCallProvided: false, customGateway: true, primaryNonEmpty: false, defaultSeedConfigured: true }
)
pure def usesDefaultWebSeed(sel: WebSeedSelection): bool =
  not(sel.perCallProvided) and not(sel.customGateway) and sel.defaultSeedConfigured
pure def usesPrimaryWebSeed(sel: WebSeedSelection): bool =
  not(sel.perCallProvided) and sel.customGateway and sel.primaryNonEmpty
pure def lawExplicitCustomGatewayOverridesDefaultSeed(sel: WebSeedSelection): bool =
  sel.customGateway implies not(usesDefaultWebSeed(sel))
```

## Story: Rehearse archives from the intended HTTPS origin

> As a release reviewer, I want a read-only Mainnet transport check before approving a wallet rehearsal.

### The transport check requires both RPCs and the older samples

The preflight checks the proposed HTTPS origin against both RPCs and their Mainnet genesis hashes. It reads an older transaction and two distinct cursor pages from the archival address index. The model takes URL validation, CORS headers, genesis hashes, transaction status, and indexed history as observations of the configured endpoints. An unrelated public sample establishes transport coverage. Signed archive writes and archive content still need their own rehearsal evidence.

The separate local Mainnet profile records the target origin, endpoints, test wallet address, and rehearsal budget. A fee-enabled rehearsal also records the approved recipient address and a dedicated paid-upload origin that matches the rehearsal origin. The offline check validates the profile. Funded balance, endpoint coverage, and transaction approval are separate observations.

```quint
type RehearsalTransport = {
  secureOrigin: bool, liveNetworkMatches: bool, archiveNetworkMatches: bool,
  liveOriginAllowed: bool, archiveOriginAllowed: bool, historicalTransaction: bool, indexedHistory: bool
}

pure val verifiedTransport: RehearsalTransport = {
  secureOrigin: true, liveNetworkMatches: true, archiveNetworkMatches: true,
  liveOriginAllowed: true, archiveOriginAllowed: true, historicalTransaction: true, indexedHistory: true
}
pure val transportValues = Set(
  verifiedTransport,
  { ...verifiedTransport, secureOrigin: false },
  { ...verifiedTransport, liveNetworkMatches: false },
  { ...verifiedTransport, archiveNetworkMatches: false },
  { ...verifiedTransport, liveOriginAllowed: false },
  { ...verifiedTransport, archiveOriginAllowed: false },
  { ...verifiedTransport, historicalTransaction: false },
  { ...verifiedTransport, indexedHistory: false }
)

pure def transportVerified(transport: RehearsalTransport): bool =
  transport.secureOrigin and transport.liveNetworkMatches and transport.archiveNetworkMatches and
  transport.liveOriginAllowed and transport.archiveOriginAllowed and transport.historicalTransaction and transport.indexedHistory

pure def lawRehearsalRequiresBothProvidersAndHistory(transport: RehearsalTransport): bool =
  transportVerified(transport) implies
    (transport.liveNetworkMatches and transport.archiveNetworkMatches and transport.liveOriginAllowed and
     transport.archiveOriginAllowed and transport.historicalTransaction and transport.indexedHistory)
```

## Story: Open the app from its inscription

> As a reader, I need the site and its browser assets to load from the same manifest so the build works at its inscription URL.

### Browser assets resolve within the requested manifest

The stamped static export uses directory-relative asset URLs. The gateway serves the manifest selected by the site's canonical directory URL. The model takes URL resolution, manifest lookup and inscription bytes as observations from the browser and gateway. The staging check compares observed file bytes with the static export.

```quint
type AssetCheck = { withinManifest: bool, fileInManifest: bool, bytesMatchExport: bool }
pure val verifiedAsset: AssetCheck = { withinManifest: true, fileInManifest: true, bytesMatchExport: true }
pure val assetValues = Set(
  verifiedAsset,
  { ...verifiedAsset, withinManifest: false },
  { ...verifiedAsset, fileInManifest: false },
  { ...verifiedAsset, bytesMatchExport: false }
)

pure def assetVerified(asset: AssetCheck): bool =
  asset.withinManifest and asset.fileInManifest and asset.bytesMatchExport
pure def lawWrongScopeRejects(asset: AssetCheck): bool =
  not(asset.withinManifest) implies not(assetVerified(asset))
pure def lawWrongFileRejects(asset: AssetCheck): bool =
  (not(asset.fileInManifest) or not(asset.bytesMatchExport)) implies not(assetVerified(asset))
```

### Local staging publishes through Surfpool on loopback

The staging tool writes through a fixed loopback RPC after detecting Surfpool, uses a newly generated wallet and verifies the result at a loopback IQ Gateway. RPC identity and endpoint selection come from the HTTP and signer setup.

```quint
type LocalStage = { surfpool: bool, rpcLoopback: bool, gatewayLoopback: bool, freshWallet: bool }
pure val localStage: LocalStage = { surfpool: true, rpcLoopback: true, gatewayLoopback: true, freshWallet: true }
pure val stageValues = Set(
  localStage, { ...localStage, surfpool: false }, { ...localStage, rpcLoopback: false },
  { ...localStage, gatewayLoopback: false }, { ...localStage, freshWallet: false }
)

pure def stagingAllowed(stage: LocalStage): bool =
  stage.surfpool and stage.rpcLoopback and stage.gatewayLoopback and stage.freshWallet
pure def lawExternalStagingRejects(stage: LocalStage): bool =
  (not(stage.rpcLoopback) or not(stage.gatewayLoopback)) implies not(stagingAllowed(stage))
```

### Local staging reuses only identical assets

An earlier manifest may supply an inscription for the same relative file path. The staging tool reuses it after the gateway returns the exact content type and bytes expected by the new export.

```quint
type ReuseCheck = { samePath: bool, sameType: bool, sameBytes: bool }
pure val identicalAsset: ReuseCheck = { samePath: true, sameType: true, sameBytes: true }
pure val reuseValues = Set(
  identicalAsset, { ...identicalAsset, samePath: false }, { ...identicalAsset, sameType: false },
  { ...identicalAsset, sameBytes: false }
)

pure def reuseAllowed(reuse: ReuseCheck): bool =
  reuse.samePath and reuse.sameType and reuse.sameBytes
pure def lawChangedAssetRequiresNewWrite(reuse: ReuseCheck): bool =
  (not(reuse.samePath) or not(reuse.sameType) or not(reuse.sameBytes)) implies not(reuseAllowed(reuse))
```

### Donation is a separate action

The footer stays at the bottom of the viewport. It welcomes donations and shows the optional public Solana address when the build provides one. The text wraps on narrow screens. About shows that same address with a copy action. Clipboard feedback belongs to the current About dialog. If copying fails, the dialog selects the address for manual copying. Code-In publishing uses the regular SDK transaction instructions.

```quint
type DonationFlow = { donationConfigured: bool, publishesCodeIn: bool, addsDonationToCodeInTx: bool }
pure val separateDonation: DonationFlow = { donationConfigured: true, publishesCodeIn: true, addsDonationToCodeInTx: false }
pure val flowValues = Set(
  separateDonation,
  { ...separateDonation, donationConfigured: false },
  { ...separateDonation, addsDonationToCodeInTx: true }
)
pure def donationKeptSeparate(flow: DonationFlow): bool = not(flow.addsDonationToCodeInTx)
pure def lawCodeInNeverInjectsDonation(flow: DonationFlow): bool =
  flow.addsDonationToCodeInTx implies not(donationKeptSeparate(flow))
```
