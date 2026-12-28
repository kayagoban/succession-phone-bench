// Headless check: the same maths the page runs, on a small width, plus a
// real 2^21 timing start (one part x N parts — we measure a 2048-leaf part).
import { HDNodeWallet, Mnemonic, keccak256, AbiCoder, SigningKey } from "ethers";
import { buildChunk, mergeState, getSize, peakBagging, decompose, heightAt, getLeafIndex, getChildren } from "mmr-js";

const MNEMONIC = "baby mass dust captain baby mass dust captain baby mass dust casino";
const LANE = "m/44'/60'/23571113'/0";
const recipe = (a) => keccak256(AbiCoder.defaultAbiCoder().encode(["address"], [a]));

const xpub = HDNodeWallet.fromPhrase(MNEMONIC, undefined, LANE).neuter().extendedKey;

function foldPart(xpub, startIdx, endIdx, subSize) {
  const parent = HDNodeWallet.fromExtendedKey(xpub).deriveChild(0);
  const count = endIdx - startIdx;
  const pieces = [];
  for (const part of decompose(count)) {
    if (part <= subSize) pieces.push(part);
    else for (let p = 0; p < part; p += subSize) pieces.push(subSize);
  }
  let w = 0, peaks = [], localOff = 0;
  for (const piece of pieces) {
    const gs = startIdx + localOff;
    const leaves = new Array(piece);
    for (let j = 0; j < piece; j++) leaves[j] = recipe(parent.deriveChild(gs + j).address);
    const c = buildChunk(leaves, getSize(BigInt(gs)));
    if (w === 0) { w = piece; peaks = c.peaks; }
    else { const m = mergeState(w, peaks, c.peaks[0], piece, getSize(BigInt(startIdx))); w = Number(m.newWidth); peaks = m.newPeaks; }
    localOff += piece;
  }
  return { summitHash: peaks[0], width: w };
}

// --- correctness: a 2^12-wide tree built from 2 parts of 2048 vs whole ---
const W = 4096, PART = 2048;
const parent = HDNodeWallet.fromExtendedKey(xpub).deriveChild(0);
const all = new Array(W);
for (let i = 0; i < W; i++) all[i] = recipe(parent.deriveChild(i).address);
const whole = buildChunk(all, 0n);
const a = foldPart(xpub, 0, PART, 1024);
const b = foldPart(xpub, PART, W, 1024);
const m = mergeState(PART, [a.summitHash], b.summitHash, PART);
console.log("two-part root == whole root:", m.newPeaks[0] === whole.peaks[0]);

// --- timing: one 2048-leaf part (what one worker does per job) ---
const t0 = performance.now();
const r = foldPart(xpub, 0, 2048, 1024);
const dt = performance.now() - t0;
console.log(`2048-leaf part: ${dt.toFixed(0)} ms  (${(2048 / (dt / 1000)).toFixed(0)} leaves/s single worker)`);
console.log(`extrapolated 2^21 on this machine, one core: ${(dt * 1024 / 1000).toFixed(0)} s`);
