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
import { buildSlice, pathInSlice, verifySlicePath, rollSlice, covers } from "mmr-js/cache";

const MNEMONIC = "baby mass dust captain baby mass dust captain baby mass dust casino";
const LANE = "m/44'/60'/23571113'/0";
// The four presets. A window is 48 s of blocks (~657,000 a year), so the
// horizon of a width is width*48s/31557600 — the labels are the real
// horizon. The plan's name for 2^21 is "the four-year width"; the
// arithmetic puts it at ~3.2 years. Power-of-two widths are one mountain.
const WIDTHS = [
  { id: "1mo", label: "1 month", width: 2 ** 16 },   // 65,536   -> 1.2 mo
  { id: "6mo", label: "0.5 yr", width: 2 ** 19 },   // 524,288   -> 0.8 yr
  { id: "1y",  label: "1 yr",   width: 2 ** 20 },   // 1,048,576 -> 1.6 yr
  { id: "2y",  label: "2 yr",   width: 2 ** 21 },   // 2,097,152 -> 3.2 yr  (the plan's "four-year width")
  { id: "4y",  label: "4 yr",   width: 2 ** 22 },   // 4,194,304 -> 6.4 yr
];
const PART = 2048;      // leaves per worker part
const SUB = 1024;       // sub-chunk inside a worker
const CAP = Math.max(1, navigator.hardwareConcurrency || 4);   // one worker per core
let WIDTH = WIDTHS[2].width;   // default: the 4-year width (2^21)

