// How XUnity.AutoTranslator finds a replacement picture (stage E). Read from its own code on disk — 5.6.x
// XUnity.AutoTranslator.Plugin.Core.dll, the IL of HashHelper.Compute, TextureTranslationInfo.SetupHashAndData /
// SetupKeyForNameWithFallback and TextureTranslationCache.RegisterImageFromStream — and its README's "Texture
// Translation" section (decisions.md → "Textures go in through XUnity…"):
//   - it loads every *.png (or .zip of them) under BepInEx/Translation/<lang>/Texture/, any sub-folder, any name;
//   - the file name's LAST "[…]" holds "<key>-<original>" (or one hash): the key says which texture it replaces, the
//     second hash is the dumped original's — a file whose own hash equals it is "unmodified" and NOT loaded;
//   - a hash = SHA-1 → upper-case hex → its first 10 characters; with TextureHashGenerationStrategy=FromImageName the
//     key = the hash of the texture's name (UTF-8, `Texture2D.name`; a texture without a name has no key), the lookup
//     ignores case.
// So the key comes from the name alone — no dump needed. Unless that name is listed in DuplicateTextureNames (then the
// key is the image data's hash, which only the game can give).
import crypto from "node:crypto";

/** XUnity's HashHelper.Compute: SHA-1, upper-case hex, the first 10 characters (5 bytes). */
export const xunityHash = (data) => crypto.createHash("sha1").update(data).digest("hex").slice(0, 10).toUpperCase();

/** The key of a texture by its name (FromImageName); null for a texture without one — XUnity can't replace it. */
export const xunityKey = (name) => (name ? xunityHash(Buffer.from(String(name), "utf8")) : null);

/** A name made safe for a file name: what XUnity cares about is only the brackets at the end, so brackets, path and
 *  reserved characters become "_", the length is kept short. */
export function safeFileName(name) {
  const s = String(name || "texture").replace(/[<>:"/\\|?*[\]\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").trim();
  // cut by UTF-16 unit: a lone high surrogate at the cut made a name that doesn't survive UTF-8 (inventory 29)
  return (s || "texture").slice(0, 80).replace(/[\ud800-\udbff]$/, "");
}

/** The file XUnity loads for the texture `name` whose ORIGINAL picture (our export) has the bytes `original`:
 *  "<name> [<key>-<hash of the original>].png" — an edited picture's own hash differs from the second one, so XUnity
 *  counts it as modified and loads it. */
export function xunityFileName(name, original) {
  const key = xunityKey(name);
  if (!key) return null;
  return `${safeFileName(name)} [${key}-${xunityHash(original)}].png`;
}

/** XUnity's own reading of a file in the Texture folder (TextureTranslationCache.RegisterImageFromStream):
 *  → { key, original } or null when it would say "Image not loaded (no hash / unknown hash)". */
export function parseXunityName(fileName) {
  const base = String(fileName).replace(/^.*[\\/]/, "");
  if (!/\.png$/i.test(base)) return null;                          // .png (and .zip archives of them) only
  const stem = base.replace(/\.[^.]*$/, "");
  const start = stem.lastIndexOf("["), end = stem.lastIndexOf("]");
  if (end <= -1 || start <= -1 || end <= start) return null;
  const parts = stem.slice(start + 1, end).split("-");
  if (parts.length === 1) return { key: parts[0], original: parts[0] };
  if (parts.length === 2) return { key: parts[0], original: parts[1] };
  return null;
}

/** Would XUnity load `bytes` saved as `fileName`, and for which key? → { key, loads } or null (not a texture file). */
export function xunityWouldLoad(fileName, bytes) {
  const p = parseXunityName(fileName);
  if (!p) return null;
  return { key: p.key, loads: p.original.toUpperCase() !== xunityHash(bytes) };
}

/** The [Texture] settings LocaForge writes into XUnity's config (tools/install_runtime.py `TEXTURE_KEYS` — the same):
 *  replacement on, scanned on scene load (a picture set in a prefab never passes XUnity's setters), keyed by name. */
export const TEXTURE_SETTINGS = {
  TextureDirectory: "Translation\\{Lang}\\Texture",
  EnableTextureTranslation: "True",
  EnableTextureScanOnSceneLoad: "True",
  EnableTextureDumping: "False",
  TextureHashGenerationStrategy: "FromImageName",
};
