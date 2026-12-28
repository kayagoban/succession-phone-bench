// bench.js — the page side of the phone benchmark.
//
// WIDTH = 2^21 = 2,097,152 leaves (four years at a 48 s window): one
// mountain. GENESIS derives every leaf from the lane stem xpub and folds
// the tree (workers fold aligned 2048-leaf parts; the page merges their
// summits). SIGN builds one window's proof from the stored sub-summits,
// computes the digest, and signs it.
import { HDNodeWallet, Mnemonic, keccak256, AbiCoder, SigningKey } from "ethers";
import {
  buildChunk, mergeState, getSize, peakBagging,
  heightAt, getLeafIndex, getChildren,
} from "mmr-js";

const MNEMONIC = "baby mass dust captain baby mass dust captain baby mass dust casino";
const LANE = "m/44'/60'/23571113'/0";
const WIDTH = 2 ** 21;
const PART = 2048;      // leaves per worker part
const SUB = 1024;       // sub-chunk inside a worker
const CAP = Math.min(8, navigator.hardwareConcurrency || 4);

const $ = (id) => document.getElementById(id);
const log = (m) => { const el = $("log"); el.textContent += m + "\n"; el.scrollTop = el.scrollHeight; };
const status = (s) => { $("status").textContent = s; };

const recipe = (addr) => keccak256(AbiCoder.defaultAbiCoder().encode(["address"], [addr]));

function stemXpub() {
  return HDNodeWallet.fromPhrase(MNEMONIC, undefined, LANE).neuter().extendedKey;
}

const workerUrl = new URL("bench-worker.js", document.baseURI).href;

function foldPart(job) {
  return new Promise((resolve, reject) => {
    const w = new Worker(workerUrl, { type: "module" });
    w.onmessage = (ev) => { w.terminate(); resolve(ev.data); };
    w.onerror = (e) => { w.terminate(); reject(new Error("worker: " + (e.message || e))); };
    w.postMessage(job);
  });
}

async function pool(jobs, cap, onDone) {
  const out = new Array(jobs.length);
  let next = 0;
  const run = async () => {
    while (next < jobs.length) {
      const i = next++;
      const r = await foldPart(jobs[i]);
      if (!r.ok) throw new Error(`part ${i}: ${r.error}`);
      out[i] = r;
      onDone?.(i, r);
    }
  };
  await Promise.all(Array.from({ length: Math.min(cap, jobs.length) }, run));
  return out;
}

// ---- GENESIS ----
async function genesis() {
  const xpub = stemXpub();
  log("stem xpub " + xpub.slice(0, 24) + "…   width " + WIDTH +
      " (2^" + Math.log2(WIDTH) + "), " + (WIDTH / PART) + " parts × " + PART +
      ", subSize " + SUB + ", pool " + CAP + " of " + navigator.hardwareConcurrency);
  status("genesis: folding…");

  const t0 = performance.now();
  const jobs = [];
  for (let off = 0; off < WIDTH; off += PART)
    jobs.push({ id: jobs.length, xpub, startIdx: off, endIdx: off + PART, subSize: SUB });

  let done = 0;
  const results = await pool(jobs, CAP, () => {
    done++;
    if (done % 64 === 0 || done === jobs.length) {
      const s = (performance.now() - t0) / 1000;
      status(`genesis: ${done}/${jobs.length} parts, ${s.toFixed(1)} s, ${(done * PART / s).toFixed(0)} leaves/s`);
    }
  });

  let w = 0, peaks = [];
  for (let k = 0; k < jobs.length; k++) {
    const part = PART;
    if (w === 0) { w = part; peaks = [results[k].summitHash]; }
    else { const m = mergeState(w, peaks, results[k].summitHash, part); w = Number(m.newWidth); peaks = m.newPeaks; }
  }
  const root = peakBagging(BigInt(w), peaks);
  const ms = performance.now() - t0;
  log(`GENESIS  ${(ms / 1000).toFixed(1)} s   root ${root.slice(0, 18)}…  peaks ${peaks.length}`);
  return { xpub, root, peaks, w, ms, subSummits: results.map((r, i) => ({ off: i * PART, part: PART, hash: r.summitHash })) };
}

// ---- SIGN: one window's proof, digest, ECDSA ----
async function sign(g) {
  const ordinal = 1;                 // window 0 (1-based leaf ordinal)
  const t0 = performance.now();
  log("sign: ordinal " + ordinal);

  // The proof: re-fold the leaf's PART (2048 leaves) from the xpub, climb
  // the leaf's sibling path inside it (local positions), and check the
  // part summit against the one genesis stored.
  const parent = HDNodeWallet.fromExtendedKey(g.xpub).deriveChild(0);
  const tP0 = performance.now();
  const leaves = new Array(PART);
  for (let i = 0; i < PART; i++) leaves[i] = recipe(parent.deriveChild(i).address);
  const c = buildChunk(leaves, getSize(0n));

  const sibs = [];
  let cursor = getLeafIndex(BigInt(ordinal));     // local leaf position
  const top = BigInt(2 * PART - 1);
  while (cursor !== top) {
    const h = heightAt(cursor);
    const p = heightAt(cursor + 1n) === h + 1 ? cursor + 1n : cursor + (1n << BigInt(h));
    const [l, r] = getChildren(p);
    sibs.push(c.hashes.get(l === cursor ? r : l));
    cursor = p;
  }
  const tP1 = performance.now();
  log(`sign: proof ${(tP1 - tP0).toFixed(0)} ms  (${sibs.length} siblings)  ` +
      `part summit matches genesis: ${c.peaks[0] === g.subSummits[0].hash}`);

  // the digest
  const heightArg = 1000000;
  const message = keccak256("0x68656c6c6f");
  const digest = keccak256(AbiCoder.defaultAbiCoder().encode(
    ["string", "uint64", "bytes32"], ["SerialSigner", heightArg, message]));

  // the signature — the device's whole job. The key comes from the seed
  // (the xpub node is neutered: it derives addresses, not secrets).
  const tS0 = performance.now();
  const seedNode = HDNodeWallet.fromPhrase(MNEMONIC, undefined, LANE).deriveChild(0).deriveChild(0);
  const sk = new SigningKey(seedNode.privateKey);
  const sig = sk.sign(digest);
  const tS1 = performance.now();
  log(`sign: ECDSA ${(tS1 - tS0).toFixed(1)} ms`);
  log(`SIGN  ${(tS1 - t0).toFixed(0)} ms total   sig ${sig.serialized.slice(0, 30)}…`);
}

$("run").addEventListener("click", async () => {
  $("run").disabled = true;
  $("log").textContent = "";
  try {
    const g = await genesis();
    await sign(g);
  } catch (e) {
    log("ERROR: " + (e?.message || e));
  }
  $("run").disabled = false;
});
