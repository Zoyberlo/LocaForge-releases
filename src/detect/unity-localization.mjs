// Detect a Unity game's localization system: which system, which languages, where the text lives.
import { exists, isDir, listDir, readJson, readAllLatin1, matchAll, path } from "./util.mjs";

/** The game's .NET assemblies (Mono → Managed folder, IL2CPP → ScriptingAssemblies.json). */
function getAssemblies(dataDir, backend) {
  if (backend === "Mono") {
    return listDir(path.join(dataDir, "Managed")).filter((f) => f.endsWith(".dll"));
  }
  const j = readJson(path.join(dataDir, "ScriptingAssemblies.json"));
  if (j && Array.isArray(j.names)) return j.names;
  return [];
}

/** Find the Addressables catalog (StreamingAssets/aa/catalog.bin or .json). */
function findAddressablesCatalog(dataDir) {
  const aa = path.join(dataDir, "StreamingAssets", "aa");
  if (!isDir(aa)) return null;
  for (const f of ["catalog.bin", "catalog.json"]) {
    const p = path.join(aa, f);
    if (exists(p)) return { catalog: p, aaDir: aa };
  }
  return { catalog: null, aaDir: aa };
}

// ── filesystem language scan ── (adapted approach from GameStringer game_lang_scan.rs)
// Enumerate languages from per-language files/folders (StreamingAssets/Localization/English.json,
// lang/en.csv, tl/<lang>/ …) that the Addressables catalog never lists. No extraction needed.
const LOC_DIRS = new Set(["localization", "localisation", "locale", "locales", "lang", "langs", "language", "languages", "i18n", "l10n", "tl", "translation", "translations", "text", "strings"]);
const SKIP_DIRS = new Set(["aa", "standalonewindows64", "contentarchives", "entityscenes", "il2cpp_data", "mono", "monobleedingedge", "managed", "plugins", "bepinex", "node_modules"]);  // huge non-loc trees
// Maps (not plain objects) so asset names like "constructor"/"toString"/"valueOf" can't resolve to
// an inherited Object.prototype member (which is truthy and would poison the locale list).
const REGION = new Map(Object.entries({ "pt-br": "pt-BR", "pt_br": "pt-BR", "zh-hans": "zh-Hans", "zh_cn": "zh-Hans", "zh-cn": "zh-Hans", "zhcn": "zh-Hans", "zh-hant": "zh-Hant", "zh-tw": "zh-Hant", "zh_tw": "zh-Hant", "es-419": "es-419", "es-mx": "es-419", "en-us": "en", "en-gb": "en", "en_us": "en" }));
const NAME2CODE = new Map(Object.entries({
  english: "en", ukrainian: "uk", "українська": "uk", german: "de", deutsch: "de", french: "fr", francais: "fr", "français": "fr",
  spanish: "es", "español": "es", espanol: "es", latam: "es-419", italian: "it", italiano: "it", portuguese: "pt", "português": "pt", brazilian: "pt-BR",
  polish: "pl", polski: "pl", russian: "ru", "русский": "ru", japanese: "ja", "日本語": "ja", korean: "ko", koreana: "ko", "한국어": "ko",
  chinese: "zh", schinese: "zh-Hans", tchinese: "zh-Hant", "简体中文": "zh-Hans", "繁体中文": "zh-Hant", "繁體中文": "zh-Hant",
  turkish: "tr", "türkçe": "tr", turkce: "tr", dutch: "nl", nederlands: "nl", swedish: "sv", czech: "cs", "čeština": "cs", cestina: "cs",
  romanian: "ro", greek: "el", danish: "da", norwegian: "no", finnish: "fi", hungarian: "hu", magyar: "hu", thai: "th", vietnamese: "vi", arabic: "ar", catalan: "ca", hungary: "hu",
  jpn: "ja", eng: "en", deu: "de", ger: "de", fra: "fr", fre: "fr", spa: "es", ita: "it", por: "pt", pol: "pl", rus: "ru", ukr: "uk", kor: "ko", zho: "zh", tur: "tr", nld: "nl", swe: "sv", ces: "cs", cze: "cs", vie: "vi", tha: "th", ara: "ar",
}));
const CODES = new Set(["en", "uk", "de", "fr", "es", "it", "pt", "pl", "ru", "ja", "ko", "zh", "tr", "nl", "sv", "cs", "ro", "el", "da", "no", "fi", "hu", "th", "vi", "ar", "ca"]);
// Video and audio files name a language they are SPOKEN or shown in, not one the game's text has: Moonlighter's only hit
// was StreamingAssets/Videos/DigitalSun_Chinese.mp4, so its locales were ["zh"] — and with Steam's list not cached (the
// agent's extract, offline, a non-Steam copy) its whole I2 text came out Chinese. Their names are never read.
const MEDIA = /\.(mp4|webm|mkv|mov|avi|wmv|m4v|mpe?g|ogv|bk2|bik|usm|ogg|wav|mp3|flac|aac|m4a|opus|wma|bank|bnk|wem|pck|fsb|acb|awb|xwb|xsb)$/i;

