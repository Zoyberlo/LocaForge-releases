// Port selection for the local server. The port is NOT fixed: Windows reserves whole port ranges for
// Hyper-V / WSL / Docker ("excluded port ranges", re-rolled at boot) and binding inside one fails with
// EACCES — a fixed 8731 meant the app simply did not start on such machines. So we try a short list of
// candidates, skip the ones the OS refuses or that stay busy, and finally let the OS pick a free port.
//
// The chosen port is remembered (logs/server.json) and tried FIRST next time, so the page's origin stays the
// same between launches (user preferences no longer depend on it — they live server-side, see prefs.mjs —
// but the browser's per-origin state, e.g. its cache and the localStorage mirror, does). The same file lets
// a second launch find the running instance, and lets dev tooling (gui/vite.config.js) find the port.
// An explicit LOCAFORGE_PORT PINS an instance (a test / dev server, or a port the user chose): it looks for a running
// instance only on that port, binds that port or else an OS-assigned one (never the user's usual ports), and is never
// remembered — a test server once took over the user's next launch through logs/server.json (decisions.md → "A pinned
// port is never remembered").
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { ROOT, writeFileAtomic } from "./util.mjs";

export const DEFAULT_PORT = 8731;
// Spread-out, deterministic fallbacks, so a machine that refuses 8731 still lands on the SAME port each
// launch. Any of them can be reserved too (reservations vary per machine and boot) — the OS-assigned port
// at the end of bindServer always works.
export const FALLBACK_PORTS = [18731, 28731, 38731, 48731];
export const SERVER_INFO = path.join(ROOT, "logs", "server.json");

const validPort = (p) => Number.isInteger(p) && p > 0 && p < 65536;

// The ports the WHATWG fetch standard blocks ("bad ports"): Node's fetch() refuses them ("fetch failed", cause "bad
// port") and so do Chromium and WebView2 (ERR_UNSAFE_PORT) — a server there is unreachable for the window, the agent
// command and the tests. Port 0 can land on one where the OS's dynamic range starts low: on the dev PC it starts at
// 1024 (`netsh int ipv4 show dynamicport tcp`), so 6000, 6665–6669, 10080… come up now and then (DEF-122). The list
// is Node 24's, checked port by port.
export const BAD_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513,
  514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049,
  3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
const usablePort = (p) => validPort(p) && !BAD_PORTS.has(p);

/** Ports to try, in order: the last port we bound, the default, the fallbacks — or, with an explicit LOCAFORGE_PORT,
 *  that port alone (`bindServer` then takes an OS-assigned one): a pinned server refused by the OS must not land on
 *  the remembered port or 8731, where the user's next launch looks (decisions.md → "A pinned port is never
 *  remembered"). */
export function portCandidates({ envPort, lastPort } = {}) {
  const pinned = pinnedPort(envPort);
  if (pinned) return [pinned];
  return [...new Set([lastPort, DEFAULT_PORT, ...FALLBACK_PORTS].filter(usablePort))];   // a remembered bad port: never again
}

/** The port an explicit LOCAFORGE_PORT pins, or null. */
export function pinnedPort(envPort) {
  const p = Number(envPort);
  return validPort(p) ? p : null;
}

/** Where a starting server looks for a running instance of itself (to reuse it, or to replace an older one): the
 *  pinned port alone — it must neither quit nor attach to the user's app on its usual port — else the remembered
 *  port, the default and the first fallback. */
export function probeTargets({ envPort, lastPort } = {}) {
  const pinned = pinnedPort(envPort);
  return pinned ? [pinned] : portCandidates({ lastPort }).slice(0, 3);
}

/** Last recorded server info `{ port, pid, version }` — or null (soft read: missing/corrupt → null). */
export function readServerInfo(file = SERVER_INFO) {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    return j && validPort(j.port) ? j : null;
  } catch { return null; }
}

/** Record the bound port for the next launch / other tools. Best-effort: never throws. */
export function writeServerInfo(info, file = SERVER_INFO) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, JSON.stringify({ ...info, at: new Date().toISOString() }, null, 2));
  } catch { /* read-only install dir etc. — the app still runs, it just won't remember the port */ }
}

/** One listen attempt → `{ ok: true, port }` or `{ ok: false, code, error }`. Leaves no listeners behind,
 *  so the same server can be retried on another port (Node allows listen() again after a failed one). */
function tryListen(server, port, host) {
  return new Promise((resolve) => {
    const onError = (error) => { server.off("listening", onListening); resolve({ ok: false, code: error.code, error }); };
    const onListening = () => { server.off("error", onError); resolve({ ok: true, port: server.address().port }); };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/**
 * Bind `server` on loopback. Tries each candidate in order; if the FIRST one is busy (EADDRINUSE) it is
 * reclaimed once via `reclaim(port)` — normally a wedged older instance of ours sitting on our own port.
 * Any other failure (EACCES/EPERM from a reserved range, still busy, …) moves on to the next candidate.
 * When all fail, the OS assigns a free port. Resolves to `{ port, skipped: [{ port, code }] }`.
 */
export async function bindServer(server, candidates, { host = "127.0.0.1", reclaim } = {}) {
  const skipped = [];
  const list = [...new Set((candidates || []).filter(validPort))];
  for (let i = 0; i < list.length; i++) {
    let r = await tryListen(server, list[i], host);
    if (!r.ok && r.code === "EADDRINUSE" && i === 0 && reclaim) {
      await reclaim(list[i]);
      r = await tryListen(server, list[i], host);
    }
    if (r.ok) return { port: r.port, skipped };
    skipped.push({ port: list[i], code: r.code });
  }
  const r = await tryListenFree(server, host);                // OS-assigned: never a reserved/busy port, nor a bad one
  if (r.ok) return { port: r.port, skipped };
  throw r.error;
}

/** Listen on a port the OS picks, never one of BAD_PORTS. A bad port the OS hands out is held by a placeholder (so it
 *  isn't handed out again at once) while another is picked; the placeholders close at the end. → tryListen's answer. */
async function tryListenFree(server, host) {
  const held = [];
  try {
    for (let i = 0; i < 32; i++) {
      const r = await tryListen(server, 0, host);
      if (!r.ok || !BAD_PORTS.has(r.port)) return r;
      await new Promise((ok) => server.close(() => ok()));
      const h = net.createServer();
      if ((await tryListen(h, r.port, host)).ok) held.push(h);
    }
    const error = new Error("the system offered only ports a browser refuses");
    return { ok: false, code: "EBADPORT", error };
  } finally {
    for (const h of held) h.close();
  }
}

/** A loopback server on a port the OS picks — one fetch() and the window can reach (the agent command's own server,
 *  the tests' servers). → the port. */
export async function listenLoopback(server, host = "127.0.0.1") {
  const r = await tryListenFree(server, host);
  if (!r.ok) throw r.error;
  return r.port;
}
