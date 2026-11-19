# Archive

## Story: Recover the original torrent

> As a publisher, I want a seed to reconstruct the original file bytes and torrent identity from IQ history so a new peer can serve the same torrent.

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