// amb = bare 2–3 letter ASCII code (en, jpn) → only trustworthy inside a localization folder.
// Full words / native names / region variants (english, 日本語, pt-BR) → trusted anywhere as the WHOLE name; as one word
// of a longer name (`ui_english`) only inside a localization folder, in a folder's name or a file's that isn't art — `German_Shepherd.png`,
// `Greek_column.png` were locales (inventory 18 #10). A bare code inside a longer name counts only as its first or last
// word (`strings_en`, `en_ui`; not `Is_no_one`). whole = the name is the language.
function detectLang(base) {
  const b = String(base).toLowerCase();
  if (REGION.has(b)) return { code: REGION.get(b), amb: false, whole: true };
  if (NAME2CODE.has(b)) return { code: NAME2CODE.get(b), amb: /^[a-z]{2,3}$/.test(b), whole: true };
  const toks = b.split(/[-_.\s]+/).filter(Boolean);
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i], edge = i === 0 || i === toks.length - 1;
    if (REGION.has(tok)) return { code: REGION.get(tok), amb: false, whole: false };
    if (NAME2CODE.has(tok)) {
      const amb = /^[a-z]{2,3}$/.test(tok);
      if (!amb || edge) return { code: NAME2CODE.get(tok), amb, whole: false };
      continue;
    }
    if (tok.length === 2 && CODES.has(tok) && edge) return { code: tok, amb: true, whole: false };
  }
  return null;
}
// art, fonts and models: a word of a longer name in THEIR name is no language (`Ukrainian_Font.ttf`). Every other file and
// every folder keeps it — an allow-list of data extensions lost `Text_German.dat`, `Lang_Polish.mo`, `Dialogue_Spanish/` (review 8)
const ART = /\.(png|jpe?g|tga|psd|bmp|gif|webp|dds|ktx2?|exr|hdr|tiff?|svg|ico|ttf|otf|ttc|woff2?|fnt|fbx|obj|blend|dae|3ds|mat|prefab|anim|controller|shader|cginc|hlsl|mesh)$/i;

function scanFsLocales(dataDir) {
  if (!dataDir) return new Set();
  const found = new Set();
  let budget = 30000;
  function consider(name, inLoc, data = false) {
    const r = detectLang(name);
    if (r && (!r.amb || inLoc) && (r.whole || inLoc || data)) found.add(r.code);
  }
  function walk(dir, depth, inLoc) {
    if (depth > 4 || budget <= 0) return;
    let names; try { names = listDir(dir); } catch { return; }
    for (const name of names) {
      if (budget-- <= 0) return;
      const full = path.join(dir, name);
      if (isDir(full)) {
        const low = name.toLowerCase();
        if (SKIP_DIRS.has(low)) continue;               // don't descend into huge bundle/engine trees
        const isLocDir = LOC_DIRS.has(low);
        consider(name, inLoc || isLocDir, true);              // a folder holds its language's files
        walk(full, depth + 1, inLoc || isLocDir);
      } else if (!MEDIA.test(name)) {
        const dot = name.lastIndexOf(".");
        consider(dot > 0 ? name.slice(0, dot) : name, inLoc, !ART.test(name));
      }
    }
  }
  walk(path.dirname(dataDir), 0, false);   // start at the game root (covers _Data/StreamingAssets/…)
  return found;
}

