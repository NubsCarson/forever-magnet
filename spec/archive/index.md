# Archive

## Story: Return to an archive

> As a downloader, I want to reopen an archive from a signature or share URL.

### Archive links work without a wallet

Opening an archive link resolves its Code-In manifest. Archive lookup and download are available without a wallet. This behavior is checked through the browser.

```quint
type ArchiveLookup = { manifestVerified: bool, walletConnected: bool }
pure val walletFreeLookup: ArchiveLookup = { manifestVerified: true, walletConnected: false }
pure val lookupValues = Set(
  walletFreeLookup,
  { manifestVerified: true, walletConnected: true },
  { manifestVerified: false, walletConnected: false },
  { manifestVerified: false, walletConnected: true }
)
pure def archiveLinkOpens(lookup: ArchiveLookup): bool = lookup.manifestVerified
pure def lawArchiveLinkNeedsNoWallet(lookup: ArchiveLookup): bool =
  lookup.manifestVerified implies archiveLinkOpens(lookup)
```

### Pasted torrent links keep the archive verification boundary

The lookup accepts magnets and .torrent URLs that identify a Forever Magnet inscription. The browser resolves the signature through the configured Solana RPC. A magnet's v1 infohash must match the archive before the app shows the archive. A v1 magnet without an inscription, a bare v1 infohash, or a local .torrent file searches the archive catalog. The browser does not fetch URLs embedded in pasted links.

```quint
type PastedLink = { hasInscription: bool, infohashMatches: bool, fetchesEmbeddedUrl: bool }
pure val safePastedLink: PastedLink = { hasInscription: true, infohashMatches: true, fetchesEmbeddedUrl: false }
pure val linkValues = Set(
  safePastedLink,
  { ...safePastedLink, hasInscription: false },
  { ...safePastedLink, infohashMatches: false },
  { ...safePastedLink, fetchesEmbeddedUrl: true }
)
pure def pastedArchiveOpens(link: PastedLink): bool =
  link.hasInscription and link.infohashMatches and not(link.fetchesEmbeddedUrl)
pure def lawPastedLinkNeverFetchesEmbeddedUrl(link: PastedLink): bool =
  (not(link.infohashMatches) or link.fetchesEmbeddedUrl) implies not(pastedArchiveOpens(link))
```

### The app shows progress for active work

Preparation reads the selected file in 256 KiB slices. It retains block sizes, hashes and codec identifiers for the quote. Publication reopens the original file and encodes each slice again. A changed file, codec, stored length or stored hash stops publication before that block is written. Confirmed receipts still verify against the planned bytes. The file handle and immutable Blob snapshot are provided by the browser. For automatic torrent conversions, a temporary disk-backed file holds the incoming payload and is removed after use.

A block index that exceeds one Code-In object uses version 4. The root carries an ordered `piecePages` array of transaction signatures and SHA-256 digests. Each page encodes a JSON array of 128 ordinary block references, except the last, which holds the remainder. The reader verifies every page digest and checks its declared position by its expected length before consuming any references. The root is published after the pages. The quote and receipts cover every page. Identical encoded blocks within a paged archive share one inscription, while every original block stays in the ordered index and is verified on publication. The byte budget for the torrent info dictionary bounds the number of block hashes. The writer also checks that the root fits in one Code-In object. The ledger and Code-In reader provide confirmed object bytes.

On the local Surfpool demo, independent inline block writes can run in batches after the upload account is initialized. Index pages, session-backed writes, and finalization wait for the preceding batch, including receipt verification.

Archives with more than 32 block-index pages use version 5. The root commits to ordered groups of up to 32 page references. Every group and page has a transaction signature and a SHA-256 verified before reading its children. The file size determines the expected group and page lengths. Publication writes payload objects, pages, groups, and the root in that order. New large file uploads generate a v1 info dictionary with 4 MiB pieces or larger as needed to fit the 4 MiB metainfo budget. Piece hashes are incremental over 256 KiB reads. Imported torrents preserve the original info dictionary and piece length. The archive readers bound the total index by the Code-In root budget.

When a magnet supplies both an HTTP metadata source and a web seed, the browser checks the metadata size and infohash before streaming the web seed into its temporary file. It verifies the torrent's original pieces before publication. Browser CORS access and a complete single-file response are external dependencies. WebTorrent can supply peer-based sources.

