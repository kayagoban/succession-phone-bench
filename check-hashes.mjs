import { HDNodeWallet, Mnemonic, keccak256, AbiCoder } from "ethers";
import { buildChunk, mergeState, getSize, decompose, getPeakIndexes } from "mmr-js";
const MNEMONIC = "baby mass dust captain baby mass dust captain baby mass dust casino";
const LANE = "m/44'/60'/23571113'/0";
const recipe = (a) => keccak256(AbiCoder.defaultAbiCoder().encode(["address"], [a]));
const xpub = HDNodeWallet.fromPhrase(MNEMONIC, undefined, LANE).neuter().extendedKey;

const PART = 2048, SUB = 1024, start = 0;
const parent = HDNodeWallet.fromExtendedKey(xpub).deriveChild(0);
const leaves = new Array(PART);
for (let i = 0; i < PART; i++) leaves[i] = recipe(parent.deriveChild(start + i).address);
const whole = buildChunk(leaves, getSize(BigInt(start)));

const all = new Map(); let w = 0, peaks = [], partLeafOff = 0;
const pieces = [];
for (const part of decompose(PART)) { if (part <= SUB) pieces.push(part); else for (let p = 0; p < part; p += SUB) pieces.push(SUB); }
for (const piece of pieces) {
  const leavesP = leaves.slice(partLeafOff, partLeafOff + piece);
  const c = buildChunk(leavesP, getSize(BigInt(start + partLeafOff)));
  const base = getSize(BigInt(partLeafOff));
  for (const [k, v] of c.hashes) all.set(k + base, v);
  if (w === 0) { w = piece; peaks = c.peaks; }
  else {
    const m = mergeState(w, peaks, c.peaks[0], piece, getSize(BigInt(start)));
    w = Number(m.newWidth); peaks = m.newPeaks;
    const idx = getPeakIndexes(w);
    for (let i = 0; i < idx.length; i++) all.set(idx[i], peaks[i]);
  }
  partLeafOff += piece;
}
let mism = 0, missing = 0;
for (const [k, v] of whole.hashes) { const g = all.get(k); if (g === undefined) missing++; else if (g !== v) mism++; }
console.log("whole", whole.hashes.size, "piecewise", all.size, "missing", missing, "mismatch", mism);
console.log("summit whole", whole.peaks[0].slice(0,12), "top", all.get(2*PART-1)?.slice(0,12));
