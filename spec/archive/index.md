# Archive

## Story: Return to an archive

> As a downloader, I want to reopen an archive from a signature or share URL.

### Archive links work without a wallet

Opening an archive link resolves its Code-In manifest. Archive lookup and download are available without a wallet. This behavior is checked through the browser.

### Pasted torrent links keep the archive verification boundary

The lookup accepts magnets and .torrent URLs that identify a Forever Magnet inscription. The browser resolves the signature through the configured Solana RPC. A magnet's v1 infohash must match the archive before the app shows the archive. A v1 magnet without an inscription, a bare v1 infohash, or a local .torrent file searches the archive catalog. The browser does not fetch URLs embedded in pasted links.

### The app shows progress for active work

Draft progress comes from preparation or Code-In publishing. Download progress comes from verified payload blocks and stays below 100% until verification and browser handoff. Stop cancels the active download. The archive detail view shows the last completed file and lets visitors inspect files, share links, Code-In block signatures and codecs. The browser cannot observe where the visitor saves the file.

The archive page shows its metadata before the download, share link, and optional peer-backed magnet actions. Showing the verified magnet and its torrent link keeps the main actions together in the same row. The metadata uses two columns on wide screens and a single column on narrow screens.

The inscription signature remains visible and selectable. When a gateway is configured, the archive page links to its inscription viewer. Mainnet-pinned builds also link to the inscription transaction on Solscan. The links use the validated signature and the build's network configuration.

Archive and board lookups, peer connection checks, workspace operations, and settings validation show a text status while work is pending. Unknown-length operations use an indeterminate indicator. Its motion stops when the visitor prefers reduced motion, and text remains visible. A failed or finished operation replaces the pending state.

### Share links open the selected item

Archive and workspace share links identify a single item on the current frontend. Back and Forward restore the selected view. Closing the file chooser preserves the current view. An invalid replacement preserves the earlier draft. Starting a new file replacement clears the earlier torrent attachment.

Forever Magnet opens archives and workspaces created under its earlier name. Archive manifests and workspace references keep their format, and the browser keeps its stored connection settings on the same app URL.

Browsing, publishing, and importing magnets use individual archives. Existing workspace links open in a read-only compatibility view. The browser supplies the URL and history observations for these checks.

## Story: Download an archive from Solana

> As a downloader, I want my browser to rebuild the archived file from Code-In so I can save it without a peer, gateway download route, or wallet.

### The browser saves only verified payload bytes

The browser reads the manifest and ordered objects from the configured Solana RPC and decodes storage blocks locally. It checks the length and digests of every block and the SHA-256 of the complete payload before offering a file. When the manifest includes original metadata, the browser checks the infohash, file layout, and torrent piece hashes. The browser offers individual files for multi-file archives. Browser verification supplies the observations for this model.

When the primary RPC cannot return a transaction, the browser can ask a configured archive RPC. It verifies the archive RPC genesis hash against the pinned network or the primary RPC before requesting transaction history. For a Code-In session, the browser can also ask the archive RPC for address history when the live index does not yield all chunks. The live RPC supplies the session account. The reader deduplicates chunks and reconstructs in chunk-index order after finding every declared chunk. The same Code-In and payload checks apply to fallback data.

A visitor can choose an IQ Gateway cache for archive blocks. The signed manifest still comes from Solana. A cached block must pass the same length and digest checks. Cache errors and mismatches fall back to the RPC reader.

```quint
type BrowserRead = { manifestVerified: bool, blocksVerified: bool, payloadVerified: bool, layoutVerified: bool }

pure val verifiedRead: BrowserRead =
  { manifestVerified: true, blocksVerified: true, payloadVerified: true, layoutVerified: true }
pure val readValues = Set(
  verifiedRead,
  { ...verifiedRead, manifestVerified: false },
  { ...verifiedRead, blocksVerified: false },
  { ...verifiedRead, payloadVerified: false },
  { ...verifiedRead, layoutVerified: false }
)

pure def downloadAllowed(read: BrowserRead): bool =
  read.manifestVerified and read.blocksVerified and read.payloadVerified and read.layoutVerified

pure def lawInvalidArchiveCannotDownload(read: BrowserRead): bool =
  (not(read.manifestVerified) or not(read.blocksVerified) or not(read.payloadVerified) or not(read.layoutVerified))
  implies not(downloadAllowed(read))
```

## Story: Publish from the hosted frontend

