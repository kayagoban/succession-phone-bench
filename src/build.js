// build.js — the offload page: a PC folds a schedule and returns the record.
//
// The phone's genesis at a phone's speed is minutes. A PC does the same work
// with its cores and hands back the lean record { stemXpub, width, peaks,
// root, deployHeight, subSummits } — the exact artifact the wallet needs to
// anchor a slice and sign. The seed never enters this page: only the message
// lane's stem xpub (public derivation material), which can derive leaf
// addresses and nothing else.
//
// Nothing here is authoritative. The record is a computation; the wallet
// verifies it: peakBagging(width, peaks) === root locally, and after deploy
// the live serialRoot() === root. A tampered page or file fails both checks.
import { HDNodeWallet, Mnemonic, keccak256, AbiCoder } from "ethers";
import { peakBagging, mergeState } from "mmr-js";

const PART = 2048;
const SUB = 1024;
const CAP = Math.max(1, navigator.hardwareConcurrency || 4);

const WIDTHS = [
  { id: "1mo", label: "1 month",  width: 2 ** 16 },
  { id: "6mo", label: "6 months", width: 2 ** 19 },
  { id: "1y",  label: "~1 year",  width: 2 ** 20 },
  { id: "2y",  label: "~2 years", width: 2 ** 21 },
  { id: "4y",  label: "~4 years", width: 2 ** 22 },
];

const $ = (id) => document.getElementById(id);
const log = (m) => { const el = $("log"); el.textContent += m + "\n"; el.scrollTop = el.scrollHeight; };
const status = (s) => { $("status").textContent = s; };
const progress = (done, total) => {
  const pct = total > 0 ? Math.min(100, (100 * done) / total) : 0;
  $("bar").style.width = pct.toFixed(1) + "%";
  $("pct").textContent = pct.toFixed(0) + "%";
};

const recipe = (addr) => keccak256(AbiCoder.defaultAbiCoder().encode(["address"], [addr]));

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

async function build() {
  const xpub = $("xpub").value.trim();
  if (!/^(xpub|tpub)/.test(xpub)) throw new Error("stem xpub required (xpub…/tpub…)");
  const width = WIDTHS.find((w) => w.id === $("width").value).width;
  log(`stem xpub ${xpub.slice(0, 24)}…   width ${width} (2^${Math.log2(width)}), ${width / PART} parts × ${PART}, pool ${CAP}`);
  status("folding…");

  const t0 = performance.now();
  const jobs = [];
  for (let off = 0; off < width; off += PART)
    jobs.push({ id: jobs.length, xpub, startIdx: off, endIdx: off + PART, subSize: SUB });

  let done = 0;
  progress(0, jobs.length);
  const results = await pool(jobs, CAP, () => {
    done++;
    progress(done, jobs.length);
    const s = (performance.now() - t0) / 1000;
    status(`folding: ${done}/${jobs.length} parts, ${s.toFixed(1)} s, ${(done * PART / s).toFixed(0)} leaves/s`);
  });

  let w = 0, peaks = [];
  for (let k = 0; k < jobs.length; k++) {
    if (w === 0) { w = PART; peaks = [results[k].summitHash]; }
    else { const m = mergeState(w, peaks, results[k].summitHash, PART); w = Number(m.newWidth); peaks = m.newPeaks; }
  }
  const root = peakBagging(BigInt(w), peaks);
  const ms = performance.now() - t0;

  const record = {
    version: 1,
    kind: "lean",
    lane: "m/44'/60'/23571113'/0",
    stemXpub: xpub,
    width,
    peaks,
    root,
    deployHeight: null,                       // the wallet fills this at deploy
    subSummits: results.map((r, i) => ({ off: i * PART, part: PART, hash: r.summitHash })),
  };

  log(`BUILT ${(ms / 1000).toFixed(1)} s   root ${root.slice(0, 18)}…  peaks ${peaks.length}  sub-summits ${record.subSummits.length}`);
  status("done");
  $("record").textContent = JSON.stringify(record, null, 2);
  $("record").style.display = "block";
  window.__record = record;
}

async function generateTestXpub() {
  // a test stem: the fixed public mnemonic of the bench (0x11…11), lane 0
  const m = Mnemonic.fromEntropy("0x" + "11".repeat(16)).phrase;
  const x = HDNodeWallet.fromPhrase(m, undefined, "m/44'/60'/23571113'/0").neuter().extendedKey;
  $("xpub").value = x;
  log("test stem xpub generated (public test mnemonic — not a real wallet)");
}

$("fill").addEventListener("click", generateTestXpub);
$("run").addEventListener("click", async () => {
  $("run").disabled = true;
  $("log").textContent = "";
  $("record").style.display = "none";
  progress(0, 1);
  try { await build(); } catch (e) { log("ERROR: " + (e?.message || e)); status("error"); }
  $("run").disabled = false;
});

const sel = $("width");
for (const w of WIDTHS) {
  const o = document.createElement("option");
  o.value = w.id;
  o.textContent = `${w.label} — ${w.width.toLocaleString()} leaves (2^${Math.log2(w.width)})`;
  sel.appendChild(o);
}
sel.value = "1mo";
