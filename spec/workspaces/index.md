# Shared archive workspaces

## Story: Create a shared archive workspace

> As a workspace creator, I want to open a public collection under the Forever Magnet database root and see its table fee before signing.

### The approved quote must still match the app root and its live fee

Forever Magnet checks the configured database root owner and reads its table fee before showing a quote. It checks both again before constructing the table transaction. The user's wallet pays the table fee, account funding, and network fees. The model observes the configured root, its on-chain owner, the approved quote, and the live fee.

The browser validates the name and collaborator address before quoting the fee. After wallet approval and the final fee check, it saves the pending workspace ID in the current tab before submitting the transaction. The workspace view retains that receipt across reloads or readback failure so the user can check the existing workspace. Transaction submission, confirmation and subsequent reads are independent observations from Surfpool or the configured Solana RPC.

The create-table instruction reads the fee from on-chain state at execution. The browser checks the quote around signing, but the instruction has no maximum-fee parameter to enforce that quote after submission.

```quint
type WorkspaceQuote = { appOwner: int, rootOwner: int, quotedFee: int, liveFee: int, approved: bool }
pure val approvedWorkspace: WorkspaceQuote =
  { appOwner: 1, rootOwner: 1, quotedFee: 3000000, liveFee: 3000000, approved: true }
pure val quoteValues = Set(
  approvedWorkspace,
  { ...approvedWorkspace, rootOwner: 2 },
  { ...approvedWorkspace, liveFee: 4000000 },
  { ...approvedWorkspace, approved: false }
)

pure def workspaceQuoteMatches(quote: WorkspaceQuote): bool =
  quote.approved and quote.rootOwner == quote.appOwner and
  quote.quotedFee >= 0 and quote.quotedFee == quote.liveFee

pure def lawChangedQuoteCannotProceed(quote: WorkspaceQuote): bool =
  (quote.rootOwner != quote.appOwner or quote.quotedFee != quote.liveFee)
    implies not(workspaceQuoteMatches(quote))
```

### A paid table under the app root sends its creator share to the root owner

The Surfpool check uses separate disposable wallets for the database root owner and the payer. For a table fee divisible by one hundred, the confirmed table transaction must transfer 69% to the root owner's wallet and 31% to the protocol receiver. The proof measures both wallet balance changes and the transfer instructions. It accounts for network fees and account funding separately.

```quint
type FeeReceipt = { tableFee: int, creatorReceived: int, protocolReceived: int, appIsCreator: bool }
pure val splitReceipt: FeeReceipt =
  { tableFee: 3000000, creatorReceived: 2070000, protocolReceived: 930000, appIsCreator: true }
pure val receiptValues = Set(
  splitReceipt,
  { ...splitReceipt, creatorReceived: 0, protocolReceived: 3000000 },
  { ...splitReceipt, appIsCreator: false }
)

pure def exactSplitVerified(receipt: FeeReceipt): bool =
  receipt.tableFee > 0 and receipt.appIsCreator and
  receipt.creatorReceived * 100 == receipt.tableFee * 69 and
  receipt.protocolReceived * 100 == receipt.tableFee * 31

pure def lawVerifiedSplitCreditsAppCreator(receipt: FeeReceipt): bool =
  exactSplitVerified(receipt) implies receipt.appIsCreator
```

## Story: Share the contents

> As a workspace creator, I want to share a link viewers can open without a wallet, and invite a collaborator who can add archives.

### Anyone can read archive references and the table enforces who can write

The collection stores Code-In inscription signatures and references existing archives. Opening a reference uses the normal archive lookup. The creator and invited editor are the table's writers. The browser shows the selected archive by name, checks the latest links immediately before requesting a write, and offers a workspace refresh if confirmation is uncertain. The browser exercises public reading, adding an entry, and reopening the same collection.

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