> As a publisher, I want to open the frontend from a static host, prepare a file in my browser, and sign its Code-In writes with my wallet.

### A catalog lookup verifies a match before offering reuse

A browser publication adds a deterministic, read-only reference derived from the v1 infohash to its ordinary IQ manifest transaction. A legacy archive can be listed with a tagged IQ Code-In receipt that contains only its archive signature. The reference needs no account initialization and does not create an IQ table. The browser asks its live RPC for transactions by reference and can try its same-genesis archive RPC for older hits. It treats the index only as a list of candidates.

Before showing a match the app verifies the referenced Code-In archive and checks its actual v1 infohash. The pre-upload check also compares the prepared payload's size and SHA-256. Reuse does not sign or publish. An exact match is offered before an upload. Publishing another copy still requires a deliberate action and wallet approval. An unavailable or bounded index lookup never proves no prior copy exists.

The model observes confirmed transactions, signed Code-In contents, verified infohashes and the prepared payload fingerprint. It assumes the configured RPCs report the right network. A catalog match checks archive identity and metadata. Downloading still verifies the payload separately.

```quint
type CatalogMatch = { archiveVerified: bool, infohashMatches: bool, uploadCheck: bool, payloadMatches: bool }
pure val catalogHit: CatalogMatch =
  { archiveVerified: true, infohashMatches: true, uploadCheck: true, payloadMatches: true }
pure val hitValues = Set(
  catalogHit,
  { ...catalogHit, archiveVerified: false },
  { ...catalogHit, infohashMatches: false },
  { ...catalogHit, payloadMatches: false },
  { ...catalogHit, uploadCheck: false, payloadMatches: false }
)

pure def catalogMatchVisible(hit: CatalogMatch): bool =
  hit.archiveVerified and hit.infohashMatches and (not(hit.uploadCheck) or hit.payloadMatches)

pure def lawUnverifiedCatalogCandidateIsHidden(hit: CatalogMatch): bool =
  not(hit.archiveVerified and hit.infohashMatches) implies not(catalogMatchVisible(hit))

pure def lawUploadReuseRequiresSamePayload(hit: CatalogMatch): bool =
  (hit.uploadCheck and catalogMatchVisible(hit)) implies hit.payloadMatches
```

### Code-In writes require the connected wallet and the configured network

The header offers Connect Wallet on every view. After the wallet approves the connection, the header shows its address and a Disconnect action. The same connected account is available to publishing, catalog listings, and web seed writes. Disconnecting clears the app's wallet selection when no write is in progress. The browser observes the injected wallet's responses and account events.

The browser compresses the payload, asks the wallet to sign, and submits the writes through its configured Solana RPC. It verifies the published objects and opens the on-chain manifest before showing its share link. The model uses connection, network, approval, and readback as observations supplied by the browser.

Preparation and recovery share the same torrent filename and attribute validation. The publisher reuses a recorded Code-In receipt if verification needs to be retried.

Browser publishing requires a configured network genesis hash. Before requesting the first signature, the browser checks that the publishing RPC returns that hash.

The terminal uses the same codec, manifest verification, catalog check, and IQ SDK. Terminal writes require an explicit send request, an expected genesis hash, and a local wallet. The operator confirms the requested network, fees, and output path. A completed download can write a new file only after verification.

```quint
type BrowserWrite = { connected: bool, matchingNetwork: bool, approved: bool, archiveVerified: bool }

pure val readyWrite: BrowserWrite =
  { connected: true, matchingNetwork: true, approved: true, archiveVerified: true }
pure val writeValues = Set(
  readyWrite,
  { ...readyWrite, connected: false },
  { ...readyWrite, matchingNetwork: false },
  { ...readyWrite, approved: false },
  { ...readyWrite, archiveVerified: false }
)

pure def walletWriteIsAuthorized(write: BrowserWrite): bool =
  write.connected and write.matchingNetwork and write.approved

pure def archiveCanBeShared(write: BrowserWrite): bool =
  walletWriteIsAuthorized(write) and write.archiveVerified

pure def lawSharingRequiresReadback(write: BrowserWrite): bool =
  archiveCanBeShared(write) implies write.archiveVerified
```

### The browser collects one disclosed archive fee

