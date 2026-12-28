// build.mjs — bundle the page and the worker into docs/ (GitHub Pages serves it).
import * as esbuild from "esbuild";
import { mkdirSync, cpSync, writeFileSync } from "fs";

mkdirSync("docs", { recursive: true });

await esbuild.build({
  entryPoints: { "bench": "src/bench.js", "bench-worker": "src/bench-worker.js", "build": "src/build.js" },
  outdir: "docs",
  bundle: true,
  format: "esm",
  target: ["es2022"],
  minify: false,
  sourcemap: false,
  logLevel: "info",
});

cpSync("src/index.html", "docs/index.html");
cpSync("src/build.html", "docs/build.html");
console.log("built -> docs/ (index.html, bench.js, bench-worker.js)");