const $ = (id) => document.getElementById(id);
const log = (m) => { const el = $("log"); el.textContent += m + "\n"; el.scrollTop = el.scrollHeight; };
const status = (s) => { $("status").textContent = s; };
const progress = (done, total) => {
  const bar = $("bar");
  const pct = total > 0 ? Math.min(100, (100 * done) / total) : 0;
  bar.style.width = pct.toFixed(1) + "%";
  $("pct").textContent = pct.toFixed(0) + "%";
};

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
  progress(0, jobs.length);
  const results = await pool(jobs, CAP, () => {
    done++;
    progress(done, jobs.length);
    const s = (performance.now() - t0) / 1000;
    status(`genesis: ${done}/${jobs.length} parts, ${s.toFixed(1)} s, ${(done * PART / s).toFixed(0)} leaves/s`);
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
// ---- SIGN: one window's proof (SMP), digest, ECDSA ----
// The proof is built the same way genesis is: the leaf's part is folded by
// a worker (from the xpub, derivation work only), and the sibling path is
// climbed inside that part. Several windows are signed in sequence and
// each is timed; the last line is the headline number.
async function signBench(g) {
  const ORDINALS = [1, 2, 17, 1000, g.w - 1];   // window 0, 1, 16, 999, last
  const results = [];
  log(`SIGN  ${ORDINALS.length} windows (SMP: one worker per proof, pool ${CAP})`);
  for (const ordinal of ORDINALS) {
    const t0 = performance.now();
    progress(0, 1);

    // --- the proof: a worker folds the leaf's part; the page climbs ---
    const partIdx = Math.floor((ordinal - 1) / PART);
    const startIdx = partIdx * PART;
    const tP0 = performance.now();
    const sub = await foldPart({ id: 0, xpub: g.xpub, startIdx, endIdx: startIdx + PART, subSize: SUB, wantPath: 1 });
    if (!sub.ok) throw new Error("proof worker: " + sub.error);
    const local = ordinal - startIdx;                 // 1-based, inside the part
    const sibs = [];
    let cursor = getLeafIndex(BigInt(local));
    const top = BigInt(2 * PART - 1);
    while (cursor !== top) {
      const h = heightAt(cursor);
      const p = heightAt(cursor + 1n) === h + 1 ? cursor + 1n : cursor + (1n << BigInt(h));
      const [l, r] = getChildren(p);
      sibs.push(HashAt(sub, l === cursor ? r : l));
      cursor = p;
    }
    const tP1 = performance.now();
    const summitOk = sub.summitHash === g.subSummits[partIdx].hash;

    // --- the digest and the signature ---
    const heightArg = 1000000;
    const message = keccak256("0x68656c6c6f");
    const digest = keccak256(AbiCoder.defaultAbiCoder().encode(
      ["string", "uint64", "bytes32"], ["SerialSigner", heightArg, message]));
    const tS0 = performance.now();
    const seed = HDNodeWallet.fromPhrase(MNEMONIC, undefined, LANE).deriveChild(0).deriveChild(partIdx * PART + local - 1);
    const sk = new SigningKey(seed.privateKey);
    const sig = sk.sign(digest);
    const tS1 = performance.now();
    progress(1, 1);

    const total = tS1 - t0;
    results.push({ ordinal, proof: tP1 - tP0, ecdsa: tS1 - tS0, total });
    log(`  window ${ordinal}: proof ${(tP1 - tP0).toFixed(0)} ms  ` +
        `(${sibs.length} siblings, summit ${summitOk ? "ok" : "MISMATCH"})  ` +
        `ECDSA ${(tS1 - tS0).toFixed(1)} ms  total ${total.toFixed(0)} ms`);
  }
  const avg = results.reduce((a, r) => a + r.total, 0) / results.length;
  log(`SIGN  avg ${avg.toFixed(0)} ms  (min ${Math.min(...results.map(r => r.total)).toFixed(0)}, ` +
      `max ${Math.max(...results.map(r => r.total)).toFixed(0)})`);
}

// the worker answers with the summit only; the path needs node hashes, so
// the worker also returns the part's hashes map when asked to (proof mode).
// ---- SIGN (cached): the slice cache path ----
// The slice is built once for a window of ordinals (the parts it covers),
// then a sign is: pathInSlice (Map lookups + climb), verifySlicePath (the
// seal), digest, ECDSA. No leaf derivation on the sign path; the leafAt
// provider is used only to build the slice.
async function signBenchCached(g) {
  const ORDINALS = [1, 2, 17, 1000, g.w - 1];
  const results = [];
  // leaf provder from the lane xpub (the same recipe genesis uses)
  const parent = HDNodeWallet.fromExtendedKey(g.xpub).deriveChild(0);
  const leafAt = (ordinal) => recipe(parent.deriveChild(ordinal - 1).address);
  // build the slice for the parts the ordinals need — one at a time, the
  // way a rolling window does (a month of windows = its parts; here the 5
  // ordinals touch at most 5 parts).
  const needParts = [...new Set(ORDINALS.map(o => Math.floor((o - 1) / PART)))].sort((a, b) => a - b);
  const tB0 = performance.now();
  let slice = null;
  let built = 0;
  for (const pi of needParts) {
    const from = pi * PART + 1, to = (pi + 1) * PART;
    if (!slice) slice = buildSlice({ from, to, partSize: PART, leafAt, width: g.w, peaks: g.peaks });
    else slice = rollSlice(slice, { from: Math.min(slice.from, from), to: Math.max(slice.to, to), leafAt });
    built++;
  }
  const tB1 = performance.now();
  log(`SIGN-CACHED  slice: ${built} part(s) built in ${(tB1 - tB0).toFixed(0)} ms (parts ${needParts.join(",")})`);

  for (const ordinal of ORDINALS) {
    const t0 = performance.now();
    progress(0, 1);
    // path from the slice (no derivation, no hashing)
    const path = pathInSlice(slice, ordinal);
    const tP = performance.now();
    // seal
    const stored = g.peaks[0]; // width is a power of two -> one peak
    verifySlicePath(slice, ordinal, stored);
    const tV = performance.now();
    // digest + ECDSA
    const heightArg = 1000000;
    const message = keccak256("0x68656c6c6f");
    const digest = keccak256(AbiCoder.defaultAbiCoder().encode(
      ["string", "uint64", "bytes32"], ["SerialSigner", heightArg, message]));
    const seed = HDNodeWallet.fromPhrase(MNEMONIC, undefined, LANE).deriveChild(0).deriveChild(ordinal - 1);
    const sk = new SigningKey(seed.privateKey);
    const sig = sk.sign(digest);
    const t1 = performance.now();
    progress(1, 1);
    const total = t1 - t0;
    results.push({ ordinal, path: tP - t0, seal: tV - tP, ecdsa: t1 - tV, total });
    log(`  window ${ordinal}: path ${(tP - t0).toFixed(1)} ms  ` +
        `seal ${(tV - tP).toFixed(1)} ms  ECDSA ${(t1 - tV).toFixed(1)} ms  total ${total.toFixed(1)} ms`);
  }
  const avg = results.reduce((a, r) => a + r.total, 0) / results.length;
  log(`SIGN-CACHED  avg ${avg.toFixed(1)} ms  (min ${Math.min(...results.map(r => r.total)).toFixed(1)}, ` +
      `max ${Math.max(...results.map(r => r.total)).toFixed(1)})  -- slice build ${(tB1 - tB0).toFixed(0)} ms once`);
}

function HashAt(sub, pos) {
  if (!sub.hashes) throw new Error("worker returned no hashes (proof mode)");
  const v = sub.hashes[pos.toString()];
  if (!v) throw new Error("no hash at " + pos);
  return v;
}

// ---- selector ----
const sel = $("width");
for (const w of WIDTHS) {
  const opt = document.createElement("option");
  opt.value = w.id;
  const yrs = (w.width * 48 / 31557600);
  opt.textContent = `${w.label} target  —  ${w.width.toLocaleString()} leaves (2^${Math.log2(w.width)}), ${yrs < 1 ? (yrs*12).toFixed(0)+" mo" : yrs.toFixed(1)+" yr"} actual`;
  sel.appendChild(opt);
}
sel.value = "2y";
sel.addEventListener("change", () => {
  WIDTH = WIDTHS.find((w) => w.id === sel.value).width;
  $("widthdesc").textContent = `width ${WIDTH.toLocaleString()} = 2^${Math.log2(WIDTH)}; ${WIDTH / PART} parts × ${PART}; ` +
    `pool ${CAP} of ${navigator.hardwareConcurrency} workers`;
});
sel.dispatchEvent(new Event("change"));

$("run").addEventListener("click", async () => {
  WIDTH = WIDTHS.find((w) => w.id === sel.value).width;
  $("run").disabled = true;
  $("log").textContent = "";
  progress(0, 1);
  try {
    const g = await genesis();
    await signBench(g);
    await signBenchCached(g);
  } catch (e) {
    log("ERROR: " + (e?.message || e));
  }
  $("run").disabled = false;
});