When the build names a fee recipient, the browser quotes a service fee of 5,000,000 lamports per MiB of the original file, rounded up to the next lamport, alongside a maximum SOL deposit for this upload. An upload with a saved funding session uses its recorded quote when resumed. The publisher sees both amounts before approving the transfer from their wallet. A wallet message derives a reusable burner scoped to the site and network. Its private key stays in memory. The deposit covers the service fee, Code-In costs, and Solana transaction fees. The browser serializes paid uploads for this burner. Builds without a recipient use the connected-wallet flow.

The browser adds the fee transfer to the same transaction as the final Code-In manifest. It does not add fees to storage blocks, catalog reuse, or download. Before submitting a funding, finalization, or return transaction, it records the signed transaction, its expiry, and the slot that supplied its blockhash. It reuses a successful receipt. A replacement requires a finalized failure or expiry and a recent signature cache that covers the attempted transaction and shows no record. A journal that outlives the cache needs matching finalized history before another transaction is attempted. The browser can return the burner's spendable balance to the funding wallet once its transactions have settled, minus the Solana return fee. Funds locked by IQ accounts and protocol or network fees are separate from that return.

Paid uploads require a loopback or explicitly configured HTTPS origin controlled by the app. The model assumes that Solana applies the entire final transaction atomically and that the publishing RPC provides correct transaction status and expiry. It models which action can introduce a service fee, while browser runs check real transaction contents and balances.

```quint
type FeeWrite = { approved: bool, finalManifest: bool, earlierPayment: bool, committed: bool }
pure val approvedFinalFeeWrite: FeeWrite =
  { approved: true, finalManifest: true, earlierPayment: false, committed: true }
pure val feeWriteValues = Set(
  approvedFinalFeeWrite,
  { ...approvedFinalFeeWrite, approved: false },
  { ...approvedFinalFeeWrite, finalManifest: false },
  { ...approvedFinalFeeWrite, earlierPayment: true },
  { ...approvedFinalFeeWrite, committed: false }
)

pure def applicationFeeSettles(feeWrite: FeeWrite): bool =
  feeWrite.approved and feeWrite.finalManifest and not(feeWrite.earlierPayment) and feeWrite.committed

pure def lawFeeRequiresApprovedSuccessfulFinalization(feeWrite: FeeWrite): bool =
  applicationFeeSettles(feeWrite) implies
    (feeWrite.approved and feeWrite.finalManifest and feeWrite.committed)

pure def lawFeeDoesNotSettleTwice(feeWrite: FeeWrite): bool =
  feeWrite.earlierPayment implies not(applicationFeeSettles(feeWrite))

pure def feeReplacementAllowed(failed: bool, expired: bool, cacheCoversSigning: bool, noStatus: bool): bool =
  failed or (expired and cacheCoversSigning and noStatus)

pure def lawUnknownExpiredFeeCannotBeReplaced(expired: bool, noStatus: bool): bool =
  not(feeReplacementAllowed(false, expired, false, noStatus))
```

### A hosted release loads its assets from its own site inscription

Scripts, stylesheets, and the codec worker and WASM load beneath the site URL. IQ Gateway serves the site's assets. The browser reads archives from the configured Solana RPC.

## Story: Browse the on-chain torrent board

> As a visitor, I want to browse the public Forever Magnet entries and open their archives without a wallet.

### Board entries come from verified archive references

New archive publications and explicit listings tag a shared Solana reference in their existing IQ transaction. The board queries that reference through RPC and only displays candidates whose archive manifests can be verified. Older publications can be listed explicitly. The model observes the address index and the existing archive verifier. An index page can omit history that the configured RPC does not retain.

The search page and listings share the file category filter. Listings show a verified archive's category, name, indexed upload date, and size. Sorting by name, date, or size applies to the verified results already loaded. The app derives audio, video, image, document, archive, and application categories from the manifest content type, using the filename extension for a missing or unrecognized type. Unclassified files appear under Other. The RPC supplies the indexed block time when available. At narrow widths the same metadata appears under the file name. A magnet action still verifies the configured peer before offering its link.

The masthead search and the search page use the same archive lookup. Submitting a name stores the query in the Browse URL. Reloading or returning to that URL restores the query. The browser provides the navigation history and the configured index provides the verified results available for filtering.

Browse Torrents opens a directory of the supported file categories. Each category links to verified listings with its filter applied. Category filters and submitted search queries survive reload and browser history navigation. Recent Torrents starts a fresh unfiltered listing, sorted by indexed time with known dates first and undated entries in index order. The index supplies both the listing order and any indexed times. Existing Browse URLs continue opening listings.

