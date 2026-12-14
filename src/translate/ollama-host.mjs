// The local Ollama server address, in one place (imported by ollama / ollama-manage / glossary / review /
// genderfix). Kept dependency-free so it can't create an import cycle (ollama.mjs ↔ glossary.mjs both use it).
// OLLAMA_HOST as Ollama's own docs write it — "127.0.0.1:11435", "0.0.0.0:11434", ":11500", no scheme — made a URL fetch()
// refused: Ollama read as off while it ran, and a second one was started (inventory 36)
export function ollamaUrl(v) {
  let s = String(v ?? "").trim();
  if (!s) return "http://127.0.0.1:11434";
  // as Ollama reads it: no scheme → http and port 11434; a scheme given → that scheme's own port when none is written
  const bare = !/^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  if (bare) s = "http://" + (s.startsWith(":") ? "127.0.0.1" : "") + s;
  try {
    const u = new URL(s);
    if (u.hostname === "0.0.0.0" || u.hostname === "[::]") u.hostname = "127.0.0.1";
    if (bare && !u.port) u.port = "11434";
    return u.origin;
  } catch { return "http://127.0.0.1:11434"; }
}
export const HOST = ollamaUrl(process.env.OLLAMA_HOST);
