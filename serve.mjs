// serve.mjs — local static server for docs/ (optional; Pages serves it too).
import { createServer } from "http";
import { readFileSync, existsSync } from "fs";
import { extname, join } from "path";

const root = new URL("./docs/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };
createServer((req, res) => {
  const p = join(root, req.url === "/" ? "index.html" : req.url.split("?")[0]);
  if (!existsSync(p)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "content-type": types[extname(p)] || "application/octet-stream" });
  res.end(readFileSync(p));
}).listen(8123, () => console.log("http://localhost:8123/"));
