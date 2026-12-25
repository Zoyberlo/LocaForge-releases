// Plugins in one file (roadmap D2, src/plugins/pack.mjs): install a .lfplugin the user picked or dropped onto the window
// (App.svelte), save one for passing on. The consent comes after, in Settings → Plugins: SettingsPage watches
// `pluginInstalled`, asks to approve the plugin just installed, like any plugin, and sets the store back to null — handled
// once (the store outlives the page: reopening Settings must not ask again). `hash` = the files installed: the approval
// is sent with it, so it covers exactly those (/api/plugins/consent answers 409 when other files are there by then).
import { writable } from "svelte/store";
import { postJson } from "./api.js";

export const pluginInstalled = writable(null);   // { id, version, replaced, hash, n } — a plugin installed from a file, not yet handled
let n = 0;

export const isPluginFile = (f) => /\.lfplugin$/i.test(f?.name || "");

export function toBase64(buf) {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Install a .lfplugin File → the server's answer ({ id, name, version, replaced, plugins }). */
export async function installPluginFile(file) {
  const r = await postJson("/api/plugins/install-file", { name: file.name, data: toBase64(await file.arrayBuffer()) });
  pluginInstalled.set({ id: r.id, version: r.version, replaced: r.replaced, hash: r.hash, n: ++n });
  return r;
}

/** Install a .lfplugin by its path — dropped on the desktop window, which hands the page paths (lib/drop.js). */
export async function installPluginPath(path) {
  const r = await postJson("/api/plugins/install-file", { path });
  pluginInstalled.set({ id: r.id, version: r.version, replaced: r.replaced, hash: r.hash, n: ++n });
  return r;
}
export const isPluginPath = (p) => /\.lfplugin$/i.test(String(p || ""));

/** Download plugin `id` as "<id>-<version>.lfplugin" → the file's name. */
export async function savePluginFile(id) {
  const res = await fetch(`/api/plugins/pack?id=${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "HTTP " + res.status);
  const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1] || `${id}.lfplugin`;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await res.blob());
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
  return name;
}
