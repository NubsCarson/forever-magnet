# Forever Magnet local prototype

A sponsor funds one escrow per torrent campaign. The demo can serve a local
payload or use the gateway to seed an archived payload. It uses three separate
probe processes, each with its own key. Two valid signatures authorize one payout
for the current UTC day. Loading another torrent creates another escrow with
its own manifest and payout history.

This model describes one escrow account and the conditions for a probe to
sign. Public keys and digests are represented by integers. Solana verifies
Ed25519 signatures and supplies the UTC day. The probe supplies observations
from real Code-In readback and BitTorrent piece downloads. The model does not
implement those operations or prove their cryptography, the Rust program, or
continuous or complete torrent availability.

The prototype uses simulated SOL. The model assumes the controller's generated
recipient and probe keys. It specifies daily claims and leaves custody, refund,
and close behavior outside the scope of this local demonstration.

## Domain

### An escrow records one campaign, three probe keys, and its payout history

The report binding covers the program, campaign account, chain identifier,
manifest digest, and recipient. Spendable lamports exclude the rent reserve.

```quint
type Binding = { programKey: int, campaignKey: int, chainId: int, manifestDigest: int, recipientKey: int }
type ProbeKeys = { alphaKey: int, bravoKey: int, charlieKey: int }
type CampaignTerms = { binding: Binding, probeKeys: ProbeKeys, rewardLamports: int }
type Vault = { funded: bool, terms: CampaignTerms, clockDay: int, lastPaidDay: int, spendableLamports: int, paidLamports: int }

pure val emptyBinding: Binding = { programKey: 0, campaignKey: 0, chainId: 0, manifestDigest: 0, recipientKey: 0 }
pure val initial: Vault = {
  funded: false,
  terms: { binding: emptyBinding, probeKeys: { alphaKey: 0, bravoKey: 0, charlieKey: 0 }, rewardLamports: 0 },
  clockDay: 0, lastPaidDay: -1, spendableLamports: 0, paidLamports: 0
}
```

## Story: Fund a campaign

> As a sponsor, I want to bind a payout wallet and independent probe keys to
> the published campaign so each claim uses the configuration I funded.

### Registration fixes distinct probe keys and a positive reward

The live sponsor creates and signs for a new campaign account. The campaign
account cannot be its own payout wallet. The registration event does not
change the configuration of an existing campaign.

```quint
pure def distinctProbeKeys(registered: ProbeKeys): bool =
  registered.alphaKey != registered.bravoKey and registered.alphaKey != registered.charlieKey and
  registered.bravoKey != registered.charlieKey

pure def canFundCampaign(vault: Vault, terms: CampaignTerms, available: int): bool =
  not(vault.funded) and distinctProbeKeys(terms.probeKeys) and terms.rewardLamports > 0 and
  terms.binding.campaignKey != terms.binding.recipientKey and available >= 0

pure def fundCampaign(vault: Vault, terms: CampaignTerms, available: int): Vault =
  { ...vault, funded: true, terms: terms, spendableLamports: available }

pure def alwaysFundedTermsAreValid(vault: Vault): bool =
  vault.funded implies
    (distinctProbeKeys(vault.terms.probeKeys) and vault.terms.rewardLamports > 0 and
     vault.terms.binding.campaignKey != vault.terms.binding.recipientKey)

pure def stepFundedTermsStayFixed(before: Vault, after: Vault): bool =
  before.funded implies (after.funded and after.terms == before.terms)
```

## Story: Claim a day of seeding

> As a seeder, I want a payout when at least two registered probes agree that
> I served the campaign's torrent for the current UTC day.

### Settlement requires two verified registered keys for the same bound report

Each signature is verified for the same report. Its contents include the UTC
day, program, campaign account, chain identifier, manifest digest, and
recipient. A signature that verifies a different message does not count.

```quint
type Claim = {
  binding: Binding, utcDay: int, payoutKey: int,
  leftKey: int, rightKey: int, leftVerified: bool, rightVerified: bool
}

pure def isRegistered(registered: ProbeKeys, signerKey: int): bool =
  signerKey == registered.alphaKey or signerKey == registered.bravoKey or signerKey == registered.charlieKey

pure def authorizedClaim(terms: CampaignTerms, claim: Claim): bool =
  claim.binding == terms.binding and claim.payoutKey == terms.binding.recipientKey and
  claim.leftVerified and claim.rightVerified and claim.leftKey != claim.rightKey and
  isRegistered(terms.probeKeys, claim.leftKey) and isRegistered(terms.probeKeys, claim.rightKey)
```