```quint
type PreparedBlock = { originalMatches: bool, encodingMatches: bool }
pure val uploadBlockValues = Set(
  { originalMatches: true, encodingMatches: true },
  { originalMatches: false, encodingMatches: true },
  { originalMatches: true, encodingMatches: false }
)
pure def preparedBlockCanPublish(uploadBlock: PreparedBlock): bool =
  uploadBlock.originalMatches and uploadBlock.encodingMatches
pure def lawChangedBlockCannotPublish(uploadBlock: PreparedBlock): bool =
  (not(uploadBlock.originalMatches) or not(uploadBlock.encodingMatches)) implies
  not(preparedBlockCanPublish(uploadBlock))
```

Draft progress comes from preparation or Code-In publishing. Download progress comes from verified payload blocks and stays below 100% until verification and browser handoff. Stop cancels the active download. The archive detail view shows the last completed file and lets visitors inspect files, share links, Code-In block signatures and codecs. The browser cannot observe where the visitor saves the file.

The archive page uses the classic detail panel from the captured design reference. The title strip precedes compact metadata in two columns on wide screens and one on narrow screens. For an eligible archive, Get this torrent opens its magnet URI in the visitor's registered torrent client without fetching the web seed. Download saves the verified original file in the browser. Save .torrent is available from Links for metainfo export. That file supplies the original info dictionary and the stock gateway web seed. The detail page displays the complete magnet URI. Clicking or pressing Enter on it copies the URI directly. Copying does not trigger web-seed verification or start a download. If clipboard access fails, the browser provides a selectable URI. While preparing a .torrent, the page identifies whether it is reading the file or checking the byte range. The user can cancel a read and retry. The page shows progress during verification and a reason beside the disabled action when the seed or gateway is unavailable. The Links section shows a selectable archive URL, the SHA-256 digest, and the inscription signature.

The inscription signature remains visible and selectable. When a gateway is configured, the archive page links to its inscription viewer. Mainnet-pinned builds also link to the inscription transaction on Solscan. The links use the validated signature and the build's network configuration.

Archive and board lookups, web-seed verification, and settings validation show a text status while work is pending. Unknown-length operations use an indeterminate indicator. Its motion stops when the visitor prefers reduced motion, and text remains visible. A failed or finished operation replaces the pending state.

### Share links open the selected item

Archive share links identify a single item on the current frontend. Back and Forward restore the selected view. Closing the file chooser preserves the current view. An invalid replacement preserves the earlier draft. Starting a new file replacement clears the earlier torrent attachment.

Forever Magnet opens archives created under its earlier name. Archive manifests keep their format, and the browser keeps its stored connection settings on the same app URL.

Browsing, publishing, and importing magnets use individual archives. The browser supplies the URL and history observations for these checks.

```quint
type ShareNavigation = { validArchiveId: bool, draftInvalidReplacement: bool }
pure val validShareNav: ShareNavigation = { validArchiveId: true, draftInvalidReplacement: false }
pure val navValues = Set(
  validShareNav,
  { validArchiveId: false, draftInvalidReplacement: false },
  { validArchiveId: true, draftInvalidReplacement: true }
)
pure def opensSharedArchive(nav: ShareNavigation): bool = nav.validArchiveId
pure def preservesEarlierDraft(nav: ShareNavigation): bool = nav.draftInvalidReplacement
pure def lawInvalidReplacementKeepsDraft(nav: ShareNavigation): bool =
  nav.draftInvalidReplacement implies preservesEarlierDraft(nav)
```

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

The header offers Connect Wallet on every view. It discovers Wallet Standard Solana wallets (such as Phantom, Solflare, and Backpack) alongside legacy injected providers (`window.phantom?.solana ?? window.solana`), opening a wallet chooser when multiple wallets are detected. If no compatible wallet provider is detected, the prompt links to Solana wallet downloads and directs mobile users to open the site in their wallet app's browser. Wallet rejections retain the provider's error. After the wallet approves the connection, the header shows its address and a Disconnect action. The same connected account is available to publishing, catalog listings, and web seed writes. Disconnecting clears the app's wallet selection when no write is in progress. The browser observes the wallet's responses and account events.

