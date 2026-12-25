// The agent entry's way to the core (roadmap G): the same /api/* routes the window uses. A LocaForge that is running
// is used as it is, so one process writes the projects; when none runs, the route table is served here on a loopback
// port of its own for as long as the command lasts (what test/http.test.mjs does). A running app is never quit.
import http from "node:http";
import { probeTargets, readServerInfo, listenLoopback } from "../server/port.mjs";

const PROBE_MS = 700, BUSY_MS = 5000;

/** Is a LocaForge there, and does it know the agent routes? "ok" · "old" (a LocaForge from before them) · "none" ·
 *  "busy" (it took the connection but didn't answer in time: a window busy with long work — read as "none", it made a
 *  second writer of the same projects; inventory 31). */
async function probe(base, ms = PROBE_MS) {
  const ask = (p, init) => fetch(base + p, { ...init, signal: AbortSignal.timeout(ms) });
  const late = (e) => e?.name === "TimeoutError";
  try {
    const v = await (await ask("/api/version")).json();
    if (!v || typeof v.version !== "string") return "none";            // something else listens there
  } catch (e) { return late(e) ? "busy" : "none"; }
  try {
    const r = await ask("/api/agent/lines", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    return r.status === 400 && (await r.json())?.error === "appid required" ? "ok" : "old";
  } catch (e) { return late(e) ? "busy" : "old"; }
}

/** The route table served here, without a window, a watchdog or a line in logs/server.json. The MCP server (./mcp.mjs)
 *  keeps one for as long as it runs and uses it only while no LocaForge window answers. */
export async function own() {
  const [{ handleRequest }, { loadPlugins, setPluginLogger }] = await Promise.all([import("../server/routes.mjs"), import("../plugins/load.mjs")]);
  if (!process.env.LOCAFORGE_CLI_VERBOSE) setPluginLogger(() => {});   // "[plugins] … loaded" on every call is noise an agent pays for
  await loadPlugins();
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "cli", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);                        // never a port fetch() refuses (DEF-122)
  return { base: `http://127.0.0.1:${server.address().port}`, mode: "own",
    close: () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections?.(); }) };
}

/**
 * → { base, mode: "app" | "own", close() }. `LOCAFORGE_CLI_URL` = exactly this server (tests, a dev server);
 * `LOCAFORGE_CLI_OWN=1` = never look for a running app (tests). Otherwise the ports a second launch of the app would
 * try (`probeTargets`: `LOCAFORGE_PORT`, or the remembered port and the usual ones) — the first LocaForge that answers.
 * One that is older than the agent routes throws: two writers on one project would be worse than a clear message.
 */
export async function connect(env = process.env) {
  return (await findApp(env)) || own();
}

/** A LocaForge that is running (see `connect`) → its connection, or null when none answers. */
export async function findApp(env = process.env) {
  if (env.LOCAFORGE_CLI_URL) return { base: env.LOCAFORGE_CLI_URL.replace(/\/+$/, ""), mode: "app", close: async () => {} };
  if (env.LOCAFORGE_CLI_OWN) return null;
  for (const port of probeTargets({ envPort: env.LOCAFORGE_PORT, lastPort: readServerInfo()?.port })) {
    const base = `http://127.0.0.1:${port}`;
    let state = await probe(base);
    if (state === "busy") state = await probe(base, BUSY_MS);
    if (state === "busy") {
      const e = new Error(`LocaForge (or another program) on port ${port} took the connection but didn't answer. If LocaForge is busy, wait until it is done and run the command again.`);
      e.code = "APP_BUSY"; throw e;
    }
    if (state === "ok") return { base, mode: "app", close: async () => {} };
    if (state === "old") {
      const e = new Error("LocaForge is running, but it was started before this command existed. Close it (or restart it) and run the command again.");
      e.code = "APP_OLD"; throw e;
    }
  }
  return null;
}

/** A job's status says it is under way (a route's fallback for "no such job" has no `done`). */
export const running = (s) => !!s && s.done != null && !s.finished;

/** The API of a connection: get / post (JSON in, JSON out; a refusal throws with `status` and the server's `body`) and
 *  `job(path, {waitMs, onProgress, signal})` — a background job polled to its end (→ its status; a failed job throws).
 *  With `waitMs` it stops waiting after that long and throws `code: "RUNNING"` with the job's status (`job`): the job
 *  goes on in the core, and the same call later joins it (the MCP server: a chat app cuts a tool call after a minute or
 *  so). `onProgress(status)` sees every poll; `signal` stops the waiting, never the job. */
export function api(conn) {
  // A GET is read again once when the connection drops before any answer (DEF-273: a job that writes ~37 MB of zips
  // synchronously keeps the core's event loop past its keep-alive timeout, and the next poll goes out on a socket the
  // core is closing → ECONNRESET, "fetch failed"). Only a GET: a POST may have been done already.
  const send = (method, p, body) => fetch(conn.base + p, { method, ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const call = async (method, p, body) => {
    let r;
    try { r = await send(method, p, body); }
    catch (e) { if (method !== "GET" || e?.name === "AbortError") throw e; await new Promise((ok) => setTimeout(ok, 200)); r = await send(method, p, body); }
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    if (!r.ok) { const e = new Error(j?.error || `${method} ${p} → ${r.status}`); e.status = r.status; e.body = j; throw e; }
    if (j === null) throw new Error(`${method} ${p}: the answer is not JSON`);   // a raw TypeError in the caller before (inventory 31)
    return j;
  };
  return {
    get: (p) => call("GET", p),
    post: (p, body) => call("POST", p, body ?? {}),
    async job(p, { minutes = 60, waitMs, onProgress, signal } = {}) {
      const start = Date.now(), end = start + minutes * 60000;
      for (let wait = 150; Date.now() < end; wait = Math.min(wait + 100, 1000)) {
        const s = await call("GET", p);
        if (s.finished) { if (s.error) { const e = new Error(s.error); e.job = true; throw e; } return s; }
        onProgress?.(s);
        if (signal?.aborted || (waitMs != null && Date.now() - start >= waitMs)) {
          const e = new Error("still running"); e.code = "RUNNING"; e.job = s; throw e;
        }
        await new Promise((ok) => setTimeout(ok, wait));
      }
      throw new Error("the job did not finish in time: " + p);
    },
  };
}
