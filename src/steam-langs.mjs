// Steam store "supported languages" for a game (NETWORK — kept out of the offline detect/ layer).
// Uses the public store appdetails API. This is the STORE-declared official localization list, so it:
//  - works even when we can't read the game files (encrypted Unreal IoStore, runtime-loaded Unity),
//  - is authoritative for official languages,
//  - but does NOT reflect community mods (e.g. a fan Ukrainian pack) — that's what file DETECTION adds.
// We show both. (SteamDB has no public API + scraping is against its ToS, so we use the official API.)

// Steam language names → BCP-47-ish codes. Region variants use " - " ("Spanish - Spain").
const NAME2CODE = new Map(Object.entries({
  "english": "en", "french": "fr", "italian": "it", "german": "de",
  "spanish - spain": "es", "spanish": "es", "spanish - latin america": "es-419", "latam spanish": "es-419",
  "japanese": "ja", "korean": "ko", "portuguese - brazil": "pt-BR", "portuguese - portugal": "pt-PT", "portuguese": "pt",
  "russian": "ru", "simplified chinese": "zh-Hans", "traditional chinese": "zh-Hant", "chinese": "zh",
  "turkish": "tr", "polish": "pl", "czech": "cs", "ukrainian": "uk", "dutch": "nl", "thai": "th",
  "vietnamese": "vi", "hungarian": "hu", "greek": "el", "danish": "da", "finnish": "fi", "swedish": "sv",
  "norwegian": "no", "romanian": "ro", "bulgarian": "bg", "arabic": "ar", "indonesian": "id", "hindi": "hi",
}));

/** Parse Steam's `supported_languages` HTML string → { names, locales, unknown, ukrainianPresent }. */
export function parseSupportedLanguages(raw) {
  const noNote = String(raw || "").replace(/<br\s*\/?>[\s\S]*$/i, "");   // drop "*languages with full audio…" note
  // a name as plain words: the entities a store text may carry (&nbsp; between "Spanish - Spain" read as unknown) and
  // any run of spaces — a no-break one too — as one space
  const plain = noNote.replace(/<[^>]+>/g, "").replace(/&nbsp;|&#160;|&#xa0;/gi, " ").replace(/&amp;/gi, "&");
  const names = plain.split(",").map((s) => s.replace(/\*/g, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const locales = [], unknown = [];
  for (const n of names) {
    const c = NAME2CODE.get(n.toLowerCase());
    if (c) { if (!locales.includes(c)) locales.push(c); } else if (n) unknown.push(n);
  }
  return { names, locales, unknown, ukrainianPresent: locales.some((c) => /^uk([-_]|$)/i.test(c)) };
}

/** Fetch supported languages for a Steam appid. Returns null on offline / no data (never throws). */
export async function fetchSteamLanguages(appid) {
  if (!appid) return null;
  try {
    const url = `https://store.steampowered.com/api/appdetails?appids=${encodeURIComponent(appid)}&filters=basic,supported_languages`;
    const ctl = AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined;
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: ctl });
    if (!res.ok) return null;
    const j = await res.json();
    const d = j && j[String(appid)];
    if (!d || !d.success || !d.data || !d.data.supported_languages) return null;
    return parseSupportedLanguages(d.data.supported_languages);
  } catch { return null; }
}