The search home opens an archive directly for a supported share link, magnet, or infohash. Name searches and file-type filters narrow the verified listings on the browse page. The hosted static assets include the Forever Magnet masthead artwork. The search and listings read from the Forever Magnet catalog.

```quint
type BoardEntry = { indexed: bool, archiveVerified: bool }
pure val listedBoardEntry: BoardEntry = { indexed: true, archiveVerified: true }
pure val boardValues = Set(
  listedBoardEntry,
  { ...listedBoardEntry, indexed: false },
  { ...listedBoardEntry, archiveVerified: false }
)
pure def boardEntryVisible(board: BoardEntry): bool = board.indexed and board.archiveVerified
pure def lawBoardShowsOnlyVerifiedEntries(board: BoardEntry): bool =
  boardEntryVisible(board) implies (board.indexed and board.archiveVerified)
```

## Story: Publish an archive as a Forever Magnet

> As a publisher, I want a magnet I can send to a BitTorrent user after publishing an archive, and I want to bring an existing public v1 swarm into the same flow.

### A magnet points to a peer serving the same archive

The standalone mainnet deployment builds with the app's HTTPS origin as its peer API and tracker origin. A separately hosted app can configure a reachable peer that permits the frontend's origin. When a build omits the peer origin, the app uses direct archive links and any configured IQ Gateway web seed. A public tracker advertises an externally reachable peer. The Forever Magnet peer resolves an inscription and advertises its tracker and torrent metadata. The app offers a magnet only after the configured peer reports the matching inscription, length, digest and v1 infohash, and provides a tracker for that inscription. The peer supplies the original bytes and metadata from the ledger. A supported single-file archive also carries the peer's verified HTTPS web seed in its share magnet and its .torrent, outside the info dictionary. Hosted read paths can use Solana's public mainnet RPC when the primary is unavailable or missing history. The fallback must match the pinned network and does not receive writes. Loopback and non-mainnet primaries do not select the mainnet fallback automatically.

When a pasted public v1 magnet has no catalog match, the user may explicitly ask the local torrent workspace to download it. The local workspace provides a completed snapshot with the original info dictionary. The browser checks that the infohash matches the magnet and verifies the torrent pieces before preparing a wallet-signed publication. An unavailable swarm cannot supply a snapshot or trigger a wallet write.

The model observes the configured peer's identity, the archive reader, the v1 metadata digest, and the local workspace's completion and verification results. Reachable swarm peers, tracker accessibility and RPC history are external dependencies.

```quint
type MagnetCheck = { peerMatches: bool, trackerAvailable: bool, snapshotComplete: bool, originalHashMatches: bool }
pure val matchedMagnet: MagnetCheck =
  { peerMatches: true, trackerAvailable: true, snapshotComplete: true, originalHashMatches: true }
pure val magnetValues = Set(
  matchedMagnet,
  { ...matchedMagnet, peerMatches: false },
  { ...matchedMagnet, trackerAvailable: false },
  { ...matchedMagnet, snapshotComplete: false },
  { ...matchedMagnet, originalHashMatches: false }
)
pure def magnetCanBeShared(magnet: MagnetCheck): bool =
  magnet.peerMatches and magnet.trackerAvailable
pure def importCanBePrepared(magnet: MagnetCheck): bool =
  magnet.snapshotComplete and magnet.originalHashMatches
pure def lawSharedMagnetHasArchivePeer(magnet: MagnetCheck): bool =
  magnetCanBeShared(magnet) implies (magnet.peerMatches and magnet.trackerAvailable)
pure def lawImportedMagnetKeepsOriginalHash(magnet: MagnetCheck): bool =
  importCanBePrepared(magnet) implies (magnet.snapshotComplete and magnet.originalHashMatches)
```

### Public defaults route reads to the same network

```quint
type HostedDefaults = { mainnet: bool, hostedHttps: bool, read: bool, fallbackMatches: bool }
pure val hostedRead: HostedDefaults =
  { mainnet: true, hostedHttps: true, read: true, fallbackMatches: true }
pure val hostedValues = Set(
  hostedRead,
  { ...hostedRead, mainnet: false },
  { ...hostedRead, hostedHttps: false },
  { ...hostedRead, read: false },
  { ...hostedRead, fallbackMatches: false }
)
pure def usePublicHistory(hosted: HostedDefaults): bool =
  hosted.mainnet and hosted.hostedHttps and hosted.read and hosted.fallbackMatches
pure def lawPublicFallbackRequiresHostedMainnetRead(hosted: HostedDefaults): bool =
  usePublicHistory(hosted) implies (hosted.mainnet and hosted.hostedHttps and hosted.read and hosted.fallbackMatches)
```

