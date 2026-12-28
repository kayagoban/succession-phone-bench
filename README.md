# succession-phone-bench

Measure the Succession schedule on a phone: how long the **genesis** step
takes at four-year width (2^21 = 2,097,152 leaves) and how long a **sign**
takes.

Open the page on the phone: **https://kayagoban.github.io/succession-phone-bench/**
(or any device — it is the same JavaScript). Tap **Run benchmark**.

## What it does

- **Genesis.** Derives the schedule's leaves from the lane stem xpub
  (`m/44'/60'/23571113'/0/`) and folds them into the MMR: 1,024 aligned
  2,048-leaf parts, folded in parallel workers (up to 8), summits merged
  into the root and peaks. Prints the total time and the leaves/s.
- **Sign.** Re-folds the leaf's part, climbs its sibling path to the part
  summit, computes `serialDigest(height, message)`, and signs it with
  ECDSA (the software device's operation). Prints the proof time, the
  ECDSA time, and the total.

No network: the stem xpub comes from a fixed test mnemonic
(`baby mass dust captain … casino` — public, encodes 0x11…11).

## Build / run locally

```sh
npm install
npm run build      # bundles src/ → docs/ (index.html, bench.js, bench-worker.js)
npm run serve      # http://localhost:8123/
```

`docs/` is what GitHub Pages serves.

## Notes

- The worker contract is the library's: derivation work, not leaves —
  `{ xpub, startIdx, endIdx, subSize }` in, one 32-byte summit out.
- The sign path re-folds one 2,048-leaf part from the xpub (the cost of a
  proof at four-year width when the record stores only the peaks); it does
  not read stored sub-summits.

Draft. CC0.