The browser compresses the payload, asks the wallet to sign, and submits the writes through its configured Solana RPC. It verifies the published objects and opens the on-chain manifest before showing its share link. The model uses connection, network, approval, and readback as observations supplied by the browser.

Preparation and recovery share the same torrent filename and attribute validation. The publisher reuses a recorded Code-In receipt if verification needs to be retried.

Before the wallet prompt, the publisher can see what the recipient gets: a shareable page for a verified browser download and, within the web seed size limit, a peerless .torrent. File selection reports the applicable delivery methods. Upload fees pay for writing the archive. Peerless BitTorrent delivery assumes a reachable gateway serving the verified payload and a client that supports HTTP web seeds.

Browser publishing requires a configured network genesis hash. Before requesting the first signature, the browser checks that the publishing RPC returns that hash.

The terminal uses the same codec, manifest verification, catalog check, and IQ SDK. Terminal writes require an explicit send request, an expected genesis hash, and a local wallet. By default, terminal publications include the same 5,000,000 lamports per MiB (`0.005 SOL / MiB`) atomic Forever Magnet fee on finalization as the paid browser build, with an explicit `--no-fee` (or `FM_NO_FEE=1`) opt-out for local development or self-hosting. The operator confirms the requested network, fees, and output path. A completed download can write a new file only after verification. A local CLI keypair can sign v1 payload and index transactions when the SDK detects support. The final catalog write retains the existing signer path.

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

type CliFee = { noFeeOptOut: bool, positiveBytes: bool }
pure val cliValues = Set(
  { noFeeOptOut: false, positiveBytes: true },
  { noFeeOptOut: true, positiveBytes: true },
  { noFeeOptOut: false, positiveBytes: false }
)
pure def cliChargesServiceFee(cli: CliFee): bool = cli.positiveBytes and not(cli.noFeeOptOut)
pure def lawCliNoFeeOptOutSkipsServiceFee(cli: CliFee): bool =
  cli.noFeeOptOut implies not(cliChargesServiceFee(cli))
```

### The browser collects one disclosed archive fee

When the build names a fee recipient, the browser quotes a service fee of 5,000,000 lamports per MiB of the original file, rounded up to the next lamport, alongside a maximum SOL deposit for this upload. An upload with a saved funding session uses its recorded quote when resumed. The publisher sees both amounts before approving the transfer from their wallet. A wallet message derives a reusable burner scoped to the site and network. Its private key stays in memory. The deposit covers the service fee, Code-In costs, and Solana transaction fees. The browser serializes paid uploads for this burner. Builds without a recipient use the connected-wallet flow.

The browser adds the fee transfer to the same transaction as the final Code-In manifest. It does not add fees to storage blocks, catalog reuse, or download. Before submitting a funding, finalization, or return transaction, it records the signed transaction, its expiry, and the slot that supplied its blockhash. It reuses a successful receipt. A replacement requires a finalized failure or expiry and a recent signature cache that covers the attempted transaction and shows no record. A journal that outlives the cache needs matching finalized history before another transaction is attempted. The browser can return the burner's spendable balance to the funding wallet once its transactions have settled, minus the Solana return fee. Funds locked by IQ accounts and protocol or network fees are separate from that return. When browser storage is unavailable, the app can still connect a wallet and open archives. Paid publishing needs browser storage to record its journal.

The fee review records whether the IQ SDK resolved a v1 transaction profile for the in-memory burner. That profile determines the funding estimate and is reused for storage objects and index pages. Older journals without the v1 selection keep their legacy profile. Funding, manifest finalization, and refunds use the journaled legacy signer path. The final archive transaction also carries the catalog references. The SDK and configured RPC supply the feature-gate and transaction-format observations.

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

```quint
type SiteBundle = { relativeAssets: bool, gatewayServesManifest: bool, readsViaRpc: bool }
pure val hostedBundle: SiteBundle = { relativeAssets: true, gatewayServesManifest: true, readsViaRpc: true }
pure val bundleValues = Set(
  hostedBundle,
  { ...hostedBundle, relativeAssets: false },
  { ...hostedBundle, gatewayServesManifest: false },
  { ...hostedBundle, readsViaRpc: false }
)
pure def hostedReleaseValid(bundle: SiteBundle): bool =
  bundle.relativeAssets and bundle.gatewayServesManifest and bundle.readsViaRpc
