# Shared archive workspaces

## Story: Create a shared archive workspace

> As a workspace creator, I want to open a public collection under the Forever Seed database root and see its table fee before signing.

### The approved quote must still match the app root and its live fee

Forever Seed checks the configured database root owner and reads its table fee before showing a quote. It checks both again before constructing the table transaction. The user's wallet pays the table fee, account funding, and network fees. The model observes the configured root, its on-chain owner, the approved quote, and the live fee.

The browser validates the name and collaborator address before quoting the fee. After wallet approval and the final fee check, it saves the pending workspace ID in the current tab before submitting the transaction. The workspace view retains that receipt across reloads or readback failure so the user can check the existing workspace. Transaction submission, confirmation and subsequent reads are independent observations from Surfpool or the configured Solana RPC.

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
