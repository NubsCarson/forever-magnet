import assert from "node:assert/strict";
import { test } from "node:test";
import { MAINNET_GENESIS } from "../app/mainnet-rpc.ts";
import type { BoardEntry } from "../app/catalog.ts";

process.env.VITE_FM_GENESIS_HASH = MAINNET_GENESIS;
delete process.env.VITE_FM_GATEWAY_URL;

const { mergeBoardEntry } = await import("../app/catalog.ts");

function makeEntry(overrides: {
  signature: string;
  name: string;
  sha256?: string;
  infoHash?: string;
  sourceSig?: string;
  at?: number | null;
}): BoardEntry {
  return {
    signature: overrides.signature,
    name: overrides.name,
    mime: "application/octet-stream",
    bytes: 1024,
    sha256: overrides.sha256 ?? "a".repeat(64),
    blocks: 1,
    files: 1,
    infoHash: overrides.infoHash ?? "1".repeat(40),
    hasSeed: true,
    sourceSig: overrides.sourceSig ?? "2".repeat(88),
    category: "other",
    summary: undefined,
    at: overrides.at === undefined ? 1_700_000_000 : overrides.at,
  };
}

test("mergeBoardEntry deduplicates duplicate sha256 keeping newest when newest arrives first", () => {
  const sha = "411e0f945a5d57c63f33bcb5bfa4d5c2711d1ce28cb7635201ac0c311a7dfdf0";
  const infoHash = "863a40f1ceb0ba7c296ad89dede2aa5c9407ea8c";
  const newer = makeEntry({
    signature: "5d37E3F4YY3p1Vo6KzrpwQkwyNpfVXbCdpF37okGBPSMMfKTRDT71FfakyLPLKA24A4TGxyx8akNhvhP2YFhwmuW",
    name: "Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf",
    sha256: sha,
    infoHash,
    sourceSig: "3XMJhJnk" + "1".repeat(80),
    at: 1_797_000_000,
  });
  const older = makeEntry({
    signature: "4v6UsHn1663rLnv6iHfC35znt5MdzVNuY8rrVuyhMyc57JFYKi1Xb9fmw4QZFcw7LK8U1MA6FHsQ3Kg9Gci7V7t1",
    name: "Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf",
    sha256: sha,
    infoHash,
    sourceSig: "2dSTQLHr" + "1".repeat(80),
    at: 1_796_900_000,
  });

  let list: BoardEntry[] = [];
  list = mergeBoardEntry(list, newer);
  list = mergeBoardEntry(list, older);

  assert.equal(list.length, 1);
  assert.equal(list[0]?.signature, newer.signature);
  assert.equal(list[0]?.sourceSig, newer.sourceSig);
});

test("mergeBoardEntry deduplicates duplicate sha256 keeping newest when newest arrives second", () => {
  const sha = "411e0f945a5d57c63f33bcb5bfa4d5c2711d1ce28cb7635201ac0c311a7dfdf0";
  const older = makeEntry({
    signature: "4v6UsHn1663rLnv6iHfC35znt5MdzVNuY8rrVuyhMyc57JFYKi1Xb9fmw4QZFcw7LK8U1MA6FHsQ3Kg9Gci7V7t1",
    name: "Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf",
    sha256: sha,
    at: 1_796_900_000,
  });
  const newer = makeEntry({
    signature: "5d37E3F4YY3p1Vo6KzrpwQkwyNpfVXbCdpF37okGBPSMMfKTRDT71FfakyLPLKA24A4TGxyx8akNhvhP2YFhwmuW",
    name: "Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf",
    sha256: sha,
    at: 1_797_000_000,
  });

  let list: BoardEntry[] = [];
  list = mergeBoardEntry(list, older);
  list = mergeBoardEntry(list, newer);

  assert.equal(list.length, 1);
  assert.equal(list[0]?.signature, newer.signature);
});

test("mergeBoardEntry falls back to infoHash when sha256 is empty", () => {
  const older = makeEntry({
    signature: "olderSig",
    name: "archive.iso",
    sha256: "",
    infoHash: "863a40f1ceb0ba7c296ad89dede2aa5c9407ea8c",
    at: 100,
  });
  const newer = makeEntry({
    signature: "newerSig",
    name: "archive.iso",
    sha256: "",
    infoHash: "863a40f1ceb0ba7c296ad89dede2aa5c9407ea8c",
    at: 200,
  });

  let list: BoardEntry[] = [];
  list = mergeBoardEntry(list, older);
  list = mergeBoardEntry(list, newer);

  assert.equal(list.length, 1);
  assert.equal(list[0]?.signature, "newerSig");
});

test("mergeBoardEntry preserves distinct files with different hashes", () => {
  const huihui = makeEntry({
    signature: "sig-huihui",
    name: "Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf",
    sha256: "1".repeat(64),
    infoHash: "1".repeat(40),
    at: 300,
  });
  const lfm2 = makeEntry({
    signature: "sig-lfm2",
    name: "LFM2-350M-Q4_K_M.gguf",
    sha256: "2".repeat(64),
    infoHash: "2".repeat(40),
    at: 200,
  });
  const temple = makeEntry({
    signature: "sig-temple",
    name: "TempleOS.ISO",
    sha256: "3".repeat(64),
    infoHash: "3".repeat(40),
    at: 100,
  });

  let list: BoardEntry[] = [];
  list = mergeBoardEntry(list, huihui);
  list = mergeBoardEntry(list, lfm2);
  list = mergeBoardEntry(list, temple);

  assert.equal(list.length, 3);
  assert.deepEqual(list.map((e) => e.signature), ["sig-huihui", "sig-lfm2", "sig-temple"]);
});

test("mergeBoardEntry keeps earlier-arrived entry on equal or null timestamps", () => {
  const sha = "c".repeat(64);
  const firstNull = makeEntry({ signature: "first-null", name: "model.gguf", sha256: sha, at: null });
  const secondNull = makeEntry({ signature: "second-null", name: "model.gguf", sha256: sha, at: null });
  const thirdTimed = makeEntry({ signature: "third-timed", name: "model.gguf", sha256: sha, at: 500 });

  let list: BoardEntry[] = [];
  list = mergeBoardEntry(list, firstNull);
  list = mergeBoardEntry(list, secondNull);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.signature, "first-null");

  list = mergeBoardEntry(list, thirdTimed);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.signature, "first-null");

  const firstEqual = makeEntry({ signature: "first-equal", name: "other.gguf", sha256: "d".repeat(64), at: 999 });
  const secondEqual = makeEntry({ signature: "second-equal", name: "other.gguf", sha256: "d".repeat(64), at: 999 });
  const thirdNull = makeEntry({ signature: "third-null", name: "other.gguf", sha256: "d".repeat(64), at: null });

  let equalList: BoardEntry[] = [];
  equalList = mergeBoardEntry(equalList, firstEqual);
  equalList = mergeBoardEntry(equalList, secondEqual);
  equalList = mergeBoardEntry(equalList, thirdNull);
  assert.equal(equalList.length, 1);
  assert.equal(equalList[0]?.signature, "first-equal");
});