pure def lawHostedReleaseRequiresSelfContainedAssets(bundle: SiteBundle): bool =
  not(bundle.relativeAssets) implies not(hostedReleaseValid(bundle))
```

## Story: Browse the on-chain torrent board

> As a visitor, I want to browse the public Forever Magnet entries and open their archives without a wallet.

### Board entries come from verified archive references

New archive publications and explicit listings tag a shared Solana reference in their existing IQ transaction. The board queries that reference through RPC and only displays candidates whose archive manifests can be verified. Older publications can be listed explicitly. The model observes the address index and the existing archive verifier. An index page can omit history that the configured RPC does not retain.

Opening an archive link does not require a board listing. The Links section checks the board without asking for wallet access. It offers the listing action only when the lookup completes without finding a matching archive. The app checks again before signing a new listing, since someone else could have listed the archive in the meantime.

The search page and listings share the file category filter. Each listing appears as soon as the browser reads its signed manifest on the catalog address and validates the root fields. Browse and Recent read only the manifest roots. Archive details and exact infohash lookup verify the referenced index pages and original torrent metadata. A row shows the file count or offers a magnet when the manifest root establishes the required fields. Sorting by name, date, or size applies to the results already loaded. The app derives file categories from the manifest content type and uses the filename extension for unrecognized types. The RPC supplies the indexed block time when available. At narrow widths the same metadata appears under the file name.

The masthead search and the search page use the same archive lookup. Submitting a name stores the query in the Browse URL. Reloading or returning to that URL restores the query. The browser provides the navigation history and the configured index provides the verified results available for filtering.

Browse Torrents opens a directory of the supported file categories. Each category links to verified listings with its filter applied. Category filters and submitted search queries survive reload and browser history navigation. Recent Torrents starts a fresh unfiltered listing, sorted by indexed time with known dates first and undated entries in index order. The index supplies both the listing order and any indexed times. Existing Browse URLs continue opening listings.

The directory groups formats under their file types. A format link narrows the listing and survives reload. Classification uses the verified manifest name and declared content type. A filename alone cannot establish genre, audience, or swarm activity.

The search home opens an archive directly for a supported share link, magnet, or infohash. Name searches and file-type filters narrow the verified listings on the browse page. The hosted static assets include the Forever Magnet masthead artwork. The search and listings read from the Forever Magnet catalog.

I'm Feeling Lucky opens one random verified match from the loaded search results. With no matches it leaves the filtered results visible. The action runs once per click. Reload, Back, and ordinary Search never trigger a random selection. The configured index supplies the page of verified entries.

Results have a compact search row, a category filter and single- or double-line listings. The magnet column sits between upload time and file size. The indexed timestamp supplies today's local upload time when available. The masthead links back to Search Torrents. Details show the archive's type, original size, download actions and file list. Supplemental block and share information remains accessible.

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

### Public defaults route reads to the same network

Hosted read paths can use Solana's public mainnet RPC when the primary is unavailable or missing history. The fallback must match the pinned network and does not receive writes. Loopback and non-mainnet primaries do not select the mainnet fallback automatically.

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

The hosted browser prepares new uploads and public single-file v1 conversions above 512 KiB as indexed IQ sites. The 512 KiB limit belongs to each storage object. It does not cap the complete file. Existing paid uploads resume with their originally approved layout and receipt order. The wallet never pays again just to check a seed. Each new site root is a base64 IQ Git blob with octet-stream metadata. New streamed uploads include a generic chunked IQ site entry for the original file. The gateway verifies raw Code-In chunks through a SHA-256 index and serves the requested bytes as one file. The browser and CLI recover the payload from the same tree. Exact BitTorrent info bytes are stored separately and verified against the original infohash, including when the final payload block is partial. The manifest signature is also the seed site signature. The funding quote includes the raw payload, info objects and both indexes. An older archive can discover a separately published single-object site through a reference derived from its payload SHA-256. The browser checks gateway bytes and range before handing off a torrent.

The optional export supports public single-file v1 archives with a published payload entry. Forever Magnet uses single-object seeds up to 512 KiB for existing gateways. The hosted build uses a generic tree with as many levels as the payload requires. Readers recognize the stored layout independently of their publishing defaults. A file must be available in full before the browser can archive it. A new link cannot supply missing original bytes. Individual Code-In objects still have a size limit, and new torrents choose a piece size that fits the separate v1 metainfo budget. Save .torrent supplies verified metainfo so a fresh client can download using only IQ Gateway. Get this torrent opens the magnet with the original infohash, display name, web seed and, when verified, the hosted .torrent URL as xs. HTTP metadata lookup from a native magnet depends on the client. Both actions are wallet-free. Download remains available for old archives with or without a seed. The app can publish a separate small seed with wallet approval. The browser saves confirmed receipts for retry. New chunked publications use a different upload identity from the old layout, so pending legacy receipts can be recovered without reusing them as raw chunk objects.

The export is available after the selected gateway serves the matching file digest and a matching HTTP byte range. For a chunked site, verification hashes bounded byte ranges in order and checks the tail independently. A gateway returning the wrong range or file contents cannot produce a verified export. A compatible tracker can carry the original metadata and fetch blocks from the same site. Only a gateway that actually supplies matching metadata can add a tracker to a chunked magnet. A downloaded .torrent already contains the metadata. The original bencoded info dictionary stays byte-for-byte identical and the web seed URL lives outside it. A separate wallet action can publish the .torrent and its site manifest. The frontend offers the public .torrent URL after verifying the gateway serves the same metainfo. Pasting that URL in Forever Magnet resolves the archive signature encoded in its filename through Solana RPC. The model observes the archive reader, wallet authorization, confirmed receipts, gateway responses, and the torrent encoder. RPC retention and availability of the chosen gateway are external dependencies.

The frontend uses the stock IQ site web-seed workflow for BitTorrent delivery. Pasted magnets are looked up by v1 infohash. A publisher can supply the file and matching .torrent when publishing a torrent that is missing from the catalog. Browser verification checks the original bencoded info dictionary and piece hashes before offering wallet approval. Archive delivery uses the stock gateway. Source conversion may contact the input torrent's WebRTC trackers, peers or HTTP web seeds before publication.

Add torrent opens an inline choice. Each method has its own URL and shows only its form. Change method and browser history preserve the in-memory draft. Convert an existing torrent accepts a public single-file v1 magnet or metainfo, obtains the source from a compatible web seed, WebRTC peer, or a verified on-chain copy and checks the original infohash and pieces. A catalog hit can supply source bytes but never substitutes for publishing a new link. Conversion uses the same file preparation limit as regular uploads. Source retrieval is cancellable and read-only. The publisher reviews the quote and approves the ordinary IQ archive publication. A new archive signature is reported only after readback. The model assumes an available metadata and payload source, browser access to that source, and wallet approval for publication. Ordinary Search still opens existing archives without a write.

```quint
pure val methodValues = Set("publish", "file", "add-link")
pure def addForms(method: str): Set[str] =
  if (method == "file") Set("file")
  else if (method == "add-link") Set("torrent")
  else Set()
pure def lawAddStepShowsAtMostOneForm(method: str): bool =
  addForms(method).size() <= 1 and ((method == "publish") implies (addForms(method).size() == 0))

type SeedPublication = { bytes: int, legacyRecovery: bool }
pure val publicationValues = Set(
  { bytes: 1, legacyRecovery: false },
  { bytes: 524288, legacyRecovery: false },
  { bytes: 524289, legacyRecovery: false },
  { bytes: 524289, legacyRecovery: true },
  { bytes: 3221225472, legacyRecovery: false }
)
pure def hostedSeedLayout(publication: SeedPublication): str =
  if (publication.legacyRecovery) "resume"
  else if (publication.bytes <= 524288) "object"
  else "chunked"
pure def lawLargeUploadsHaveASeedWithoutReusingLegacyReceipts(publication: SeedPublication): bool =
  (publication.legacyRecovery implies (hostedSeedLayout(publication) == "resume")) and
  ((not(publication.legacyRecovery) and publication.bytes > 524288) implies
    (hostedSeedLayout(publication) == "chunked")) and
  ((not(publication.legacyRecovery) and publication.bytes <= 524288) implies
    (hostedSeedLayout(publication) == "object"))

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

## Story: Recover the original torrent in the native test tool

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
