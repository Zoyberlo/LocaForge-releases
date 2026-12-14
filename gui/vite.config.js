import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

// The API server's port is not fixed (Windows may reserve 8731; serve.mjs then binds another one and
// records it in logs/server.json) — so proxy to wherever the running serve.mjs actually is: an explicit
// LOCAFORGE_PORT first (a pinned server is not recorded in logs/server.json), else the recorded port.
// Start serve.mjs BEFORE `npm run dev`: this is read once, when Vite starts.
function apiPort() {
  const env = Number(process.env.LOCAFORGE_PORT);
  if (Number.isInteger(env) && env > 0) return env;
  try {
    const port = JSON.parse(fs.readFileSync(new URL("../logs/server.json", import.meta.url), "utf8")).port;
    if (Number.isInteger(port)) return port;
  } catch { /* no server.json yet — fall back to the default */ }
  return 8731;
}

// What the build takes from node_modules into gui/dist — the app and the spelling worker (bundled apart) both add to one
// list, written as gui/dist/bundled-packages.json when the build ends. scripts/notices.mjs prints their licences into the
// portable build's THIRD-PARTY-NOTICES.txt (LocaForge is GPL-3.0-or-later; what it carries keeps its own licence).
const bundled = new Set();
const collect = () => ({
  name: "locaforge-bundled-packages",
  generateBundle(_, bundle) {
    for (const out of Object.values(bundle)) {
      const ids = [...Object.keys(out.modules || {}), ...(out.originalFileNames || [])];
      for (const id of ids) {
        const all = [...id.replace(/\\/g, "/").matchAll(/\/node_modules\/((?:@[^/]+\/)?[^/?]+)/g)];
        if (all.length) bundled.add(all[all.length - 1][1]);        // the innermost package (a nested node_modules)
      }
    }
  },
});
function writeBundled() {
  let outDir = "dist";
  return {
    name: "locaforge-bundled-packages-write", apply: "build",
    configResolved(c) { outDir = path.resolve(c.root, c.build.outDir); },
    closeBundle() { fs.writeFileSync(path.join(outDir, "bundled-packages.json"), JSON.stringify([...bundled].sort(), null, 1) + "\n"); },
  };
}

// Builds the SPA into gui/dist (served by serve.mjs in production).
// `npm run dev` runs Vite's dev server and proxies /api to a running serve.mjs.
export default defineConfig({
  plugins: [svelte(), collect(), writeBundled()],
  base: "./",
  // one local SPA served from disk: no network round-trips a split would save, so the size warning starts higher
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 800 },
  // the spelling worker's Hunspell finds its .wasm by new URL(…, import.meta.url) — dev pre-bundling would break that
  optimizeDeps: { exclude: ["hunspell-wasm"] },
  worker: { format: "es", plugins: () => [collect()] },
  // "@core/…" = the app's own src/ — pure modules the server and the editor share (src/qa/checks.mjs)
  resolve: { alias: { "@core": fileURLToPath(new URL("../src", import.meta.url)) } },
  server: { port: 5173, proxy: { "/api": `http://127.0.0.1:${apiPort()}` }, fs: { allow: [".."] } },
});
