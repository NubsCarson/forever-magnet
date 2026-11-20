# Existing shared archive links

## Story: Read an existing archive collection

> As a visitor with an existing workspace link, I want to open its archives without a wallet.

### Existing collections open as read-only links

The browser resolves an existing IQ table from a `?workspace=<id>` share link under the configured root and owner. The former workspace menu and standalone lookup page are retired. A visitor following a share link can open an archive, copy the collection link, and page through existing rows. The terminal can read an existing workspace by its ID. Opening or browsing a collection does not request a wallet signature or submit a transaction. The browser or terminal supplies the request type. Solana supplies the existing table, its owner, and transaction history.

```quint
type WorkspaceInteraction = { request: str, writesTable: bool }
pure val interactionValues = Set(
  { request: "shareLink", writesTable: false },
  { request: "shareLink", writesTable: true },
  { request: "terminalLookup", writesTable: false },
  { request: "terminalLookup", writesTable: true },
  { request: "standalonePage", writesTable: false }
)

pure def workspaceInteractionAllowed(interaction: WorkspaceInteraction): bool =
  (interaction.request == "shareLink" or interaction.request == "terminalLookup")
    and not(interaction.writesTable)

pure def lawExistingWorkspaceIsReadOnly(interaction: WorkspaceInteraction): bool =
  workspaceInteractionAllowed(interaction) implies not(interaction.writesTable)

pure def lawStandaloneWorkspacePageIsRetired(interaction: WorkspaceInteraction): bool =
  (interaction.request == "standalonePage") implies not(workspaceInteractionAllowed(interaction))
```

### Only successful IQ writes to the selected table count as links

The browser reads the table account and its transaction history directly from Solana. It accepts a row when a successful IQ `db_code_in` instruction names the expected root and table, has the required signer, and contains a valid archive signature. The model observes confirmation status, the decoded instruction and accounts, and the verified row payload from Solana RPC.

```quint
type WorkspaceRow = { succeeded: bool, iqWrite: bool, sameRootAndTable: bool, signed: bool, validReference: bool }
pure val sampleRow: WorkspaceRow =
  { succeeded: true, iqWrite: true, sameRootAndTable: true, signed: true, validReference: true }
pure val rowValues = Set(
  sampleRow,
  { ...sampleRow, succeeded: false },
  { ...sampleRow, iqWrite: false },
  { ...sampleRow, sameRootAndTable: false },
  { ...sampleRow, signed: false },
  { ...sampleRow, validReference: false }
)

pure def workspaceRowVisible(row: WorkspaceRow): bool =
  row.succeeded and row.iqWrite and row.sameRootAndTable and row.signed and row.validReference

pure def lawUnverifiedRowStaysHidden(row: WorkspaceRow): bool =
  (not(row.succeeded) or not(row.iqWrite) or not(row.sameRootAndTable) or not(row.signed) or not(row.validReference))
    implies not(workspaceRowVisible(row))
```

### Pagination tracks scanned signatures

The browser scans up to 50 signatures per page, retrieves transactions for successful entries, and preserves the RPC scan order. Failed or unrelated transactions do not count as links and do not stop pagination. The browser continues from the last scanned signature and finishes once it finds the signed creation of this table. When a provider cannot serve a needed transaction or its index ends before creation, the browser reports incomplete history. The RPC supplies the signature index and transaction availability.

### An archival index must cover the workspace continuation

If the live index cannot fill a page, the browser can continue on a same-genesis archival index. When the browser has scanned a signature, the archive must contain that exact signature and slot before it can continue to older records. When the live index supplies no starting page, the archive's head block time must be later than the IQ table account's last update. The archival index then remains the source of the cursor until the table creation is found. The model assumes that a configured provider indexes every covered slot and supplies the correct genesis hash, block time and signature order. The browser reports an error when it cannot establish coverage.

```quint
type WorkspaceHistory = { sameGenesis: bool, hasAnchor: bool, overlaps: bool, coversLatestWrite: bool }
pure val coveredHistory: WorkspaceHistory =
  { sameGenesis: true, hasAnchor: true, overlaps: true, coversLatestWrite: false }
pure val historyValues = Set(
  coveredHistory,
  { ...coveredHistory, sameGenesis: false },
  { ...coveredHistory, overlaps: false },
  { ...coveredHistory, hasAnchor: false, overlaps: false },
  { ...coveredHistory, hasAnchor: false, overlaps: false, coversLatestWrite: true }
)

pure def canContinueOnArchive(history: WorkspaceHistory): bool =
  history.sameGenesis and ((history.hasAnchor and history.overlaps) or
    (not(history.hasAnchor) and history.coversLatestWrite))

pure def lawArchiveContinuationRequiresCoverage(history: WorkspaceHistory): bool =
  canContinueOnArchive(history) implies
    (history.sameGenesis and (if (history.hasAnchor) history.overlaps else history.coversLatestWrite))
```
