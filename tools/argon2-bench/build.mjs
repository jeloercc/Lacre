// Bundles the benchmark page into out/ (git-ignored): bench.js from src/bench.js with esbuild, plus the
// static HTML and CSS. Nothing here touches web/.
import { copyFileSync, mkdirSync } from "node:fs";
import { build } from "esbuild";

mkdirSync("out", { recursive: true });
await build({ entryPoints: ["src/bench.js"], bundle: true, format: "iife", minify: true, target: "es2020", outfile: "out/bench.js" });
for (const file of ["index.html", "bench.css"]) copyFileSync(`src/${file}`, `out/${file}`);
console.log("Built out/index.html, out/bench.js, out/bench.css");