## Story: Export a torrent with an IQ web seed

> As an archive publisher, I want to export a .torrent that can download the same file from a stock IQ Gateway.

### A web seed preserves the info dictionary and serves the verified original bytes

The optional export supports a public single-file v1 archive up to the Code-In object read limit. The archive details link directly to the export. The user explicitly approves any new wallet writes. The browser recovers and verifies the original file before writing the IQ site manifest. Publications of a single raw block use the gateway's IQ blob encoding, so that block can back both the archive and the web seed. Other archives use a separate raw Code-In object. The browser saves confirmed receipts for retry.

The export is available after the selected gateway serves the matching file digest and a matching HTTP byte range. The original bencoded info dictionary stays byte-for-byte identical and the web seed URL lives outside it. A separate wallet action can publish the .torrent and its site manifest. The frontend offers the public .torrent URL after verifying the gateway serves the same metainfo. Pasting that URL in Forever Magnet resolves the archive signature encoded in its filename through Solana RPC. The model observes the archive reader, wallet authorization, confirmed receipts, gateway responses, and the torrent encoder. RPC retention and availability of the chosen gateway are external dependencies.

The stock IQ site uses the web seed workflow. A static build can advertise magnet links when configured with a separate BitTorrent peer. When a magnet lookup misses the catalog, a build connected to the local peer can clone the torrent from the swarm. The frontend prepares the verified payload while keeping the original metainfo attached for a later wallet-signed upload.

```quint
type WebSeedCheck = { rawMatches: bool, rangeMatches: bool, sameInfo: bool }
pure val availableWebSeed: WebSeedCheck = { rawMatches: true, rangeMatches: true, sameInfo: true }
pure val seedValues = Set(
  availableWebSeed,
  { ...availableWebSeed, rawMatches: false },
  { ...availableWebSeed, rangeMatches: false },
  { ...availableWebSeed, sameInfo: false }
)

pure def webSeedExportAvailable(seed: WebSeedCheck): bool =
  seed.rawMatches and seed.rangeMatches and seed.sameInfo

pure def lawExportRequiresMatchingBytesAndIdentity(seed: WebSeedCheck): bool =
  webSeedExportAvailable(seed) implies (seed.rawMatches and seed.rangeMatches and seed.sameInfo)

pure def hostedTorrentAvailable(seed: WebSeedCheck, hostedBytesMatch: bool): bool =
  webSeedExportAvailable(seed) and hostedBytesMatch

pure def lawHostedUrlRequiresMatchingMetainfo(seed: WebSeedCheck): bool =
  not(hostedTorrentAvailable(seed, false)) and
    (hostedTorrentAvailable(seed, true) implies webSeedExportAvailable(seed))
```

## Story: Recover the original torrent

> As a publisher, I want a seed to reconstruct the original file bytes and torrent identity from IQ history so a new peer can serve the same torrent.

The Rust reference gateway omits the RPC URL from transport, status, and response-decoding errors. Its BitTorrent peer puts a deadline on handshake and frame writes so a stalled peer cannot hold the request open indefinitely.

### A linked-list object reconstructs only from its complete, verified chunk chain

The gateway follows transaction signatures from the tail in the finalization instruction back to `Genesis`. It accepts exactly the declared number of chunks. Every link is unique and contains one Code-In chunk instruction signed by the same publisher as the finalization. The gateway assembles chunks in the original write order, checks both size limits, and requires successful Base64 decoding. The model takes instruction decoding, signer authentication, and observations of the link traversal and assembled bytes as facts from the reader and Solana transaction history.

