// bench-worker.js — folds one aligned leaf range into its summit hash.
//
// The derivation contract (same as the plugin's chunk-worker.js): the worker
// is sent DERIVATION WORK, not derived leaves -- { xpub, startIdx, endIdx,
// subSize }. It derives each leaf locally from the lane stem xpub, applies
// the address recipe keccak256(abi.encode(address)), folds in sub-chunks of
// `subSize` (power of two), merges sub-mountains pairwise locally, and
// answers with ONE 32-byte summit hash. No leaf array crosses the wire.
//
// In:  { id, xpub, startIdx, endIdx, subSize, wantPath? }
// Out: { id, ok: true, summitHash, width, hashes? } | { id, ok: false, error }
// proof mode (wantPath = leaf ordinal inside the range, 1-based): the worker
// also answers the folded part's local node hashes (positions -> hash), the
// map the page climbs for the sibling path.~
import { HDNodeWallet, keccak256, AbiCoder } from "ethers";
import { buildChunk, mergeState, getSize, decompose, getPeakIndexes } from "mmr-js";

const recipe = (addr) => keccak256(AbiCoder.defaultAbiCoder().encode(["address"], [addr]));

self.onmessage = (ev) => {
  const { id, xpub, startIdx, endIdx, subSize, wantPath } = ev.data || {};
  try {
    const answer = foldRange({ xpub, startIdx, endIdx, subSize, wantPath });
    self.postMessage({ id, ok: true, ...answer });
  } catch (e) {
    self.postMessage({ id, ok: false, error: e?.message || String(e) });
  }
};

function foldRange({ xpub, startIdx, endIdx, subSize, wantPath }) {
  const count = Number(endIdx) - Number(startIdx);
  if (!Number.isFinite(count) || count <= 0) throw new Error("empty range");
  if ((subSize & (subSize - 1)) !== 0 || subSize < 1) throw new Error("subSize must be a power of two");

  const stem = HDNodeWallet.fromExtendedKey(xpub);
  const parent = stem.deriveChild(0);

  // sub-chunk plan: the range's binary decomposition, each part split into
  // equal subSize pieces (both powers of two -> perfect mountains).
  const pieces = [];
  for (const part of decompose(count)) {
    if (part <= subSize) pieces.push(part);
    else for (let p = 0; p < part; p += subSize) pieces.push(subSize);
  }

  let w = 0, peaks = [], localOff = 0;
  // proof mode: the whole part's node hashes, piece-local keyed by the
  // piece's OWN positions... the caller climbs in local positions of the
  // part (1..2*PART-1), so we key the merged map by part-local position.
  const allHashes = wantPath ? new Map() : null;
  let partLeafOff = 0;   // leaf offset of the piece within the part
  for (const piece of pieces) {
    const globalStart = Number(startIdx) + localOff;
    const leaves = new Array(piece);
    for (let j = 0; j < piece; j++) {
      leaves[j] = recipe(parent.deriveChild(globalStart + j).address);
    }
    const shift = getSize(BigInt(globalStart));
    const c = buildChunk(leaves, shift);
    if (wantPath) {
      // re-key the piece's hashes into part-local positions: a piece-local
      // position p maps to getSize(partLeafOff)+p in the part. The merge
      // nodes that connect the pieces (above the piece summits) do not come
      // from any buildChunk map; they are added when the merge runs below.
      const baseShift = getSize(BigInt(partLeafOff));
      for (const [k, v] of c.hashes) allHashes.set(k + baseShift, v);
    }
    partLeafOff += piece;
    if (w === 0) { w = piece; peaks = c.peaks; }
    else {
      const m = mergeState(w, peaks, c.peaks[0], piece, getSize(BigInt(Number(startIdx))));
      w = Number(m.newWidth); peaks = m.newPeaks;
      if (wantPath) {
        // the merge's output peaks are part-local positions: record them
        const idx = getPeakIndexes(w);
        for (let i = 0; i < idx.length; i++) allHashes.set(idx[i], peaks[i]);
      }
    }
    localOff += piece;
  }
  const summitHash = peaks[0];
  const out = { summitHash, width: w };
  if (wantPath) {
    const h = {};
    for (const [k, v] of allHashes) h[k.toString()] = v;
    out.hashes = h;
  }
  return out;
}
