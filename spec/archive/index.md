# Archive

## Story: Recover the original torrent

> As a publisher, I want a seed to reconstruct the original file bytes and torrent identity from IQ history so a new peer can serve the same torrent.

### A storage block must match its declared length and both digests

The gateway decompresses a stored block and verifies it before serving its bytes. Cryptography and decoded length come from the reader. This rule models how the reader combines those results.

```quint
type BlockCheck = { expectedLength: int, decodedLength: int, sha1Matches: bool, sha256Matches: bool }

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

pure def infoIsVerified(info: InfoCheck): bool =
  info.hashMatches and info.metadataLength > 0 and info.payloadLength > 0 and
  info.payloadLength == info.archivedPayloadLength

pure def lawChangedInfoRejects(info: InfoCheck): bool =
  not(info.hashMatches) implies not(infoIsVerified(info))
```
