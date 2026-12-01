# IQ Gateway chunked site files

## Story: Read a verified chunked file from a site

> As a site reader, I want one URL for a file stored across many Code-In objects, including HTTP byte ranges.

### A site entry commits to the file layout and every object

A site entry declares the total byte count, fixed chunk size, and a verified index reference. Each index object is a JSON array of up to 128 references. The byte count and chunk size determine the depth and expected length of each node. The gateway accepts only Code-In references and verifies each object's SHA-256 before using it. It reads only index nodes and chunks intersecting the requested bytes. Confirmed Code-In data, SHA-256, and HTTP request cancellation are external facts.

```quint
type ChunkCheck = { indexVerified: bool, chunkVerified: bool, exactLength: bool }
pure val chunkValues = Set(
  { indexVerified: true, chunkVerified: true, exactLength: true },
  { indexVerified: false, chunkVerified: true, exactLength: true },
  { indexVerified: true, chunkVerified: false, exactLength: true },
  { indexVerified: true, chunkVerified: true, exactLength: false }
)
pure def chunkReadable(chunk: ChunkCheck): bool =
  chunk.indexVerified and chunk.chunkVerified and chunk.exactLength
pure def lawChunkReadRequiresCommitments(chunk: ChunkCheck): bool =
  chunkReadable(chunk) implies (chunk.indexVerified and chunk.chunkVerified and chunk.exactLength)
```

### HTTP serves a bounded response

Single ranges up to 16 MiB are verified before the response and sent with their exact content length. Larger ranges and full files verify each chunk as they stream. The shared response budget reserves space while assembling or delivering buffered ranges. It releases reservations when the body drains, the client disconnects, or a read fails. Requests above the budget are retryable. Invalid ranges produce 416. HEAD sends the file headers without reading chunks. Independently addressed ordinary site files retain their existing behavior.

```quint
type RangeDelivery = { drained: bool, cancelled: bool, failed: bool }
pure val deliveryValues = Set(
  { drained: false, cancelled: false, failed: false },
  { drained: true, cancelled: false, failed: false },
  { drained: false, cancelled: true, failed: false },
  { drained: false, cancelled: false, failed: true }
)
pure def rangeBudgetHeld(delivery: RangeDelivery): bool =
  not(delivery.drained or delivery.cancelled or delivery.failed)
pure def lawUndrainedRangeKeepsBudget(delivery: RangeDelivery): bool =
  not(delivery.drained or delivery.cancelled or delivery.failed) implies rangeBudgetHeld(delivery)
pure def lawCompletedRangeReleasesBudget(delivery: RangeDelivery): bool =
  (delivery.drained or delivery.cancelled or delivery.failed) implies not(rangeBudgetHeld(delivery))
```

### Verified objects survive a gateway restart

Verified chunks and index objects are retained within a configurable cache budget. The gateway verifies objects from the shared data cache against the same SHA-256 commitments used for reads from Solana. A cache mismatch falls back to the original chain read.

```quint
type CachedObject = { inDiskCache: bool, sha256Matches: bool, chainReadMatches: bool }
pure val objValues = Set(
  { inDiskCache: true, sha256Matches: true, chainReadMatches: true },
  { inDiskCache: true, sha256Matches: false, chainReadMatches: true },
  { inDiskCache: true, sha256Matches: false, chainReadMatches: false },
  { inDiskCache: false, sha256Matches: false, chainReadMatches: true }
)
pure def servesFromCache(obj: CachedObject): bool = obj.inDiskCache and obj.sha256Matches
pure def resolvesVerifiedObject(obj: CachedObject): bool = servesFromCache(obj) or obj.chainReadMatches
pure def lawCacheMismatchFallsBackToChain(obj: CachedObject): bool =
  (obj.inDiskCache and not(obj.sha256Matches)) implies (not(servesFromCache(obj)) and (resolvesVerifiedObject(obj) == obj.chainReadMatches))
```
