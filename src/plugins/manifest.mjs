// Validate a plugin's manifest.json and derive the capability list shown on the consent screen. Plugins run
// with full privileges (trusted-local model), so capabilities are honest disclosure for the human approving
// the install — not an enforced sandbox. What the plugin itself does (code in `main`, Python tools, a game
// description…) is derived from it; the manifest's own `capabilities` can only add to that list, never take from it —
// a manifest with `main` that lists "game-files" alone must not make the consent say "no code". The id is
// path-critical (a folder beside plugins/state.json, the /api/x/<id>/ endpoint namespace): `validPluginId`, one rule
// wherever an id comes from, and it must match the folder name.

/** The one rule for a plugin's id (a manifest, a .lfplugin, + New plugin, the state): letters, digits, "-" and "_",
 *  starting with a letter or a digit, at most 64 — so never "state.json", ".", a Windows device name (con, nul, com1…)
 *  or node_modules (discovery skips that folder). */
export function validPluginId(id) {
  return typeof id === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id) && !/^(con|prn|aux|nul|com\d|lpt\d|node_modules)$/i.test(id);
}

/** A path the manifest names (`main`, a Python tool) stays inside the plugin's folder: relative ("./" allowed in front),
 *  "/" between folders, no "..", no backslash, no ":" (a drive, an NTFS stream) — the code that runs is the code in the
 *  folder the consent covers. */
/** A theme's or a language's name in `contributes` (it names themes/<n>.css, i18n/<n>.json). */
export const declarativeName = (n) => typeof n === "string" && /^[A-Za-z0-9][\w-]{0,63}$/.test(n);
export function insidePath(p) {
  if (typeof p !== "string") return false;
  const s = p.replace(/^(\.\/)+/, "");
  return !!s && !s.startsWith("/") && !/[\\:]/.test(s) && !s.split("/").some((x) => x === "" || x === "." || x === "..");
}

/** Derive capabilities from what the manifest contributes — the consent always shows these (validateManifest). */
export function deriveCapabilities(obj) {
  const c = (obj && typeof obj.contributes === "object" && obj.contributes) || {};
  const has = (k) => Array.isArray(c[k]) && c[k].length;
  const caps = new Set();
  if (obj?.main) { caps.add("server-js"); caps.add("filesystem"); }
  if (has("engineDetectors")) caps.add("engine-detection");
  if (has("extractors") || has("installers")) { caps.add("server-js"); caps.add("filesystem"); }
  if (has("translationProviders")) caps.add("network");
  if (has("endpoints")) caps.add("http-endpoint");
  if (has("pythonTools")) caps.add("python-exec");
  if (["themes", "messages", "toolbar", "sidebar", "settings", "toolPages"].some(has)) caps.add("ui");
  if (typeof c.game === "string" && c.game) caps.add("game-files");      // a game description (roadmap D1): no code
  if (!caps.size) caps.add("ui-only");
  return [...caps];
}

/** Validate a raw manifest object against the folder it lives in. Returns { ok, errors[], manifest }. */
export function validateManifest(raw, folderName) {
  const errors = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, errors: ["manifest is not an object"], manifest: null };
  const id = String(raw.id || "");
  if (!id) errors.push("missing id");
  else if (!validPluginId(id)) errors.push("id: letters, digits, - and _ only, starting with a letter or a digit (at most 64)");
  else if (folderName && id !== folderName) errors.push(`id "${id}" must equal the folder name "${folderName}"`);
  if (!raw.name) errors.push("missing name");
  if (!raw.version) errors.push("missing version");
  if (raw.main != null && raw.main !== "" && !insidePath(raw.main)) errors.push("main: a file inside the plugin's folder");

  const contributes = raw.contributes && typeof raw.contributes === "object" ? raw.contributes : {};
  for (const t of Array.isArray(contributes.pythonTools) ? contributes.pythonTools : []) {
    if (!insidePath(t)) errors.push(`pythonTools: ${JSON.stringify(t)} is not a file inside the plugin's py folder`);
  }
  // a theme's and a language's name become a file name (themes/<name>.css, i18n/<lang>.json): a name, never a path —
  // "../../../mt-keys" read the app's cloud keys into the bundle the page fetches (DEF-35)
  for (const kind of ["themes", "messages"]) {
    for (const n of Array.isArray(contributes[kind]) ? contributes[kind] : []) {
      if (!declarativeName(n)) errors.push(`${kind}: ${JSON.stringify(n)} is not a name (letters, digits, - and _)`);
    }
  }
  // the derived capabilities always show; the manifest's own list adds to them ("ui-only" only when nothing else is left).
  // One LocaForge has no words for is kept — the consent shows it as "Unknown permission: <name>" (inventory 6a #11):
  // dropping it would hide what the plugin's author disclosed. It must be a name, as a theme's is.
  const declared = Array.isArray(raw.capabilities) ? raw.capabilities.filter((c) => typeof c === "string" && c) : [];
  for (const c of declared) if (!declarativeName(c)) errors.push(`capabilities: ${JSON.stringify(c).slice(0, 80)} is not a name (letters, digits, - and _)`);
  let capabilities = [...new Set([...deriveCapabilities(raw), ...declared])];
  if (capabilities.length > 1) capabilities = capabilities.filter((c) => c !== "ui-only");
  const manifest = {
    id, name: String(raw.name || ""), version: String(raw.version || ""), apiVersion: Number(raw.apiVersion) || 1,
    author: String(raw.author || ""), description: String(raw.description || ""),
    main: raw.main || null, engines: Array.isArray(raw.engines) ? raw.engines : [],
    contributes, capabilities,
  };
  return { ok: errors.length === 0, errors, manifest: errors.length ? null : manifest };
}