export function detectLocalization(unity) {
  if (!unity || !unity.dataDir) {
    return { system: "Unknown", evidence: ["no Unity data"], locales: [], stringTables: [], storage: "Unknown" };
  }
  const { dataDir, scriptingBackend } = unity;
  const evidence = [];
  const asm = getAssemblies(dataDir, scriptingBackend);
  const has = (needle) => asm.some((a) => a.toLowerCase().includes(needle.toLowerCase()));

  // 1. Which localization system?
  // NOTE: `UnityEngine.LocalizationModule` is a BUILT-IN module present in many games — it is NOT the
  // com.unity.localization package. Only `Unity.Localization` indicates the actual package.
  let system = "Unknown/Custom";
  if (has("Unity.Localization")) {
    system = "Unity Localization (official package)";
    evidence.push("Unity.Localization.dll");
  } else if (has("I2Localization") || has("I2.Loc")) {
    system = "I2 Localization (asset)";
    evidence.push("I2Localization");
  } else if (has("TeamCherry.Localization")) {
    // Hollow Knight: Silksong — encrypted XML sheets in resources.assets, read by tools/extract_unity.py scan_teamcherry
    system = "Team Cherry Localization";
    evidence.push("TeamCherry.Localization.dll");
  }
  if (has("Unity.Addressables") || has("Addressables")) evidence.push("Addressables");
  if (has("TextMeshPro")) evidence.push("TextMeshPro (TMP)");

  // 2. Where the text lives + which languages/tables (for official Unity Localization in Addressables)
  let storage = "Unknown";
  let locales = [];
  let stringTables = [];
  let addressablesVersion = null;

  const aa = findAddressablesCatalog(dataDir);
  if (aa) {
    storage = "Addressables (bundles)";
    const settings = readJson(path.join(aa.aaDir, "settings.json"));
    if (settings) addressablesVersion = settings.m_AddressablesVersion || null;

    if (aa.catalog) {
      const blob = readAllLatin1(aa.catalog); // full read — analysis runs off the main thread (subprocess) + is cached
      // languages, two catalog conventions:
      //  (a) "Locale-en", "Locale-EN", "Locale-pt-BR", "Locale-es-419", ... (BCP-47 region = 2-4 letters or 3 digits)
      //  (b) "Locales/English (en).asset", "Locales/Portuguese (Brazil) (pt-BR).asset" — Locale asset paths
      //      (e.g. Planet of Lana). The greedy [^"]* skips an earlier "(Brazil) " so the LAST paren = the code.
      //  (a) takes 2 letters only: catalog.bin is binary, its code is followed by the next field's bytes, not a delimiter
      //  — a 3-letter or bounded match read "itR", "frv", "rui" (Haste, Windblown) and lost Morbid Metal's "EN"
      //  (measured on the 18 installed catalogs, 2026-12-04). So "Locale-fil" stays "fi"; (b) is closed by ")" and
      //  takes 3 letters ("(fil).asset").
      const dash = matchAll(blob, /Locale-([A-Za-z]{2}(?:-(?:[A-Za-z]{2,4}|[0-9]{3}))?)/g, 1);
      const asset = matchAll(blob, /Locales\/[^"]*\(([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)\)\.asset/g, 1);
      locales = [...new Set([...dash, ...asset])].sort();
      // string tables: BoscoStringTable etc. Found by scanning for "StringTable" and grabbing the
      // preceding identifier — O(n), NOT a regex (a greedy `[A-Za-z0-9]+StringTable` catastrophically
      // backtracks on long hash strings in catalogs, e.g. Luma Island took 51s).
      const isAlnum = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
      const tset = new Set();
      for (let i = blob.indexOf("StringTable"); i !== -1; i = blob.indexOf("StringTable", i + 11)) {
        let j = i;
        while (j > 0 && isAlnum(blob.charCodeAt(j - 1))) j--;
        if (i > j) tset.add(blob.slice(j, i + 11));
      }
      stringTables = [...tset].sort();
    }
  }

  // Union with a filesystem language scan (per-language files/folders the catalog never lists).
  try { locales = [...new Set([...locales, ...scanFsLocales(dataDir)])].sort(); } catch { /* ignore */ }

  locales = locales.filter((c) => typeof c === "string");                 // defensive: never let a non-string through
  const ukrainianPresent = locales.some((c) => /^uk(?:[-_]|$)|^ukrain|^українськ/i.test(String(c)));   // uk, uk-UA, "Ukrainian"

  return { system, evidence, storage, locales, stringTables, ukrainianPresent, addressablesVersion };
}