### A claim uses the observed UTC day and cannot repay an earlier or already-paid day

A fresh clock observation may change the current day. An accepted claim
records its day as the latest paid day, keeping old payouts closed even if
the observed clock goes backwards.

```quint
pure def canObserveDay(vault: Vault, day: int): bool = day >= 0 and day != vault.clockDay

pure def observeDay(vault: Vault, day: int): Vault = { ...vault, clockDay: day }

pure def stepPaidDayIncreases(before: Vault, after: Vault): bool =
  after.lastPaidDay >= before.lastPaidDay and
  (after.paidLamports > before.paidLamports implies
   (after.lastPaidDay == before.clockDay and after.lastPaidDay > before.lastPaidDay))
```

### An accepted claim pays exactly one reward from spendable escrow funds

```quint
pure def canPayClaim(vault: Vault, claim: Claim): bool =
  vault.funded and authorizedClaim(vault.terms, claim) and
  claim.utcDay == vault.clockDay and claim.utcDay > vault.lastPaidDay and
  vault.spendableLamports >= vault.terms.rewardLamports

pure def payClaim(vault: Vault, claim: Claim): Vault = {
  ...vault, lastPaidDay: claim.utcDay,
  spendableLamports: vault.spendableLamports - vault.terms.rewardLamports,
  paidLamports: vault.paidLamports + vault.terms.rewardLamports
}

pure def alwaysBalancesAreNonnegative(vault: Vault): bool =
  vault.spendableLamports >= 0 and vault.paidLamports >= 0

pure def stepPayoutUsesOneReward(before: Vault, after: Vault): bool =
  after.paidLamports > before.paidLamports implies
    (before.funded and after.paidLamports == before.paidLamports + before.terms.rewardLamports and
     after.spendableLamports == before.spendableLamports - before.terms.rewardLamports)
```

### Valid reports can settle on multiple distinct days

The simulator tries authorized and unauthorized claims against an example
campaign, with matching and mismatched evidence.

```quint
pure val exampleBinding: Binding = { programKey: 1, campaignKey: 2, chainId: 3, manifestDigest: 4, recipientKey: 5 }
pure val exampleKeys: ProbeKeys = { alphaKey: 11, bravoKey: 12, charlieKey: 13 }
pure val exampleTerms: CampaignTerms = { binding: exampleBinding, probeKeys: exampleKeys, rewardLamports: 1 }
pure val exampleClaim: Claim = {
  binding: exampleBinding, utcDay: 0, payoutKey: 5,
  leftKey: 11, rightKey: 12, leftVerified: true, rightVerified: true
}

pure val termsValues = Set(exampleTerms)
  .union(Set({ ...exampleTerms, probeKeys: { ...exampleKeys, charlieKey: 11 } }))
pure val availableValues = Set(0, 1, 2, 3)
pure val dayValues = Set(0, 1, 2)
pure val claimValues = Set(exampleClaim)
  .union(Set({ ...exampleClaim, utcDay: 1, rightKey: 13 }))
  .union(Set({ ...exampleClaim, utcDay: 2 }))
  .union(Set({ ...exampleClaim, rightKey: 11 }))
  .union(Set({ ...exampleClaim, rightKey: 99 }))
  .union(Set({ ...exampleClaim, leftVerified: false }))
  .union(Set({ ...exampleClaim, payoutKey: 99 }))
  .union(Set({ ...exampleClaim, binding: { ...exampleBinding, campaignKey: 99 } }))
  .union(Set({ ...exampleClaim, binding: { ...exampleBinding, manifestDigest: 99 } }))

pure def sometimesPaidOnMultipleDays(vault: Vault): bool =
  vault.funded and vault.paidLamports >= 2 * vault.terms.rewardLamports
```

## Story: Verify a probe's sample

> As a probe operator, I want to sign only after the served pieces match the
> specific torrent published for the campaign.

### A gateway campaign binds an archive inscription to matching metainfo and a loopback peer

The controller requests details for the selected inscription and original
torrent metainfo from the gateway. The reply must identify the same inscription.
The v1 infohash and payload length parsed from the metainfo must match the
reported archive. The controller publishes the archive inscription and
the configured loopback BitTorrent endpoint in the campaign manifest, whose
digest the escrow binds. It asks the gateway to load that archive before each
claim. The model relies on the controller for parsing the metainfo and comparing
it with the gateway's response.

