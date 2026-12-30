// Copy only the precached public shell. Never publish the workspace or user backups.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
const worker = readFileSync("sw.js", "utf8");
const paths = JSON.parse(
  worker.match(/const APP_FILES = (\[[^;]+\]);/)[1].replace(/,\s*\]/, "]"),
);
const assets = paths.filter((p) => p !== "./").map((p) => p.slice(2));
assets.push(
  "js/vendor/LICENSE",
  "js/vendor/NOTICE",
  "js/vendor/fflate-LICENSE.txt",
);
const digest = createHash("sha256").update(worker);
mkdirSync("dist", { recursive: true });
const allowed = new Set([...assets, "sw.js", ".nojekyll"]);
for (const name of readdirSync("dist", {
  recursive: true,
  withFileTypes: true,
})) {
  const path = join(name.parentPath, name.name)
    .replaceAll("\\", "/")
    .replace(/^dist\//, "");
  if (name.isSymbolicLink() || (!name.isDirectory() && !allowed.has(path)))
    throw Error("Unexpected build output. Use an empty dist directory.");
}
for (const file of assets) {
  if (file.includes("..") || !/^([\w.-]+\/)*[\w.-]+$/.test(file))
    throw Error("Invalid public file name.");
  const data = readFileSync(file);
  digest.update(file).update(data);
  mkdirSync(join("dist", dirname(file)), { recursive: true });
  writeFileSync(join("dist", file), data);
}
const release = digest.digest("hex").slice(0, 16);
const cachePrefix = worker.match(/mymoney-shell-v\d+-/)?.[0];
if (!cachePrefix) throw Error("Missing service worker cache prefix.");
writeFileSync(
  "dist/sw.js",
  worker.replace(cachePrefix, cachePrefix + release + "-"),
);
writeFileSync("dist/.nojekyll", "");
console.log("Built MyMoney static release " + release + " in dist.");
