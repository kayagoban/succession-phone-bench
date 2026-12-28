// Full sign path exactly as bench.js runs it, at width 2^21's part 0.
import { HDNodeWallet, Mnemonic, keccak256, AbiCoder, SigningKey } from "ethers";
import { buildChunk, getSize, getLeafIndex, heightAt, getChildren } from "mmr-js";
const MNEMONIC = "baby mass dust captain baby mass dust captain baby mass dust casino";
const LANE = "m/44'/60'/23571113'/0";
const PART = 2048;
const recipe = (a) => keccak256(AbiCoder.defaultAbiCoder().encode(["address"], [a]));
const xpub = HDNodeWallet.fromPhrase(MNEMONIC, undefined, LANE).neuter().extendedKey;
const parent = HDNodeWallet.fromExtendedKey(xpub).deriveChild(0);
const t0 = performance.now();
const leaves = new Array(PART);
for (let i = 0; i < PART; i++) leaves[i] = recipe(parent.deriveChild(i).address);
const c = buildChunk(leaves, getSize(0n));
const sibs = [];
let cursor = getLeafIndex(1n);
const top = BigInt(2 * PART - 1);
while (cursor !== top) {
  const h = heightAt(cursor);
  const p = heightAt(cursor + 1n) === h + 1 ? cursor + 1n : cursor + (1n << BigInt(h));
  const [l, r] = getChildren(p);
  sibs.push(c.hashes.get(l === cursor ? r : l));
  cursor = p;
}
const t1 = performance.now();
console.log(`sign path ${ (t1-t0).toFixed(0) } ms, sibs ${sibs.length}, all defined ${sibs.every(Boolean)}, summit ${c.peaks[0].slice(0,12)}`);
const sk = new SigningKey(HDNodeWallet.fromPhrase(MNEMONIC, undefined, LANE).deriveChild(0).deriveChild(0).privateKey);
const digest = keccak256(AbiCoder.defaultAbiCoder().encode(["string","uint64","bytes32"],["SerialSigner",1000000,keccak256("0x68656c6c6f")]));
const t2 = performance.now();
const sig = sk.sign(digest);
console.log(`ECDSA ${(performance.now()-t2).toFixed(1)} ms  sig ${sig.serialized.slice(0,30)}...`);