```quint
type LinkCheck = {
  declaredChunks: int, foundChunks: int, chainStartsAtTail: bool, chainEndsAtGenesis: bool,
  linksAreContinuous: bool, linksAreUnique: bool, chunksMatchPublisher: bool,
  writeOrderMatches: bool, base64IsValid: bool, encodedLength: int, decodedLength: int
}

pure val validChain: LinkCheck = {
  declaredChunks: 2, foundChunks: 2, chainStartsAtTail: true, chainEndsAtGenesis: true,
  linksAreContinuous: true, linksAreUnique: true, chunksMatchPublisher: true,
  writeOrderMatches: true, base64IsValid: true, encodedLength: 344, decodedLength: 256
}

pure val chainValues = Set(
  validChain,
  { ...validChain, declaredChunks: 0, foundChunks: 0 },
  { ...validChain, foundChunks: 1 },
  { ...validChain, foundChunks: 3 },
  { ...validChain, chainStartsAtTail: false },
  { ...validChain, chainEndsAtGenesis: false },
  { ...validChain, linksAreContinuous: false },
  { ...validChain, linksAreUnique: false },
  { ...validChain, chunksMatchPublisher: false },
  { ...validChain, writeOrderMatches: false },
  { ...validChain, base64IsValid: false },
  { ...validChain, encodedLength: 699053 },
  { ...validChain, decodedLength: 524289 }
)

pure def chainIsVerified(chain: LinkCheck): bool =
  chain.declaredChunks > 0 and chain.declaredChunks <= 1024 and
  chain.foundChunks == chain.declaredChunks and
  chain.chainStartsAtTail and chain.chainEndsAtGenesis and
  chain.linksAreContinuous and chain.linksAreUnique and chain.chunksMatchPublisher and
  chain.writeOrderMatches and chain.base64IsValid and
  chain.encodedLength >= 0 and chain.encodedLength <= 699052 and
  chain.decodedLength >= 0 and chain.decodedLength <= 524288

pure def lawIncompleteOrCyclicChainRejects(chain: LinkCheck): bool =
  (chain.foundChunks != chain.declaredChunks or not(chain.chainStartsAtTail) or
   not(chain.chainEndsAtGenesis) or not(chain.linksAreContinuous) or not(chain.linksAreUnique))
  implies not(chainIsVerified(chain))

pure def lawWrongPublisherOrOrderRejects(chain: LinkCheck): bool =
  (not(chain.chunksMatchPublisher) or not(chain.writeOrderMatches)) implies not(chainIsVerified(chain))

pure def lawInvalidEncodingOrSizeRejects(chain: LinkCheck): bool =
  (not(chain.base64IsValid) or chain.encodedLength > 699052 or chain.decodedLength > 524288)
  implies not(chainIsVerified(chain))
```

### A storage block must match its declared length and both digests

The gateway decompresses a stored block and verifies it before serving its bytes. Cryptography and decoded length come from the reader. This rule models how the reader combines those results.

```quint
type BlockCheck = { expectedLength: int, decodedLength: int, sha1Matches: bool, sha256Matches: bool }

pure val validBlock: BlockCheck =
  { expectedLength: 256, decodedLength: 256, sha1Matches: true, sha256Matches: true }
pure val blockValues = Set(
  validBlock,
  { ...validBlock, decodedLength: 255 },
  { ...validBlock, sha1Matches: false },
  { ...validBlock, sha256Matches: false }
)

pure def blockIsVerified(block: BlockCheck): bool =
  block.expectedLength > 0 and block.expectedLength == block.decodedLength and
  block.sha1Matches and block.sha256Matches

pure def lawWrongLengthRejects(block: BlockCheck): bool =
  (block.decodedLength != block.expectedLength) implies not(blockIsVerified(block))

pure def lawDigestMismatchRejects(block: BlockCheck): bool =
  (not(block.sha1Matches) or not(block.sha256Matches)) implies not(blockIsVerified(block))
```

### Recovery of an existing torrent requires its original info dictionary

The reader checks the infohash over the original bencoded bytes and the total length described by them.

```quint
type InfoCheck = { hashMatches: bool, metadataLength: int, payloadLength: int, archivedPayloadLength: int }

pure val validInfo: InfoCheck =
  { hashMatches: true, metadataLength: 120, payloadLength: 1024, archivedPayloadLength: 1024 }
pure val infoValues = Set(
  validInfo,
  { ...validInfo, hashMatches: false },
  { ...validInfo, metadataLength: 0 },
  { ...validInfo, archivedPayloadLength: 1025 }
)

pure def infoIsVerified(info: InfoCheck): bool =
  info.hashMatches and info.metadataLength > 0 and info.payloadLength > 0 and
  info.payloadLength == info.archivedPayloadLength

pure def lawChangedInfoRejects(info: InfoCheck): bool =
  not(info.hashMatches) implies not(infoIsVerified(info))
```
