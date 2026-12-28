import { HDNodeWallet, Mnemonic, keccak256, AbiCoder, SigningKey } from "ethers";
import { buildChunk, getSize, getLeafIndex, heightAt, getChildren } from "mmr-js";

const MNEMONIC = "baby mass dust captain baby mass dust captain baby mass dust casino";
const LANE = "m/44'/60'/23571113'/0";
const PART = 2048;
const recipe = (a) => keccak256(AbiCoder.defaultAbiCoder().encode(["address"], [a]));

const xpub = HDNodeWallet.fromPhrase(MNEMONIC, undefined, LANE).neuter().extendedKey;
const parent = HDNodeWallet.fromExtendedKey(xpub).deriveChild(0);

// climb inside the part in LOCAL positions (unshifted), then map to hashes.
function localPath(c, leafOrdinal) {
  const sibs = [];
  let cursor = getLeafIndex(BigInt(leafOrdinal)); // local leaf position
  const top = BigInt(2 * PART - 1);
  while (cursor !== top) {
    const h = heightAt(cursor);
    const p = heightAt(cursor + 1n) === h + 1 ? cursor + 1n : cursor + (1n << BigInt(h));
    const [l, r] = getChildren(p);
    sibs.push(c.hashes.get(l === cursor ? r : l));
    cursor = p;
  }
  return sibs;
}

for (const partIndex of [0, 1, 3, 1023]) {
  const start = partIndex * PART;
  const leaves = new Array(PART);
  for (let i = 0; i < PART; i++) leaves[i] = recipe(parent.deriveChild(start + i).address);
  const c = buildChunk(leaves, getSize(BigInt(start)));
  const sibs = localPath(c, 1);
  console.log("part", partIndex, "summit", c.peaks[0].slice(0,12), "sibs", sibs.length, "defined", sibs.every(Boolean));
}