```quint
type GatewaySource = {
  requestedInscription: int, returnedInscription: int,
  archiveInfoHash: int, torrentInfoHash: int, archiveBytes: int, torrentBytes: int,
  isLoopback: bool, peerPort: int
}

pure val validGatewaySource: GatewaySource = {
  requestedInscription: 17, returnedInscription: 17,
  archiveInfoHash: 19, torrentInfoHash: 19, archiveBytes: 65536, torrentBytes: 65536,
  isLoopback: true, peerPort: 16889
}
pure val sourceValues = Set(
  validGatewaySource,
  { ...validGatewaySource, returnedInscription: 18 },
  { ...validGatewaySource, torrentInfoHash: 20 },
  { ...validGatewaySource, torrentBytes: 32768 },
  { ...validGatewaySource, isLoopback: false },
  { ...validGatewaySource, peerPort: 0 },
  { ...validGatewaySource, peerPort: 65536 }
)

pure def gatewaySourceIsVerified(source: GatewaySource): bool =
  source.requestedInscription == source.returnedInscription and
  source.archiveInfoHash == source.torrentInfoHash and source.archiveBytes == source.torrentBytes and source.isLoopback and
  source.peerPort > 0 and source.peerPort <= 65535

pure def lawWrongArchiveOrPeerRejects(source: GatewaySource): bool =
  (source.requestedInscription != source.returnedInscription or source.archiveInfoHash != source.torrentInfoHash or
   source.archiveBytes != source.torrentBytes or not(source.isLoopback) or
   source.peerPort <= 0 or source.peerPort > 65535) implies not(gatewaySourceIsVerified(source))
```

### A probe signs only for committed metadata and matching sampled pieces

The manifest bytes read from Code-In must match the escrow's SHA-256 digest.
The original torrent metainfo must match the manifest's SHA-256 digest and
BitTorrent v1 infohash. Each downloaded full piece in a nonempty sample must
match its hash in that metainfo. Probes also compare the escrow configuration
to the manifest and check the same UTC day before and after probing. They request
the pieces over BitTorrent from the peer endpoint in the manifest, using the
same checks for a local payload and a gateway-seeded archive.

```quint
type SampleEvidence = {
  escrowManifestDigest: int, observedManifestDigest: int,
  manifestTorrentDigest: int, observedTorrentDigest: int,
  manifestInfoHash: int, observedInfoHash: int,
  escrowTermsMatch: bool, sameUtcDay: bool, pieceCount: int, allPieceHashesMatch: bool
}

pure val validEvidence: SampleEvidence = {
  escrowManifestDigest: 7, observedManifestDigest: 7,
  manifestTorrentDigest: 11, observedTorrentDigest: 11,
  manifestInfoHash: 19, observedInfoHash: 19,
  escrowTermsMatch: true, sameUtcDay: true, pieceCount: 1, allPieceHashesMatch: true
}

pure val evidenceValues = Set(
  validEvidence,
  { ...validEvidence, observedManifestDigest: 8 },
  { ...validEvidence, observedTorrentDigest: 12 },
  { ...validEvidence, observedInfoHash: 20 },
  { ...validEvidence, escrowTermsMatch: false },
  { ...validEvidence, sameUtcDay: false },
  { ...validEvidence, pieceCount: 0 },
  { ...validEvidence, allPieceHashesMatch: false }
)

pure def sampleMatchesCommitment(evidence: SampleEvidence): bool =
  evidence.escrowManifestDigest == evidence.observedManifestDigest and
  evidence.manifestTorrentDigest == evidence.observedTorrentDigest and
  evidence.manifestInfoHash == evidence.observedInfoHash and
  evidence.escrowTermsMatch and evidence.sameUtcDay and
  evidence.pieceCount > 0 and evidence.allPieceHashesMatch

pure def lawEmptyOrInvalidSampleDoesNotPass(evidence: SampleEvidence): bool =
  (evidence.pieceCount <= 0 or not(evidence.allPieceHashesMatch)) implies not(sampleMatchesCommitment(evidence))
```

Code-In stores the campaign manifest. It can carry small metainfo inline and
commits larger metainfo by digest. In a gateway campaign, the archive's bytes
come from Code-In history. A signed report covers the pieces sampled over
BitTorrent during that probe request.
