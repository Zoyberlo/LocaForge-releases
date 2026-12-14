#!/usr/bin/env python3
# Config-driven localization extractor (UnityPy), parallelized across asset files.
# Usage: python extract_unity.py "<_Data dir>" <source_locale> <out.json> [config.json]
# Auto strategies when no config; otherwise honour config `files` + `strategies`.
# See docs/EXTRACTION-CONFIG.md. Emits: PROGRESS <done> <total>  and  RESULT {json}
import sys, os, json, csv, io, re, fnmatch, collections, hashlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # find sibling unity_common.py (bundled/embeddable Python doesn't add the script dir)
from unity_common import (asset_files, field_names, textasset_text, is_lang, CODE2NAME, TypeTrees, bundle_uncompressed_size,
                          game_code, node_from_rows, script_class, dump_json, emit_result,
                          asset_units, load_unit, unit_name, unit_size, script_classes, generate_layouts, generator_api,
                          set_cab_index, bundle_cab_index, build_scenes, resolve_pptr, read_generated, read_embedded)
from raw_lang import is_source_language, label_lang, lang_base, guess_lang, pick_language, is_russian, russian_texts

BOM = chr(0xFEFF)

def _norm_uc_key(k):
    """Normalize a UnityCN AssetBundle decrypt key to what UnityPy wants (16 bytes). Accepts a 32-char hex
    string OR a 16-char ASCII key. Returns bytes/str, or None. UnityCN (the Chinese Unity fork) is the one
    Unity variant with a STANDARDIZED archive encryption — UnityPy.set_assetbundle_decrypt_key handles it."""
    if not k:
        return None
    k = str(k).strip()
    try:
        if len(k) == 32 and all(c in "0123456789abcdefABCDEF" for c in k):
            return bytes.fromhex(k)
    except Exception:
        pass
    return k   # UnityPy encodes a str to utf-8 (must be 16 bytes)

# Release builds strip type trees, so a MonoBehaviour's layout comes from the game's own code (unity_common). Every
# script class the build references (the MonoScripts in globalgamemanagers.assets) plus the loc systems we read
# natively is generated ONCE, in throwaway processes (an IL2CPP generator holds ~0.9 GB; a class that crashes the
# generator is skipped), and handed to every worker: ~1.4k text-capable classes / 4 MB for Nine Sols, 2–20 s.
# Classes with no string field come back as "no text" — workers skip their objects outright.
KNOWN_CLASSES = ("I2.Loc.LanguageSourceAsset", "I2.Loc.LanguageSource",
                 "PixelCrushers.DialogueSystem.Wrappers.DialogueDatabase", "PixelCrushers.DialogueSystem.DialogueDatabase",
                 "UnityEngine.Localization.Tables.StringTable",
                 "PixelCrushers.Wrappers.TextTable", "PixelCrushers.TextTable",
                 "TMPro.TextMeshProUGUI", "TMPro.TextMeshPro", "UnityEngine.UI.Text", "UILabel")  # static UI text (NGUI: UILabel)
_KNOWN = {}          # worker: class fullname → generated layout rows (text-capable classes)
_NOTEXT = set()      # worker: class fullnames whose layout has no string field
_WTREES = {}         # worker: data_dir → TypeTrees (custom configs only)
_PREFER_EN = [False] # worker: the source was the server's guess (--auto-source): the readers take English first

def precompute_layouts(data_dir, units):
    """({fullname: rows}, {no-text fullnames}, generator) for the game's script classes; ({}, set(), None) without game
    code. generator = {"code": "mono"|"il2cpp", "api": TypeTreeGeneratorAPI is installed, "from": "mono"|"il2cpp"|"dlls"|
    None (none could be made), "classes": n} — the result's `generator`: the server remembers an IL2CPP game whose bundled
    Cpp2IL failed although the API is there (src/server/cpp2il.mjs)."""
    code = game_code(data_dir)[0]
    if not code: return {}, set(), None
    api = generator_api()
    try:
        classes = {(None, c) for c in KNOWN_CLASSES} | script_classes(units, data_dir)
        lay, notext, info = generate_layouts(data_dir, classes)
    except Exception as e:
        sys.stderr.write(f"[extract] type-tree generator failed: {type(e).__name__}: {e}\n")
        return {}, set(), {"code": code, "api": api, "from": None, "classes": 0}
    sys.stderr.write(f"[extract] generated layouts ({info.get('source') or 'no generator'}): {len(lay)} text-capable, "
                     f"{len(notext)} without text, {info['failed']} failed"
                     f"{', crashed on ' + ', '.join(info['crashed']) if info['crashed'] else ''}\n")
    return lay, notext, {"code": code, "api": api, "from": info.get("source"), "classes": len(lay) + len(notext)}

def _init_worker(known, notext=(), cab_index=None, prefer_en=False):
    _KNOWN.clear(); _KNOWN.update(known or {}); _NOTEXT.clear(); _NOTEXT.update(notext or ())
    set_cab_index(cab_index); _PREFER_EN[0] = bool(prefer_en)

def _tree_has_text(obj):
    """An embedded type tree with a string field besides m_Name. (process_file caches the layout per serialized type.)"""
    def has(node, top):
        for c in getattr(node, "m_Children", None) or []:
            if c.m_Type == "string" and not (top and c.m_Name == "m_Name"): return True
            if has(c, False): return True
        return False
    try: return has(obj.serialized_type.node, True)
    except Exception: return True

def _mb_layout(obj, data_dir, any_class):
    """(field names, generated node or None, (assembly, class) or None, kind) of a MonoBehaviour. kind: "embedded" (its
    own type tree), "generated", "notext" (a layout without any string field: nothing to read or scan) or "none"
    (no layout: only the raw scan can see it)."""
    names = field_names(obj)
    sc = script_class(obj)
    if names: return names, None, sc, ("embedded" if _tree_has_text(obj) else "notext")
    if not sc: return [], None, None, "none"
    rows = _KNOWN.get(sc[1])
    if rows: return [nm for lv, _, nm, _ in rows if lv == 1], node_from_rows(rows), sc, "generated"
    if sc[1] in _NOTEXT: return [], None, sc, "notext"
    if any_class:
        trees = _WTREES.get(data_dir) or _WTREES.setdefault(data_dir, TypeTrees(data_dir))
        names, node = trees.names_node(*sc)
        if node is not None: return names, node, sc, "generated"
    return [], None, sc, "none"

def getpath(d, dotted):
    cur = d
    for part in dotted.split("."):
        if not isinstance(cur, dict): return None
        cur = cur.get(part)
    return cur

def want_codes(source):
    s = source.lower(); return {s, CODE2NAME.get(s, s)}

_CSV_KEY = {"key", "keys", "id", "term", "string id", "stringid", "identifier"}

def csv_lang(h):
    """Does a CSV header name a language? In any form: en, en-US, en_US, English (US), a native name (raw_lang.lang_base),
    or one unity_common.is_lang knows besides ("Simplified")."""
    # not "ID" / "No" (Indonesian / Norwegian by code): an item table's key and number columns made it a loc table with
    # numbers for text (inventory 20 #3; the diagnosis has the same rule)
    if (h or "").strip().strip('"').lower() in ("id", "no"): return False
    return bool(lang_base(h) or is_lang(h))

# a loc table's long field (a whole dialogue, a credits page) is no reason to drop the table: Python's csv refuses a field
# over 128 KB by default (inventory 20 #7). 2**31 - 1: sys.maxsize overflows a C long on Windows.
csv.field_size_limit(2**31 - 1)
CSV_DELIMITERS = (",", ";", "\t")

def parse_csv(name, txt, source, st, prefer_en=False, used=None):
    """({key: source text}, [the language headers]) of a CSV TextAsset that is a loc table (≥ 2 language headers, unless a
    config names the file), or None. The source column: the config's sourceCol / sourceHeader, else
    raw_lang.pick_language over the LANGUAGE columns (the key column is never one) — a Context or Notes column never
    becomes the source, nor a Russian one (all Russian → None). No language header at all (a named file): column 1.
    `used` (a Counter) gets the source column's header and its line count. The delimiter: the config's, else `,`, then
    `;` and a tab for a table the comma doesn't read (`Key;English;French` — inventory 20 #7); a table that reads with
    the comma reads as it did."""
    if "\n" not in txt: return None
    for delim in ([st["delimiter"]] if st.get("delimiter") else CSV_DELIMITERS):
        got = _parse_csv(txt, source, st, prefer_en, used, delim)
        if got: return got
    return None

def _parse_csv(txt, source, st, prefer_en, used, delim):
    try: rows = list(csv.reader(io.StringIO(txt), delimiter=delim))
    except Exception: return None
    if len(rows) < 2 or len(rows[0]) < 2: return None
    header = [h.strip().strip('"') for h in rows[0]]
    header[0] = header[0].lstrip(BOM).strip().strip('"')           # a BOM hid the first header ("English,French,Key")
    key_col = st.get("keyCol")
    if key_col is None:                                             # column 0, unless it is a language and one is named key
        key_col = next((i for i, h in enumerate(header) if h.lower() in _CSV_KEY), 0) if csv_lang(header[0]) else 0
    lang_cols = [i for i, h in enumerate(header) if i != key_col and csv_lang(h)]
    if not st.get("names") and len(lang_cols) < 2: return None
    src_idx = None
    if st.get("sourceCol") is not None: src_idx = st["sourceCol"]
    elif st.get("sourceHeader"): src_idx = next((i for i, h in enumerate(header) if h.lower() == st["sourceHeader"].lower()), None)
    if src_idx is None and lang_cols:
        heads = [header[i] for i in lang_cols]
        pick = pick_language(heads, source, prefer_en)
        if pick is None: return None                                  # its only language is Russian
        src_idx = lang_cols[heads.index(pick)]
    if src_idx is None: src_idx = 1
    if src_idx < len(header) and is_russian(header[src_idx]): return None   # never a Russian source, a config's neither
    out = {}
    for r in rows[1:]:
        if len(r) <= max(src_idx, key_col): continue
        k = (r[key_col] or "").strip(); v = r[src_idx]
        if k and v and not k.startswith("//"): out[k] = v
    if not out: return None
    if used is not None and src_idx < len(header) and lang_base(header[src_idx]): used[header[src_idx]] += len(out)
    return out, [header[i] for i in lang_cols]   # entries + the languages present in this CSV

def parse_json(txt, source, st):
    try: obj = json.loads(txt)
    except Exception: return None
    if not isinstance(obj, dict): return None
    if st.get("mode") == "by-lang":
        w = want_codes(source); sub = next((obj[k] for k in obj if k.lower() in w), None)
        if not isinstance(sub, dict): return None
        return {k: v for k, v in sub.items() if isinstance(v, str) and v} or None
    return {k: v for k, v in obj.items() if isinstance(v, str) and v} or None

# ── Tier 2: raw heuristic string scan (fallback when structured strategies find nothing) ──
# Unity serializes strings as a 4-byte LE length + UTF-8 bytes, padded to a 4-byte boundary.
# That format is public knowledge; we scan an object's raw bytes for it and heuristically keep
# only plausibly-translatable text. No type trees needed → works on ANY Unity game (Mono/IL2CPP).
# We feed the object bytes via UnityPy (which decompresses Addressables bundles), so it also works
# on compressed IL2CPP bundles where a plain file-byte scan would fail.
RAW_CAP = 50000  # safety net only — the junk + language filters do the thinning. 8000 used to cut more than half of
                 # Chained Echoes' English dialogue while its French/German lines and tile IDs took the slots.
RAW_MIN = 25   # fewer than this many raw hits ⇒ treat as "no offline text" (runtime-loaded loc)
STRUCTURED_MIN = 40   # less structured text than this → the raw scan is the extraction (fallback/augment), not "extras"
RAW_LABEL_MIN = 20  # a language label (label_lang) is trusted only once it tags this many distinct strings
# Technical shapes no sentence has. Ordinary words are matched as the technical tokens they were meant for, not as
# substrings: "Transform gear on the ground into … Shells." (Windblown), "Welcome to the Solar System.", "download .mp3s"
# (A Space for the Unbound) are text; "Transform", "System.Int32", "song.mp3", "resources.assets" are not.
_RAW_BAD = ("Assets/", "CAB-", "UnityFS", "PPtr<", "guid:", "fileID:", "Assembly-CSharp",
            "UnityEngine.", "TMPro.", "MonoBehaviour", "m_Script", "m_Name",
            "Library/", "Packages/", "il2cpp", "cpp2il",
            "PublicKeyToken", "Culture=neutral", "Version=0.0.0", "GUID:")
_RAW_BAD_RX = re.compile(r"\bSystem\.[A-Za-z_]"                         # a .NET type: System.String, System.Collections
                         r"|[\w\-/\\]\.(?:cs|dll|shader|prefab|png|jpg|tga|wav|ogg|mp3|mat|anim|asset|bundle)")  # a file name
_RAW_BARE = re.compile(r"\bTransform\b")                               # the component's name alone: "Transform", "Root/Transform"
_RAW_CODE = re.compile(r"^(?:[A-Fa-f0-9]{16,}$|[A-Z0-9_]{6,}$|\w+(?:\.\w+){2,}$|[a-z]+(?:[A-Z][a-z]+){2,}$)")
_RAW_OK_CHARS = set(".,!?'\"-:;()[]{}…%/&+*#@ \n\r\t")
# ── natural-language gate (kills the worst raw-scan noise: misaligned binary reads that decode as
# scrambled text, TMP font/asset names, dev file paths, TEMP build-kit names). Calibrated on GTFO. ──
_RAW_VOW = set("aeiouyàâäèéêëìíîïòóôöùúûÿ")
_RAW_TAG = re.compile(r"<[^>]+>")                  # TMP/HTML markup
_RAW_KEY = re.compile(r"\[[^\]]{0,6}\]")           # inline [KEY] hints ([TAB], [E], …)
_RAW_FONT = re.compile(r"\bSDF\b|\bTMPro\b|_TMPro|\bHDH\b|SDF_")        # font/atlas asset names
_RAW_PATH = re.compile(r"[A-Za-z]:[\\/](?:Users|Program|Windows)")     # absolute dev paths
_RAW_DIM = re.compile(r"\b\d+x\d+(?:x\d+)?\b")     # asset dimensions/grid sizes (2x2x4, 2048x4096)
_RAW_LCR = re.compile(r"\r(?!\n)")                 # lone carriage return = serialized/binary junk
_RAW_MIX = re.compile(r"[a-zà-ÿ][A-ZÀ-Þ]")         # internal lower→UPPER (enSl, aeiiZxe) = not a word
_RAW_WORD = re.compile(r"[A-Za-zÀ-ÿ]{2,}")
# ── technical strings that pass as text: asset IDs with spaces, dialogue-database scripts and paths ──
_RAW_PH = re.compile(r"\{[^{}]*\}|\[[^\[\]]*\]|<[^>]+>|\$[A-Za-z_]\w*|%\w+%")   # {0} [lua(..)] <b> $KEY_Jump: not text
_RAW_IDENT = re.compile(r"[^\W_]_[^\W_]")         # an identifier token: Tile_Nhysa, Park_2254, PLAYER_2
_RAW_PLAIN = re.compile(r"[^\W\d_]{2,}")
_RAW_STMT = re.compile(r"[A-Za-z_]\w*\([^()\n]*\)\s*(?:@[\d.]+)?\s*;|=|&&|\|\|")  # SetState(..); x == y; bet = 1
                                                                                   # (no "=" in 16.5k real English lines)
_RAW_END = re.compile(r"[.!?…]\s*$")

_RAW_SENT_END = re.compile(r"[.!?…][\"'”’»)\]]*$")

def raw_sentence(s):
    """A phrase that ends like a sentence (has a space, ends in . ! ? …) — markup and placeholders ignored."""
    t = _RAW_PH.sub("", s).strip()
    return " " in t and bool(_RAW_SENT_END.search(t))

def raw_technical(s):
    """True for identifiers/scripts/paths that look like words: asset IDs with a space, cutscene and condition
    scripts (Dialogue System "Sequence"/"Conditions"), conversation paths "Main Quest/Act 4/Part 2"."""
    bare = _RAW_PH.sub(" ", s)
    if _RAW_STMT.search(bare): return True
    toks = bare.split()
    if any(_RAW_IDENT.search(t) for t in toks):       # Tile_Nhysa Park_2254 (49k of Chained Echoes' 78k raw hits),
        plain = [t for t in toks if not _RAW_IDENT.search(t) and _RAW_PLAIN.search(t)]
        if len(plain) < 2: return True                # but Cuphead's real UI says "PLAYER_2 HAS JOINED THE GAME"
    parts = bare.split("/")                           # a path has short segments; dates (1/12/54), multi-line text
    return (len(parts) >= 3 and "\n" not in bare and not _RAW_END.search(bare)   # and "a/b … c/d" prose are not paths
            and all(p and p == p.strip() and not p.isdigit() and p.count(" ") <= 4 for p in parts))

def looks_like_text(s):
    """True if s reads as natural language, not a scrambled byte run / asset name / path."""
    if _RAW_LCR.search(s) or _RAW_FONT.search(s) or _RAW_PATH.search(s): return False
    if "AppData" in s or "LocalLow" in s or "TEMP_" in s or "_TEMP" in s or _RAW_DIM.search(s): return False
    core = _RAW_KEY.sub("", _RAW_TAG.sub("", s))                        # judge the words, ignore tags/hints
    nsl = [c for c in core if not c.isspace()]
    if not nsl or sum(1 for c in nsl if c.isalpha()) < len(nsl) * 0.6: return False   # punctuation/digit heavy
    words = _RAW_WORD.findall(core)
    solid = [w for w in words if any(ch.lower() in _RAW_VOW for ch in w) and not _RAW_MIX.search(w)]
    if not solid: return False                                          # no real word at all
    if len(words) >= 3 and len(solid) < len(words) * 0.5: return False  # mostly junk tokens = scrambled
    return True

def raw_translatable(s):
    s = s.strip()
    if not (2 <= len(s) <= 2000): return False
    if not any(c.isalpha() for c in s): return False
    if any(ord(c) < 32 and c not in "\n\r\t" for c in s): return False
    if s.lstrip(BOM + " \t")[:1] in "{[": return False   # JSON / array config blobs (not UI text)
    if not any(c.isalpha() for c in re.sub(r"<[^>]+>", "", s)): return False  # only markup tags, no real text
    for bad in _RAW_BAD:
        if bad in s: return False
    if _RAW_BAD_RX.search(s): return False
    has_space = " " in s
    if not has_space and _RAW_BARE.search(s): return False
    # single-token identifiers (no spaces) are the noisiest → keep only word-like tokens
    if not has_space:
        if "_" in s: return False
        if re.search(r"[a-z][A-Z]|[A-Z]{2,}[a-z]", s): return False         # YellowHandMoon, BNKSfx
        if len(s) > 20: return False                                         # long single token = identifier
        if len(s) > 6 and any(c.isdigit() for c in s): return False          # Quick35Fast, Spin720Slow
        if s.isupper() and len(s) > 3: return False                          # CONSTANT_NAMES (keep HP/MP/XP/OK)
        if not any(v in s.lower() for v in "aeiouyàèéìòóùäöüçñ"): return False  # no vowel = identifier
    if "Playmaker" in s or s.endswith(" Track") or s.endswith(" Clip"): return False  # Timeline/Playmaker noise
    good = sum(1 for c in s if c.isalnum() or c in _RAW_OK_CHARS)
    if good < len(s) * 2 // 3: return False
    if _RAW_CODE.match(s): return False
    if not looks_like_text(s): return False
    if raw_technical(s): return False
    return True

def text_key(s, used):
    """Stable key for a string that has no key of its own (raw scan), derived from the TEXT: "txt_" + the
    first 12 hex chars of SHA-1 (src/translate/store.mjs textKey() computes the same). Translations are stored
    per key, and the old positional key (raw_Dia_120 = the 120th string in scan order) re-attached them to
    OTHER lines whenever the order changed — even between two scans of the same game version."""
    k = "txt_" + hashlib.sha1(s.encode("utf-8", "surrogatepass")).hexdigest()[:12]
    base, n = k, 2
    while k in used:              # two different strings sharing a 48-bit prefix: practically never — but stay deterministic
        k = f"{base}_{n}"; n += 1
    used.add(k)
    return k

def raw_score(s):
    """Higher = more likely real translatable text (used to rank raw results before capping)."""
    sc = 0
    if any(c in s for c in ".!?"): sc += 3
    if " " in s: sc += 2
    if any(c.islower() for c in s): sc += 1
    if 12 <= len(s) <= 300: sc += 1
    if s.isupper(): sc -= 2
    if any(c.isdigit() for c in s): sc -= 1
    return sc

def scan_raw_strings(data):
    """[(text, label)] for the translatable length-prefixed strings in an object's bytes. label = the string
    serialized RIGHT BEFORE the text when that one names a language (label_lang), else None: Dialogue System stores
    fields as (title, value) pairs, and a translated field's title is the language code — ("fr", "Bonjour…")."""
    out = {}
    labels = {}                                   # aligned end offset of a language-label string → that label
    n = len(data); i = 0
    while i + 4 <= n:
        ln = int.from_bytes(data[i:i + 4], "little")
        if 2 <= ln <= 2000 and i + 4 + ln <= n:
            try: s = data[i + 4:i + 4 + ln].decode("utf-8")
            except UnicodeDecodeError: s = None
            if s is not None:
                end = i + 4 + ln + ((4 - (ln % 4)) % 4)
                if ln <= 32 and label_lang(s): labels[end] = s       # "de"/"No" are labels AND pass as words
                if raw_translatable(s):
                    out[(s, labels.get(i))] = None
                    i = end
                    continue
        i += 1
    return list(out)

def raw_language_filter(rawset, source):
    """Keep the raw strings in the source language. rawset: {text: {label|None}}. A string ever seen under a
    trusted source-language label is kept; one seen ONLY under trusted other-language labels is dropped; the
    rest go through the word/orthography guess. → (kept texts, {"label": n, "guess": n} dropped)."""
    pop = collections.Counter(l for labs in rawset.values() for l in labs if l)
    trusted = {l: label_lang(l) for l, c in pop.items() if c >= RAW_LABEL_MIN}
    src = lang_base(source) or (source or "en").lower()[:2]
    kept, dropped = [], {"label": 0, "guess": 0}
    for v, labs in rawset.items():
        langs = [trusted.get(l) for l in labs]                    # None = unlabelled or an untrusted label
        if v in trusted: dropped["label"] += 1                   # the tag itself ("de") is not text
        elif src in langs: kept.append(v)
        elif all(langs): dropped["label"] += 1
        elif is_source_language(v, source): kept.append(v)
        else: dropped["guess"] += 1
    if trusted: sys.stderr.write(f"[extract] raw language labels: {dict(sorted((l, pop[l]) for l in trusted))}\n")
    return kept, dropped

# ── I2 Localization: LanguageSource (old) or LanguageSourceAsset.mSource (I2 ≥ 2.8) ──
def i2_source_data(tt):
    """The LanguageSourceData dict (mTerms + mLanguages) of an I2 object, or None."""
    src = tt.get("mSource") if isinstance(tt.get("mSource"), dict) else tt
    return src if isinstance(src.get("mTerms"), list) and isinstance(src.get("mLanguages"), list) else None

def i2_columns(langs):
    """[(column, its language)] of the real columns — the code when it names a language, else the name — not meta
    columns like Moonlighter's "MAX (Length)" / "Translate Info"."""
    out = []
    for j, lang in enumerate(langs):
        code, name = (lang.get("Code") or "").strip(), (lang.get("Name") or "").strip()
        if lang_base(code): out.append((j, code))
        elif lang_base(name): out.append((j, name))
    return out

def i2_languages(langs):
    """Language codes (or names) of the real columns."""
    return [l for _, l in i2_columns(langs)]

def i2_pick(langs, source, prefer_en=False):
    """(column, its language) of the source: raw_lang.pick_language over the real columns — the requested language (en ↔
    en-US, English), else English, else the first real column that isn't Russian. (0, None) when no column names a
    language (column 0, as before); (None, None) when only Russian is there: nothing is read as source."""
    cols = i2_columns(langs)
    if not cols: return 0, None
    pick = pick_language([l for _, l in cols], source, prefer_en)
    return next(((j, l) for j, l in cols if l == pick), (None, None))

def i2_source_index(langs, source, prefer_en=False):
    """Column of the source language (i2_pick), or None."""
    return i2_pick(langs, source, prefer_en)[0]

def read_i2(src, source, prefer_en=False, used=None):
    """({term: source-language text}, {the other columns' texts}, {every term NAME}) — texts for TEXT terms only
    (TermType 0 — fonts, sprites and TMP fonts hold asset names). The names keep the raw scan of the same asset from
    offering them as text: "Cafe_Chapter2/BLOCK.Chapter2.Help find ingredients." reads like a sentence. `used` (a
    Counter) gets the source column's language and its line count."""
    idx, lang = i2_pick(src.get("mLanguages") or [], source, prefer_en); out = {}; foreign = set(); names = set()
    for t in src.get("mTerms") or []:
        if not isinstance(t, dict): continue
        k = t.get("Term")
        if isinstance(k, str) and k: names.add(k)
        if t.get("TermType", 0) not in (0, None): continue
        vs = t.get("Languages") or []
        if k and idx is not None and idx < len(vs) and isinstance(vs[idx], str) and vs[idx].strip(): out[k] = vs[idx]
        foreign.update(v for j, v in enumerate(vs) if j != idx and isinstance(v, str) and v.strip())
    if used is not None and lang and out: used[lang] += len(out)
    return out, foreign, names

# What I2 keeps for the translator (roadmap B1): a term's Description, and meta columns without a language code —
# Moonlighter's "MAX (Length)" (a length limit) and "Translate Info" (a note).
_I2_MAX = re.compile(r"max\W*(length|len|chars?)", re.I)
_I2_NOTE = re.compile(r"translat\w*\W*info|\bnotes?\b|\bcomments?\b|\bcontext\b|\bdescription\b", re.I)
# a note column often holds the original vendor's workflow status, not a note: Moonlighter's "Translate Info" is DONE on
# 3,060 lines, NOT READY, BATCH 18, TO DO… — noise on every line; "DON'T TRANSLATE" or a sentence stays
_I2_STATUS = re.compile(r"done|ok|ready|not\s*ready|to\s*-?\s*do|missing|wip|final|approved|translated|pending|new|n/?a|batch\s*\d+", re.I)

def i2_meta(src):
    """{term: {"max": n, "note": text}} for the TEXT terms that have any."""
    langs = src.get("mLanguages") or []
    meta_col = lambda l: not lang_base((l.get("Code") or "").strip()) and not lang_base((l.get("Name") or "").strip())
    max_col = next((j for j, l in enumerate(langs) if meta_col(l) and _I2_MAX.search(l.get("Name") or "")), None)
    note_cols = [j for j, l in enumerate(langs) if meta_col(l) and j != max_col and _I2_NOTE.search(l.get("Name") or "")]
    out = {}
    for t in src.get("mTerms") or []:
        if not isinstance(t, dict) or t.get("TermType", 0) not in (0, None): continue
        k, vs, m = t.get("Term"), t.get("Languages") or [], {}
        if max_col is not None and max_col < len(vs):
            n = re.fullmatch(r"\s*(\d{1,5})\s*", str(vs[max_col] or ""))
            if n and int(n.group(1)) > 0: m["max"] = int(n.group(1))
        notes = [str(t.get("Description") or "").strip()]
        notes += [f"{langs[j].get('Name')}: {vs[j].strip()}" for j in note_cols
                  if j < len(vs) and isinstance(vs[j], str) and vs[j].strip() and not _I2_STATUS.fullmatch(vs[j].strip())]
        notes = [x for x in notes if x]
        if notes: m["note"] = "\n".join(notes)
        if isinstance(k, str) and k and m: out[k] = m
    return out

# ── Pixel Crushers Dialogue System database ──
# Fields are (title, value, type, typeString). A translation is a field of type CustomFieldType_Localization titled
# "<code>" (for Dialogue Text) or "<Field> <code>" ("Menu Text fr", "Display Name de") — exact language, no guessing.
_DS_LOC = "CustomFieldType_Localization"
_DS_ITEM_FIELDS = ("Display Name", "Description", "Success Description", "Failure Description")
DS_ACTORS = "Dialogue System: actors"            # one group for all databases' actor names
# Pixel Crushers' editor keeps a backup copy of a database, "<name> (Auto-Backup)", and games ship it: While the Iron's
# Hot's backup repeats 1 622 of its database's lines and holds 715 older wordings the game never shows
DS_BACKUP = re.compile(r"\s*\(Auto-Backup\)\s*$", re.I)
_HEX32 = re.compile(r"[0-9a-fA-F]{32}")               # an asset GUID — what a Unity Localization AssetTable holds

# ── Unity Localization tables: a StringTable holds text; an AssetTable has the same fields (m_TableData + m_LocaleId), but
# its entries are asset GUIDs — sprites, fonts, materials (Windblown's BoscoAssets, Luma Island's "Asset Table", Echoes
# of Aincrad's DIGITALCONTENTS_FONT): never lines to translate, and the separate locale copies asset tables unchanged ──
def ul_asset_table(cls):
    """The table's script class (its full name, or None when unknown) names an AssetTable."""
    return isinstance(cls, str) and cls.endswith("AssetTable")

def ul_string_entries(tt, cls=None):
    """{entry id: text} of a Unity Localization table, or None for an asset table: by its class, or — the class unknown —
    when every entry is a bare 32-hex GUID."""
    if ul_asset_table(cls): return None
    ents = {str(e.get("m_Id")): e["m_Localized"] for e in (tt.get("m_TableData") or [])
            if isinstance(e, dict) and e.get("m_Localized")}
    if (not (isinstance(cls, str) and cls.endswith("StringTable")) and ents
            and all(isinstance(v, str) and _HEX32.fullmatch(v) for v in ents.values())): return None
    return ents
UI_TEXT_FILE = "UI text"
RAW_EXTRAS_FILE = "Other text (heuristic)"        # raw scan next to found loc data: lower confidence, own group

def _ds_fields(x):
    return {f["title"]: f for f in x.get("fields") or [] if isinstance(f, dict) and isinstance(f.get("title"), str)}

def _ds_source_code(db, src):
    """The source-language translation field a database actually fills — Bō has a maintained "en-US" next to a
    stale "en" — or None (then Dialogue Text, the base field, is the source)."""
    counts = collections.Counter()
    for c in db.get("conversations") or []:
        for e in c.get("dialogueEntries") or []:
            for f in e.get("fields") or []:
                t = f.get("title") if isinstance(f, dict) else None
                if (isinstance(t, str) and " " not in t and f.get("typeString") == _DS_LOC and lang_base(t) == src
                        and isinstance(f.get("value"), str) and f["value"].strip()):
                    counts[t] += 1
    return counts.most_common(1)[0][0] if counts else None

def _ds_text(fields, base, code, base_ok=None):
    """What a field shows in the source language: its filled twin for `code` ("en-US", "Menu Text en-US"), else itself
    — when `base_ok` takes it (the base field's text may be another language: _ds_base_rule)."""
    if code:
        f = fields.get(code if base == "Dialogue Text" else f"{base} {code}")
        if f and isinstance(f.get("value"), str) and f["value"].strip(): return f["value"]
    f = fields.get(base)
    t = f.get("value") if f else None
    return t if base_ok is None or not isinstance(t, str) or base_ok(t) else None

def _ds_keep(t):
    return isinstance(t, str) and any(ch.isalpha() for ch in t)

def _ds_src(source, prefer_en=False):
    """The language a database is read in: the requested one — English when the request was the server's guess (the
    base field, the developer's own text, comes next either way)."""
    return "en" if prefer_en else (lang_base(source) or "en")

def _ds_base_rule(db, src, code):
    """When a database's base fields (Dialogue Text, Display Name, Name…) may stand for the source: never when they are
    Russian (no code names the base's language — its letters do, over the whole database: raw_lang.russian_texts); with
    a source-language field `code` beside them, only a base text that isn't evidently another language (a Russian-made
    game's entry whose "en" twin is empty kept «Пока» among the English lines); else always (None)."""
    texts = [(_ds_fields(e).get("Dialogue Text") or {}).get("value")
             for c in db.get("conversations") or [] for e in c.get("dialogueEntries") or []]
    if not any(isinstance(t, str) and t.strip() for t in texts):
        texts = [(_ds_fields(a).get("Name") or {}).get("value") for a in db.get("actors") or []]
    if russian_texts(texts): return lambda t: False
    if code: return lambda t: is_source_language(t, src)
    return None

def read_dialogue_db(db, source, prefer_en=False, used=None):
    """({key: text}, {language codes}, {other-language texts}) of a Dialogue System database, in conversation order.
    Keys: "conv:entry" (Dialogue Text), "conv:entry:menu" (Menu Text), "actor:id" (display name), "item:id:Field".
    `used` (a Counter) gets the source-language field read (when one is) and its line count."""
    src = _ds_src(source, prefer_en); out = {}; langs = {src}; foreign = set(); code = _ds_source_code(db, src)
    base_ok = _ds_base_rule(db, src, code)
    def note_langs(fields):
        for title, f in fields.items():
            if f.get("typeString") == _DS_LOC:
                lc = lang_base(title.rsplit(" ", 1)[-1])
                if lc: langs.add(lc)
                if lc and lc != src and isinstance(f.get("value"), str) and f["value"].strip(): foreign.add(f["value"])
    for c in db.get("conversations") or []:
        for e in c.get("dialogueEntries") or []:
            fl = _ds_fields(e); note_langs(fl)
            for base, suffix in (("Dialogue Text", ""), ("Menu Text", ":menu")):
                t = _ds_text(fl, base, code, base_ok)
                if _ds_keep(t): out[f"{c.get('id')}:{e.get('id')}{suffix}"] = t
    for a in db.get("actors") or []:
        fl = _ds_fields(a); note_langs(fl)
        t = _ds_text(fl, "Display Name", code, base_ok)
        if not _ds_keep(t): t = _ds_text(fl, "Name", None, base_ok)        # Dialogue System shows Name then
        if _ds_keep(t): out[f"actor:{a.get('id')}"] = t
    for it in db.get("items") or []:
        fl = _ds_fields(it); note_langs(fl)
        for base in _DS_ITEM_FIELDS + tuple(t for t in fl if re.fullmatch(r"Entry \d+", t)):
            t = _ds_text(fl, base, code, base_ok)
            if _ds_keep(t): out[f"item:{it.get('id')}:{base}"] = t
    if used is not None and code and out: used[code] += len(out)
    return out, langs, foreign

def dialogue_meta(db, source, prefer_en=False):
    """{"conv:entry" and "conv:entry:menu": {"speaker", "listener", "scene"}} — who says a line to whom (the entry's Actor /
    Conversant fields hold actor ids) and the conversation's title. Exactly what a translator lacks: a Ukrainian past
    tense agrees with the speaker's gender, a "you" with the listener's (roadmap B1). Names as read_dialogue_db reads them."""
    src = _ds_src(source, prefer_en); code = _ds_source_code(db, src); names = {}; base_ok = _ds_base_rule(db, src, code)
    for a in db.get("actors") or []:
        fl = _ds_fields(a)
        t = _ds_text(fl, "Display Name", code, base_ok)
        if not _ds_keep(t): t = _ds_text(fl, "Name", None, base_ok)
        if isinstance(t, str) and t.strip(): names[str(a.get("id"))] = t.strip()
    out = {}
    for c in db.get("conversations") or []:
        scene = (_ds_fields(c).get("Title") or {}).get("value")
        scene = scene.strip() if isinstance(scene, str) and scene.strip() else None
        for e in c.get("dialogueEntries") or []:
            fl = _ds_fields(e)
            who = lambda title: names.get(str((fl.get(title) or {}).get("value", "")).strip())
            m = {k: v for k, v in (("speaker", who("Actor")), ("listener", who("Conversant")), ("scene", scene)) if v}
            if m:
                for suffix in ("", ":menu"): out[f"{c.get('id')}:{e.get('id')}{suffix}"] = m
    return out

# Pixel Crushers' I2 integration names a dialogue line's term after its conversation (its title, "/" written ".") and
# entry id: "Dialogue System/Conversation/All Areas.Blessing Tree/Entry/002/00_Main/Player/Dialogue Text" (Bō).
DS_I2_TERM = re.compile(r"^Dialogue System/Conversation/(.+?)/Entry/(\d+)/")

def i2_ds_groups(i2, i2meta, ds, dsmeta):
    """(I2 entries, [(DS group, entries)], DS lines dropped). Dialogue System wired to I2 (Bō) keeps every line in both —
    I2 is what the game reads; don't list it twice. But the DS copy knows who says it to whom (speaker, listener, scene),
    which the I2 term lacks: that context moves onto the term named after the same conversation and entry
    (`DS_I2_TERM`). By name, not by text: a UI "Yes" is not the player's "Yes" in a dialogue. The I2 term's own context
    wins (DEF-18, 2026-12-04)."""
    by_entry = {}
    for nm, metas in sorted(dsmeta.items()):
        for k, meta in metas.items():
            conv, _, rest = k.partition(":"); entry = rest.split(":")[0]
            if not meta.get("scene") or not entry.isdigit(): continue
            at = (meta["scene"].replace("/", "."), int(entry))
            if at in by_entry and by_entry[at] != meta: by_entry[at] = None      # two conversations of that title: unknown
            elif at not in by_entry: by_entry[at] = meta
    def ctx(term):
        m = DS_I2_TERM.match(term)
        return (by_entry.get((m.group(1), int(m.group(2)))) or {}) if m else {}
    i2_ents = [{"key": k, "source": v, "target": "", **ctx(k), **i2meta.get(k, {})} for k, v in i2.items()]
    i2_texts = set(i2.values()); groups = []; dup = 0
    for nm, m in sorted(ds.items()):
        ents = [{"key": k, "source": v, "target": "", **(dsmeta.get(nm) or {}).get(k, {})} for k, v in m.items() if v not in i2_texts]
        dup += len(m) - len(ents)
        if ents: groups.append((nm, ents))
    return i2_ents, groups, dup

# ── Pixel Crushers Text Table (UI / item / quest strings next to Dialogue System — While the Iron's Hot) ──
def read_text_table(tt, source, prefer_en=False, used=None):
    """({field name: source text}, {language codes}, {other-language texts}). Language "Default" (id 0) is the base
    text; a column named like the source language ("English"; English when the request was the server's guess) wins
    when filled. The base stands in like a Dialogue System database's (_ds_base_rule): never when it is Russian."""
    src = _ds_src(source, prefer_en)
    names = tt.get("m_languageKeys") or []; ids = tt.get("m_languageValues") or []
    langs = {src}; src_id = None; src_name = None
    for nm, i in zip(names, ids):
        code = lang_base(nm)
        if code: langs.add(code)
        if code == src and src_id is None: src_id, src_name = i, nm
    rows = [(fv["m_fieldName"], dict(zip(fv.get("m_keys") or [], fv.get("m_values") or [])))
            for fv in tt.get("m_fieldValues") or [] if isinstance(fv, dict) and fv.get("m_fieldName")]
    base_ru = russian_texts([by_id.get(0) for _, by_id in rows])
    out = {}; foreign = set()
    for field, by_id in rows:
        t = by_id.get(src_id) if src_id is not None else None
        if not (isinstance(t, str) and t.strip()):
            t = by_id.get(0)
            if base_ru or (src_id is not None and isinstance(t, str) and not is_source_language(t, src)): t = None
        if isinstance(t, str) and t.strip(): out[field] = t
        foreign.update(v for i, v in by_id.items() if i not in (0, src_id) and isinstance(v, str) and v.strip())
    if used is not None and src_name and out: used[src_name] += len(out)
    return out, langs, foreign

# ── Static UI text: what TextMeshPro / UI.Text components show in scenes & prefabs (XUAT sees the same text at
# runtime). Real labels and tutorials live here (Chained Echoes: "Game Paused", sky-armor tutorial) — plus layout
# placeholders and leftovers a loc system overwrites, so it is a separate group and never counts as "the game's loc". ──
_UI_PLACEHOLDERS = {"new text", "text", "new text (tmp)", "text (tmp)", "button", "label", "placeholder", "enter text...",
                    "sample text", "title", "description", "name", "item name", "button info",
                    "option a", "option b", "option c"}                # UnityEngine.UI.Dropdown's default options

def ui_text_field(names):
    """The text field of a UI text component layout, or None: TMP (m_text + m_fontAsset), UI.Text (m_Text +
    m_FontData), NGUI UILabel (mText + mFont / mTrueTypeFont)."""
    if "m_text" in names and "m_fontAsset" in names: return "m_text"
    if "m_Text" in names and "m_FontData" in names: return "m_Text"
    if "mText" in names and ("mFont" in names or "mTrueTypeFont" in names): return "mText"
    return None

def reader_owned(names):
    """A layout one of the structured readers owns (Unity Localization, I2, Dialogue System, Text Table, UI text)."""
    return (("m_TableData" in names and "m_LocaleId" in names) or ("mTerms" in names and "mLanguages" in names)
            or "mSource" in names or ("conversations" in names and "actors" in names)
            or ("m_fieldValues" in names and "m_languageKeys" in names) or ui_text_field(names) is not None)

def ui_text_ok(s):
    t = s.strip()
    return (0 < len(t) <= 4000 and any(c.isalpha() for c in t) and t.lower() not in _UI_PLACEHOLDERS
            and not t.lower().startswith("lorem ipsum") and not raw_technical(t))

# ── Fungus flowcharts: every command is a MonoBehaviour with itemId + indentLevel. Say (storyText) and Menu (text) are
# what the player reads — custom subclasses too (A Space for the Unbound's SpaceSay / SpaceDialogMenu), so they are
# recognized by layout, not by class name. Other commands' strings (descriptions, comments, block names, method and
# animation names) are designer data: never text. A line's Fungus string id — SAY.<flowchart>.<itemId>.<character>,
# MENU.<flowchart>.<itemId> — is how Fungus' own CSV and an I2 integration key it: A Space for the Unbound keeps
# 7.6k of its 9.1k Say lines in I2 under "<scene>_<flowchart>/SAY.…", and the game shows the I2 text for those. ──
FUNGUS_FILE = "Fungus"

def fungus_kind(names):
    """"say" / "menu" / "command" (any other flowchart command) / "character" / None for a MonoBehaviour layout."""
    if "itemId" in names and "indentLevel" in names:
        if "storyText" in names: return "say"
        if "text" in names and "targetBlock" in names: return "menu"
        return "command"
    if "nameText" in names and "nameColor" in names and "portraits" in names: return "character"
    return None

def _go_name(obj, pptr):
    """m_Name of the GameObject a component sits on (same file), or ""."""
    try:
        if pptr.get("m_FileID") == 0 and pptr.get("m_PathID"):
            return obj.assets_file.objects[pptr["m_PathID"]].read().m_Name or ""
    except Exception: pass
    return ""

_FUNGUS_MARKUP = re.compile(r"\{[^{}]*\}|<[^<>]*>")

def _fungus_norm(s):
    return " ".join(_FUNGUS_MARKUP.sub("", s).split()).lower()

def fungus_i2_cover(i2, scenes):
    """covered(unit, flowchart, string id, text): the game shows this Fungus line from an I2 term — the term
    "<scene>_<flowchart>/<string id>" (A Space for the Unbound's convention; levelN = scenes[N]), or a term with the
    same string id under any category whose text is this line plus markup ({b}…{/b}). The id alone is not enough:
    same-named flowcharts in different scenes reuse item ids ("SAY.Chapter2.425." is another line elsewhere)."""
    keys, by_sid = set(i2), collections.defaultdict(set)
    for k, v in i2.items(): by_sid[k.rsplit("/", 1)[-1]].add(_fungus_norm(v))
    def covered(unit, flow, sid, text):
        m = re.fullmatch(r"level(\d+)", unit.rsplit("/", 1)[-1])
        scene = scenes[int(m.group(1))] if m and int(m.group(1)) < len(scenes) else None
        if scene and f"{scene}_{flow}/{sid}" in keys: return True
        return sid in by_sid and _fungus_norm(text) in by_sid[sid]
    return covered

def fungus_line(kind, tt, flowchart, character=""):
    """(Fungus string id, text) of a Say / Menu command, or None."""
    text = tt.get("storyText" if kind == "say" else "text")
    if not (isinstance(text, str) and any(c.isalpha() for c in text)): return None
    item = tt.get("itemId")
    sid = f"SAY.{flowchart}.{item}.{character}" if kind == "say" else f"MENU.{flowchart}.{item}"
    return sid, text

# ── Yarn Spinner (Dungeons of Hinterberg): a YarnProject keeps its lines in one Localization asset per language — a
# string table `_stringTable` {keys: line ids, values: texts} with `_LocaleCode`, the asset named by the bare code
# ("en", "Default (en)"). The line id ("line:04b64f2") is the line's key in every language. A line reads
# "Character: text" — Yarn itself takes what stands before the first unescaped colon as the character (all 9 of the
# game's vendor translations keep "Player:" as it is: an id, not a word), so the name becomes the line's `speaker`
# and the text keeps its markup ([thought/], [mood=Sad/], escaped \[ \]) — the checks and the mask know it. ──
YARN_FILE = "Yarn Spinner"
_YARN_SPEAKER = re.compile(r"^((?:[^:\\\[\]{}<>\n]|\\.){1,60}?)[ \t]*:[ \t]*")
_YARN_MARKUP = re.compile(r"(?<!\\)\[[^\[\]\n]*\]")

def yarn_kind(names):
    """"loc" (a Localization string table) / "project" (a YarnProject) / None for a MonoBehaviour layout."""
    if "_stringTable" in names and "_LocaleCode" in names: return "loc"
    if "baseLocalization" in names and "localizations" in names: return "project"
    return None

def yarn_ref(obj, fid, pid):
    """A Localization asset's identity across units: "<its file's name>:<path id>" — of `obj`'s own file (fid 0) or the
    file its PPtr points into (a project and its tables may sit in different bundles)."""
    try:
        f = obj.assets_file
        name = f.name if not fid else f.externals[fid - 1].path
    except Exception: return None
    base = str(name).replace("\\", "/").rsplit("/", 1)[-1].lower()
    return f"{base}:{pid}" if pid else None

def yarn_split(text):
    """(speaker or "", the line without its "Character: " prefix) — Yarn's own rule: the first unescaped colon."""
    m = _YARN_SPEAKER.match(text)
    if not m or not m.group(1).strip(): return "", text
    return m.group(1).strip(), text[m.end():]

def yarn_keep(text):
    """A line with a letter once its markup, tags and placeholders are gone ("[silent/]...", "{0}" are not text)."""
    plain = _YARN_MARKUP.sub("", re.sub(r"<[^<>]*>|\{[^{}]*\}", "", text))
    return any(c.isalpha() for c in plain)

def _yarn_pick(mine, base, source, prefer_en=False):
    """A project's source table: raw_lang.pick_language over its tables' codes (the request, English) — else its base
    localization, the developer's own, when that isn't Russian — else the first table that isn't Russian; or None."""
    coded = [lc for lc in mine if lc.get("code")]
    code = pick_language([lc["code"] for lc in coded], source, prefer_en)
    pick = next((lc for lc in coded if lc["code"] == code), None) if code else None
    if pick is not None and lang_base(code) in (lang_base(source), "en"): return pick
    if base is not None and not is_russian(base.get("code")) and not russian_texts(base.get("values") or []): return base
    return pick

def yarn_lines(locs, projects, source, prefer_en=False, used=None):
    """Yarn Spinner's lines in the source language → ([(group, [(line id, text, speaker)])], {codes}, {other-language
    texts}). locs: [{id, name, code, keys, values}] — every Localization asset; projects: [{name, base, locs}] (ids of
    the Localization assets each YarnProject lists). A project's source is its asset in the source language (English
    first when the request was the server's guess), else its base localization, never a Russian one (_yarn_pick); an
    asset no project lists is a group of its own ("Yarn Spinner"). `used` (a Counter) gets each picked table's code and
    its line count."""
    src = lang_base(source) or "en"; by_id = {lc["id"]: lc for lc in locs}; owner = {}
    for p in projects:
        for i in [p.get("base")] + list(p.get("locs") or []):
            if i in by_id: owner.setdefault(i, p)
    if prefer_en and any(lc["id"] not in owner and lang_base(lc["code"]) == "en" for lc in locs): src = "en"
    groups = collections.OrderedDict(); chosen = set()
    for p in projects:
        mine = [by_id[i] for i in dict.fromkeys([p.get("base")] + list(p.get("locs") or [])) if i in by_id and owner.get(i) is p]
        pick = _yarn_pick(mine, by_id.get(p.get("base")), source, prefer_en)
        if pick is not None and pick["id"] not in chosen: chosen.add(pick["id"]); groups.setdefault(p.get("name") or YARN_FILE, []).append(pick)
    for lc in locs:                                   # Localization assets no YarnProject here lists
        if lc["id"] not in owner and lang_base(lc["code"]) == src: chosen.add(lc["id"]); groups.setdefault(YARN_FILE, []).append(lc)
    codes = {lc["code"] for lc in locs if lc.get("code")}
    foreign = {v for lc in locs if lc["id"] not in chosen for v in lc["values"] if isinstance(v, str) and v.strip()}
    out = []
    for name, picks in groups.items():
        rows, seen = [], set()
        for lc in picks:
            n = len(rows)
            for k, v in zip(lc["keys"], lc["values"]):
                if not (isinstance(k, str) and k and isinstance(v, str)) or k in seen: continue
                who, text = yarn_split(v)
                if yarn_keep(text): seen.add(k); rows.append((k, text, who))
            if used is not None and lc.get("code") and len(rows) > n: used[lc["code"]] += len(rows) - n
        if rows: out.append((name, rows))
    return out, codes, foreign

# ── PlayMaker (Blue Prince, Firewatch): an FSM's states hold their actions' parameters in ActionData — parallel lists
# (actionNames, actionStartIndex → paramName / paramDataType / paramDataPos) over one list per type. Text is in the
# STRING parameters (FsmString, string, a string FsmVar, a SetProperty's string) and the FSM's string variables; the
# states, events and variables are designer names (why walking PlayMakerFSM's fields was never field text). Each string
# becomes a field path — PlayMakerFSM.<action>.<param>, PlayMakerFSM.variables.<name> — judged like any other field. ──
_PM_STRING, _PM_FSMVAR, _PM_FSMPROPERTY, _PM_FSMSTRING = 3, 39, 36, 18    # HutongGames.PlayMaker.ParamDataType
_PM_VAR_STRING = 4                                                         # VariableType.String (an FsmVar's type)
PM_CLASS = "PlayMakerFSM"
# parameters that name things (an FSM, a variable, an event, a tag, an array list, a save key), compare against a value
# or are notes for the designer ("variable" is NOT one: ArrayListAdd's value — Blue Prince's 36 e-mails)
_PM_ID_PARAM = re.compile(r"name$|tag$|id$|event$|path|^(reference\w*|compareTo|containsString|replace|with|key|layer|trigger|"
                          r"format|namedColor|namedTexture|comment|descriptionArea|encryptionPassword)$", re.I)

def playmaker_fsm(names, cls):
    """A PlayMakerFSM component or an FsmTemplate asset (both keep their machine in `fsm`)."""
    return "fsm" in names and (cls == "PlayMakerFSM" or cls.endswith(".FsmTemplate"))

def playmaker_strings(fsm, cls=PM_CLASS):
    """[(field path, string)] of one FSM: its actions' string parameters and its string variables."""
    out = []
    if not isinstance(fsm, dict): return out
    for v in ((fsm.get("variables") or {}).get("stringVariables") or []):
        if isinstance(v, dict) and isinstance(v.get("name"), str) and isinstance(v.get("value"), str) and v["value"].strip():
            out.append((f"{cls}.variables.{v['name']}", v["value"]))
    for st in fsm.get("states") or []:
        ad = st.get("actionData") if isinstance(st, dict) else None
        if not isinstance(ad, dict): continue
        acts = ad.get("actionNames") or []; starts = ad.get("actionStartIndex") or []
        pn, pt, pp = ad.get("paramName") or [], ad.get("paramDataType") or [], ad.get("paramDataPos") or []
        fstr, strs = ad.get("fsmStringParams") or [], ad.get("stringParams") or []
        fvar, fprop = ad.get("fsmVarParams") or [], ad.get("fsmPropertyParams") or []
        end = min(len(pn), len(pt), len(pp))
        for i, an in enumerate(acts):
            if not isinstance(an, str) or i >= len(starts): continue
            action = an.split(",", 1)[0].rsplit(".", 1)[-1]
            param = ""
            for j in range(starts[i], min(starts[i + 1] if i + 1 < len(starts) else end, end)):
                if pn[j]: param = pn[j]              # an array's elements follow its own entry, unnamed
                t, p, val, sub = pt[j], pp[j], None, ""
                if not isinstance(p, int) or p < 0 or _PM_ID_PARAM.search(param): continue
                if t == _PM_FSMSTRING and p < len(fstr):
                    x = fstr[p]; val = x.get("value") if isinstance(x, dict) and not x.get("useVariable") else None
                elif t == _PM_STRING and p < len(strs): val = strs[p]
                elif t == _PM_FSMVAR and p < len(fvar):
                    x = fvar[p]
                    if isinstance(x, dict) and not x.get("useVariable") and x.get("type") == _PM_VAR_STRING: val = x.get("stringValue")
                elif t == _PM_FSMPROPERTY and p < len(fprop):
                    x = fprop[p]; sp = x.get("StringParameter") if isinstance(x, dict) else None
                    if isinstance(sp, dict) and not sp.get("useVariable"): val, sub = sp.get("value"), f".{x.get('PropertyName') or ''}"
                if isinstance(val, str) and val.strip(): out.append((f"{cls}.{action}.{param}{sub}", val))
    return out

# ── Generic field text: every string of every readable MonoBehaviour, with its field path ("QuestData.objectiveText",
# "vgLocalizedDataResource.allLocalizedStrings[].english"). A path is TEXT when its values read like sentences — the
# path decides, so dialogue in a custom ScriptableObject is exact while animation, event and method names next to it
# (word-like, never sentences) stay out. Replaces the raw scan wherever a layout exists; JSON kept in a string field
# (NodeCanvas graphs, serializer blobs) is walked as well ("…_serializedGraph@json.nodes[].statement._text"). ──
FIELDS_OTHER = "Other fields"
_WALK_SKIP = {"m_GameObject", "m_Script", "m_EditorClassIdentifier", "m_ObjectHideFlags", "m_CorrespondingSourceObject",
              "m_PrefabInstance", "m_PrefabAsset", "m_PrefabParentObject", "m_PrefabInternal", "m_EditorHideFlags"}
# Data that is never shown text even when its strings look like words (controller maps, audio and sprite tables)
_FIELD_SKIP_CLASS = re.compile(r"^(Rewired\.|HutongGames\.|PlayMakerFSM$|PlayMaker|TMPro\.TMP_(Sprite|Font)Asset|"
                               r"UnityEngine\.(Rendering|Timeline|Audio|InputSystem|EventSystems)\.|Doozy\.Engine\.(Soundy|UI\.Animation)|"
                               r"E7\.Introloop|DarkTonic\.MasterAudio|SuperTiled2Unity|AK\.|Ak[A-Z]|Sirenix\.|DG\.Tweening|"
                               r"Unity\.VisualScripting\.|Bolt\.|Ludiq\.|SRDebugger\.)")
_TEXT_FIELD = re.compile(r"text|desc|title|caption|label|dialog|line|subtitle|tooltip|hint|prompt|lore|story|quote|"
                         r"speech|display ?name|header|body|content|objective|flavou?r|bio|greeting|question|answer", re.I)
_JUNK_FIELD = re.compile(r"comment|note|id$|key|guid|path|url|uri|event|method|anim|sound|sfx|vfx|audio|state(?!ment)|tag|layer|fungus|"
                         r"scene|prefab|asset|file|font|sprite|icon|shader|material|clip|trigger|variable|condition|script|"
                         r"command|action|json|param|bus|bank|class|type|format|code|editor|internal|gameobject", re.I)
# Notes for developers read like sentences but are never shown: a field or class named for them is never "auto".
_DEV_FIELD = re.compile(r"^(m_|_)?(dev|developer|debug|editor|inspector|internal)|comment|^(m_|_)?notes?$|todo|readme", re.I)
_DEV_CLASS = re.compile(r"(^|\.)(\w*Comments?(Component)?|\w*(Inspector|Dev|Editor|Debug)Notes?\w*|\w*Readme)$")
# A string in another script (Cyrillic, CJK, kana, Hangul, Thai, Arabic, Hebrew) is text, never an identifier —
# counted as text-like for a path even though raw_translatable rejects long unspaced CJK lines.
_NONLATIN = re.compile(r"[\u0400-\u04FF\u0590-\u06FF\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]{2,}")
_NUMBERED = re.compile(r"\s*\d+\s*[:.)]\s")                      # "14: Mischievious Mechanic", "4. Mainframe"
# A string wrapper's own name says nothing: Pixel Crushers' StringField keeps it in m_text — "m_id.m_text" (a quest
# node id: "Talk to Wade") vs "m_displayName.m_text". Judge the field that holds the wrapper.
_LEAF_WRAP = {"m_text", "text", "value", "m_value", "stringval", "_text", "m_string", "str", "val"}

def walk_strings(v, path, out, idx=None):
    """Append (field path, string) for every non-empty string leaf; arrays are "[]", JSON strings "@json". Given `idx`
    (a tuple, `()` at the top), each entry also carries the string's place in every array on its path:
    (path, string, (i, j…)) — list_languages reads a language from it."""
    if isinstance(v, str):
        if not v.strip(): return
        s = v.lstrip()
        if s[:1] in "{[" and len(s) > 20:
            try: j = json.loads(s)
            except (ValueError, RecursionError): j = None
            if isinstance(j, (dict, list)):
                # a JSON nested past Python's recursion limit is a plain string: its RecursionError (not a ValueError)
                # skipped the whole unit (inventory 20)
                sub = []
                try: walk_strings(j, path + "@json", sub, idx)
                except RecursionError: sub = None
                if sub is not None: out.extend(sub); return
        out.append((path, v) if idx is None else (path, v, idx))
    elif isinstance(v, dict):
        for k, x in v.items():
            if k not in _WALK_SKIP: walk_strings(x, f"{path}.{k}", out, idx)
    elif isinstance(v, (list, tuple)):
        p = path + "[]"
        if idx is None:
            for x in v: walk_strings(x, p, out)
        else:
            for i, x in enumerate(v): walk_strings(x, p, out, idx + (i,))

DEFAULT_STRATEGIES = [{"type": "unity-localization"}, {"type": "i2"}, {"type": "dialogue-system"}, {"type": "text-table"},
                      {"type": "fungus"}, {"type": "yarn-spinner"}, {"type": "playmaker"}, {"type": "textasset-csv"}]

def read_config(path):
    """(the extraction config — a dict —, its strategies). A file that isn't a JSON object reads as no config, a strategy
    that isn't an object with a "type" is left out, with a note on stderr: a list config or a typeless strategy ended the
    run with a traceback and no RESULT (inventory 20). No strategies left → the defaults."""
    cfg = {}
    if path and os.path.exists(path):
        try: cfg = json.load(open(path, encoding="utf-8-sig"))   # a BOM (Notepad) silently dropped the config (inventory 20 #8)
        except Exception: cfg = {}
    if not isinstance(cfg, dict):
        sys.stderr.write(f"[extract] the config is not a JSON object ({type(cfg).__name__}) - ignored\n"); cfg = {}
    given = cfg.get("strategies") if isinstance(cfg.get("strategies"), list) else []
    strategies = [s for s in given if isinstance(s, dict) and isinstance(s.get("type"), str)]
    if len(strategies) < len(given): sys.stderr.write(f"[extract] {len(given) - len(strategies)} strategies without a \"type\" - left out\n")
    return cfg, strategies or [dict(s) for s in DEFAULT_STRATEGIES]

_POS_MIN = 20          # guessed texts a place needs before it counts as a language (list_languages)
_POS_CAP = 8           # places kept per text: a text repeated all over a table needs only a few to be judged

def list_languages(seen, source, guess=guess_lang):
    """One array level of a field path ordered by LANGUAGE — Cuphead's Localization keeps each term's translations as
    `translations[i]`, language i (English 0, French 1, … 12 in all) — as (level, {place: language}), else None.
    `seen` = {text: its index tuples (walk_strings)}. A place is a language when ≥ _POS_MIN of its texts are guessed
    and ≥ 80 % of those guess one language; the level counts once the source and another language each own a place.
    A level of strings in one language (a dialogue list) or of mixed ones (Skul's `strings[]` under its per-language
    `_stringsByLanguage[]`) owns no places."""
    src = lang_base(source) or "en"
    guesses = {t: guess(t) for t in seen}
    depth = max((len(i) for ps in seen.values() for i in ps), default=0)
    for lv in range(depth):
        votes = collections.defaultdict(collections.Counter)
        for t, ps in seen.items():
            g = guesses[t]
            if g:
                for i in {p[lv] for p in ps if len(p) > lv}: votes[i][g] += 1
        langs = {}
        for i, c in votes.items():
            n = sum(c.values()); top, k = c.most_common(1)[0]
            if n >= _POS_MIN and k >= 0.8 * n: langs[i] = top
        if src in langs.values() and len(set(langs.values())) >= 2: return lv, langs
    return None

_OTHER_SCRIPT_SRC = {"zh", "ja", "ko", "th", "ar", "he", "fa", "el", "hi", "uk", "bg", "sr", "be", "mk", "kk", "ka", "hy"}

def position_verdict(pl, places, src, text=""):
    """A text's language by its places in a language-ordered level (list_languages): True at a source place (whatever
    the word guess says: "Mausoleum", SANABI's "What terrorism?" read as French), False when every place is another
    language's, None — the word guess decides — otherwise: a place no language owns, or another script at the source
    place of a Latin-script source (SANABI keeps 15 Chinese lines in some English slots)."""
    if not pl or not places: return None
    lv, langs = pl
    at = {p[lv] for p in places if len(p) > lv}
    if not at: return None
    if any(langs.get(i) == src for i in at):
        return None if src not in _OTHER_SCRIPT_SRC and _NONLATIN.search(text or "") else True
    if all(i in langs for i in at): return False
    return None

def field_path_status(path, values, trans, texts, nonlatin=0, langs=0):
    """"auto" (extracted), "candidate" (offered to the user) or None, from a path's statistics: values = non-empty
    strings seen, trans = how many passed raw_translatable, nonlatin = other-script strings (text, not IDs), texts =
    its distinct translatable strings, langs = how many OTHER languages its texts are in (path_langs)."""
    if not texts or not values: return None
    ratio = (trans + nonlatin) / values
    sent = sum(1 for t in texts if raw_sentence(t)) / len(texts)
    segs = [re.sub(r"\[\]|@json", "", x) for x in path.split(".")[1:]]   # field names below the class
    name = segs[-1] if segs else ""
    if name.lower() in _LEAF_WRAP and len(segs) >= 2: name = segs[-2]
    if _DEV_FIELD.search(name): return "candidate" if len(texts) >= 3 else None
    if ratio >= 0.3 and sent >= 0.5: return "auto"
    numbered = sum(1 for t in texts if _NUMBERED.match(t)) / len(texts)   # "50: Steamtown Shopkeeper" = editor labels
    if (ratio >= 0.8 and len(texts) >= 2 and numbered < 0.3 and _TEXT_FIELD.search(name)
            and not _JUNK_FIELD.search(name)):
        return "auto"
    # every language of a game in one array (SANABI's UI texts: menus are mostly words) = a loc table. It still needs
    # some sentences and a text-ish name: Skul's behaviour "_tag"s and Nine Sols' animation states have none.
    if ratio >= 0.5 and len(texts) >= 10 and langs >= 2 and sent >= 0.25 and not _JUNK_FIELD.search(name): return "auto"
    if ratio >= 0.5 and len(texts) >= 3: return "candidate"
    return None

_COL_SUFFIX = re.compile(r"^(.*?[a-z0-9])([A-Z][a-z]{1,2}(?:[A-Z][a-z]{1,2})?)$")      # titleEn, descriptionPtBr

def column_lang(name):
    """(base, language) of a field NAMED for a language — "en", "English", "titleEn" → ("", "en") / ("title", "en") —
    or None."""
    bare = re.sub(r"\[\]|@json", "", name)
    if len(bare) <= 12:
        lang = label_lang(bare)
        if lang: return "", lang
    m = _COL_SUFFIX.match(bare)
    if m:
        lang = label_lang(re.sub(r"(?<=[a-z])(?=[A-Z])", "-", m.group(2)))         # PtBr → Pt-Br
        if lang: return m.group(1), lang
    return None

def path_langs(texts, source, nonlatin=0):
    """How many languages other than the source a path's texts are in — each needs ≥ 3 texts and ≥ 5 % of them (a
    stray "Attack" guessed as some language proves nothing); other-script strings count as one when ≥ 10 %."""
    src = lang_base(source) or "en"
    texts = list(texts)
    seen = collections.Counter(guess_lang(t) for t in texts)
    floor = max(3, 0.05 * len(texts))
    return sum(1 for lang, n in seen.items() if lang and lang != src and n >= floor) + (1 if nonlatin >= max(3, 0.1 * len(texts)) else 0)

def name_lang(name):
    """The language an object's NAME declares — by suffix ("RomayaTotemsIsland_IT", "Menu_en", "Strings (fr)",
    "Map_zhCN") or as the whole name (Yarn Spinner's per-language Localization assets "en", "ja", "pt-BR") — or None.
    Per-language ScriptableObjects (Sea of Stars' LocCategoryLanguage) say it no other way."""
    if not isinstance(name, str) or not name: return None
    whole = lang_base(name) if re.fullmatch(r"[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,4})?", name) else None
    if whole: return whole                                                   # ("Map_zhCN" has that shape too)
    m = re.search(r"[_\-\s(]([A-Za-z]{2,3}(?:[-_]?[A-Za-z]{2,4})?)\)?$", name)
    if not m: return None
    tok = re.sub(r"(?<=[a-z])(?=[A-Z])", "-", m.group(1))                  # zhCN → zh-CN
    return label_lang(tok)

def _glob_any(path, pats):
    return any(fnmatch.fnmatchcase(path, p) for p in pats or [])

EMPTY_PART = {"ul": {}, "i2": {}, "ta": {}, "custom": {}, "ds": {}, "langs": [], "systems": [], "ui": [], "foreign": [], "raw": {},
              "fungus": [], "gstat": {}, "gtext": {}, "gidx": [], "i2names": [], "ink": [], "picks": {}, "dsdbs": []}

# Units of work (unity_common.asset_units): a loose asset file, or one inner file of data.unity3d read in place.
# Worker RAM for one inner file: it sits in memory unpacked, and parsing + the raw scan take ~3.5–4.6× its size on top
# of a ~130 MB worker (measured: PEAK level10 167 MB → +574..764 MB; Nine Sols level86 102 MB → +280 MB).
INNER_RAM_FACTOR, WORKER_BASE_RAM = 5, 150 * 1024**2

def unit_ram(unit):
    """RAM one worker needs for this unit. A loose UnityFS bundle is loaded whole AND unpacked (an LZ4 bundle is several
    times its size on disk — SANABI peaked at 37.7 GB with 23 workers sized by file size), so it counts like an inner
    file: its header's unpacked size × INNER_RAM_FACTOR. Other loose files keep the historical estimate (their size)."""
    if not isinstance(unit, str):
        return INNER_RAM_FACTOR * unit[2] + WORKER_BASE_RAM
    unpacked = bundle_uncompressed_size(unit)
    return INNER_RAM_FACTOR * unpacked + WORKER_BASE_RAM if unpacked else unit_size(unit)


def process_file_safe(task):
    """process_file, but one unreadable asset file costs its own strings — never the whole extraction. The part
    carries its unit's index (task[-1]): ordered output (Fungus lines, field text) must not depend on which worker
    finished first."""
    try: part = process_file(task)
    except Exception as e:
        sys.stderr.write(f"[extract] skipped {unit_name(task[0])}: {type(e).__name__}: {str(e)[:160]}\n")
        part = dict(EMPTY_PART)
    part["unit"] = task[-1]
    return part

def _run_unit(task, markdir):
    """Pool entry: a marker file says "this unit is running" until it returns — what pins a dead worker on a unit."""
    mark = os.path.join(markdir, str(task[-1]))
    try: open(mark, "w").close()
    except OSError: pass
    part = process_file_safe(task)
    try: os.remove(mark)
    except OSError: pass
    return part

def _pool_round(tasks, workers, initargs, on_part, markdir):
    """Run tasks in a fresh process pool. → (tasks not finished, tasks that were running when a worker died).
    A native crash (UnityPyBoost segfaults on some data) used to hang multiprocessing.Pool forever."""
    from concurrent.futures import ProcessPoolExecutor, as_completed
    from concurrent.futures.process import BrokenProcessPool
    for n in os.listdir(markdir): os.remove(os.path.join(markdir, n))
    left = {t[-1]: t for t in tasks}; broke = False
    with ProcessPoolExecutor(max_workers=workers, initializer=_init_worker, initargs=initargs) as ex:
        futs = {ex.submit(_run_unit, t, markdir): t[-1] for t in tasks}
        for fu in as_completed(futs):
            try: part = fu.result()
            except BrokenProcessPool: broke = True; break
            left.pop(futs[fu], None); on_part(part)
    if not broke: return [], []
    running = {int(n) for n in os.listdir(markdir) if n.isdigit()}
    return [t for i, t in left.items() if i not in running], [t for i, t in left.items() if i in running]

def run_units(tasks, workers, initargs, on_part):
    """All tasks through worker processes, surviving dead workers: units running when a worker died are re-run one at
    a time (so the culprit is known), a culprit once more without field reading, then skipped (logged)."""
    import tempfile, shutil
    markdir = tempfile.mkdtemp(prefix="lf-units-")
    try:
        remaining, suspects = sorted(tasks, key=lambda t: -unit_size(t[0])), []   # big units first: better packing
        while remaining:
            remaining, sus = _pool_round(remaining, workers, initargs, on_part, markdir)
            suspects += sus
        for t in suspects:
            _, crashed = _pool_round([t], 1, initargs, on_part, markdir)
            if not crashed: continue
            sys.stderr.write(f"[extract] {unit_name(t[0])} crashed a worker — retrying without field text\n")
            _, crashed = _pool_round([t[:-2] + (False, t[-1])], 1, initargs, on_part, markdir)
            if crashed:
                sys.stderr.write(f"[extract] {unit_name(t[0])} crashed again — skipped\n")
                part = dict(EMPTY_PART); part["unit"] = t[-1]; on_part(part)
    finally:
        shutil.rmtree(markdir, ignore_errors=True)

def process_file(task):
    """Process ONE asset file; returns partial dicts. Module-level for multiprocessing."""
    import UnityPy
    f, source, strategies, data_dir, gen_enabled, uc_key, ui_text_on, raw_on, fields_on, _unit = task
    if uc_key:
        # UnityCN archive decryption — set per worker (workers are separate processes, the key is a global).
        try: UnityPy.set_assetbundle_decrypt_key(uc_key)
        except Exception as e: sys.stderr.write(f"[extract] UnityCN key error: {e}\n")
    types = {s["type"] for s in strategies}
    csv_st = [s for s in strategies if s["type"] == "textasset-csv"]
    json_st = [s for s in strategies if s["type"] == "textasset-json"]
    mb_st = [s for s in strategies if s["type"] == "monobehaviour"]
    ul = {}; i2 = {}; ta = {}; custom = collections.defaultdict(dict); csv_langs = set()  # ul: code -> coll -> {id:text}
    ds = collections.defaultdict(dict); langs = set(); systems = []; ui = set(); foreign = set(); raw = {}; i2names = set()
    i2meta = {}; dsmeta = collections.defaultdict(dict)     # context for the translator: {term|key: {speaker, max, note…}}
    picks = collections.Counter()                          # the language each reader really read → its lines (main())
    dsdbs = set()                                          # every Dialogue System database read, by name
    prefer_en = _PREFER_EN[0]
    def found(name):
        if name not in systems: systems.append(name)
    try: env = load_unit(f, data_dir)
    except Exception as e:
        if not isinstance(f, str): sys.stderr.write(f"[extract] {unit_name(f)}: {type(e).__name__}: {str(e)[:160]}\n")
        return dict(EMPTY_PART)
    tcache = {}                                       # id(serialized_type) → layout: one script per type (checked)
    fung = []; gstat = {}; gtext = {}; gidx = {}; tmemo = {}; gos = {}; chars = {}   # gidx: (path, text) → its places
    def raw_scan(o):                                  # raw byte scan: unreadable objects, reader data, skipped classes
        if not raw_on: return
        try: data = o.get_raw_data()
        except Exception: data = None
        if data:
            for txt, label in scan_raw_strings(data): raw.setdefault(txt, set()).add(label)
    def mb_tt(o, lay):                                # a MonoBehaviour's dict through its layout, or None
        names_, node_, sc_, kind_ = lay
        try:
            if kind_ == "embedded": return read_embedded(o)
            if kind_ == "generated": return read_generated(o, node_)
        except Exception: pass
        return None
    def character_name(o, pptr):                      # Fungus Say.character → Character.nameText (for the string id)
        key = (pptr.get("m_FileID"), pptr.get("m_PathID"))
        if key not in chars:
            target = resolve_pptr(o, pptr.get("m_FileID"), pptr.get("m_PathID")); name = ""
            if target is not None:
                tt_ = mb_tt(target, _mb_layout(target, data_dir, False))
                name = (tt_ or {}).get("nameText") or ""
            chars[key] = name if isinstance(name, str) else ""
        return chars[key]
    def field_strings(cls, out, olang):               # field text: each (path, string[, places]) into the path statistics
        for e in out:
            path, v = e[0], e[1]
            s = gstat.get(path)
            if s is None: s = gstat[path] = [0, 0, 0]
            s[0] += 1
            ok = tmemo.get(v)
            if ok is None: ok = tmemo[v] = raw_translatable(v)
            if ok:
                s[1] += 1
                gtext.setdefault(cls, {}).setdefault((path, v), olang)
                if len(e) > 2 and e[2]:
                    ps = gidx.setdefault((path, v), set())
                    if len(ps) < _POS_CAP: ps.add(e[2])
            elif _NONLATIN.search(v): s[2] += 1
    ink = []                                          # compiled ink stories: read on the Node side (src/ink/json.mjs)
    yarn_locs, yarn_projects = [], []                 # Yarn Spinner string tables and projects: joined in main()
    for obj in env.objects:
        tn = obj.type.name
        if tn == "TextAsset":
            raw_scan(obj)
            nm_, txt_ = textasset_text(obj)
            if txt_ and txt_.lstrip().startswith('{"inkVersion"'): ink.append({"name": nm_ or "", "text": txt_})
        if tn == "MonoBehaviour":
            st = obj.serialized_type
            lay = tcache.get(id(st)) if st is not None else None
            if lay is None:
                lay = _mb_layout(obj, data_dir, gen_enabled)
                if st is not None: tcache[id(st)] = lay
            names, nodes, sc, kind = lay
            if kind == "notext": continue             # its layout has no string field at all
            if kind == "none": raw_scan(obj); continue
            # The readers' own objects are raw-scanned too, as before field text: their sentences outside the fields a
            # reader takes (Dialogue System "Sequence" barks in Chained Echoes) reach the raw extras, minus known texts.
            if reader_owned(names): raw_scan(obj)
            def _tt():
                if nodes is None: return read_embedded(obj)
                if sc and sc[1] not in _KNOWN and data_dir in _WTREES:     # custom class: retry the other backend
                    tt = _WTREES[data_dir].read(obj, *sc)
                    if tt is None: raise ValueError("generated type tree does not fit")
                    return tt
                return read_generated(obj, nodes)
            if "unity-localization" in types and "m_TableData" in names and "m_LocaleId" in names:
                if ul_asset_table(sc and sc[1]): continue                     # not even read
                try: tt = _tt()
                except Exception: continue
                ents = ul_string_entries(tt, sc and sc[1])
                if ents is None: continue
                code = (tt.get("m_LocaleId") or {}).get("m_Code") or "?"   # collect ALL locales (case as-is)
                found("Unity Localization")
                nm = tt.get("m_Name") or "Table"; coll = nm
                for sfx in ("_" + code, "_" + code.lower(), "_" + code.upper()):
                    if nm.endswith(sfx): coll = nm[:-len(sfx)]; break
                ul.setdefault(code, {}).setdefault(coll, {}).update(ents)
                continue
            if "i2" in types and (("mTerms" in names and "mLanguages" in names) or "mSource" in names):
                try: src = i2_source_data(_tt())
                except Exception: continue
                if src is None: continue
                rows, other, names = read_i2(src, source, prefer_en, picks)
                i2.update(rows); foreign.update(other); i2names.update(names); langs.update(i2_languages(src["mLanguages"]))
                i2meta.update(i2_meta(src))
                found("I2 Localization")
                continue
            if "dialogue-system" in types and "conversations" in names and "actors" in names:
                try: tt = _tt()
                except Exception: continue
                db = tt.get("m_Name") or "Dialogue Database"; dsdbs.add(db)
                backup = bool(DS_BACKUP.search(db))     # the editor's backup copy: main() keeps it only without its original
                rows, db_langs, other = read_dialogue_db(tt, source, prefer_en, None if backup else picks); foreign.update(other)
                if rows:
                    for k, v in rows.items():                       # every database repeats the actor list
                        if k.startswith("actor:") and not backup: ds[DS_ACTORS].setdefault(k, v)
                        else: ds[db][k] = v
                    dsmeta[db].update(dialogue_meta(tt, source, prefer_en))
                    langs.update(db_langs)
                    found("Dialogue System")
                continue
            if "text-table" in types and "m_fieldValues" in names and "m_languageKeys" in names:
                try: tt = _tt()
                except Exception: continue
                rows, tt_langs, other = read_text_table(tt, source, prefer_en, picks); foreign.update(other)
                if rows:
                    ds[tt.get("m_Name") or "Text Table"].update(rows); langs.update(tt_langs)
                    found("Pixel Crushers Text Table")
                continue
            yk = yarn_kind(names) if "yarn-spinner" in types else None
            if yk:
                try: tt = _tt()
                except Exception: continue
                if yk == "loc":
                    tab = tt.get("_stringTable") or {}
                    ks, vs = tab.get("keys") or [], tab.get("values") or []
                    if ks and len(ks) == len(vs):
                        yarn_locs.append({"id": yarn_ref(obj, 0, obj.path_id), "name": tt.get("m_Name") or "",
                                          "code": tt.get("_LocaleCode") or "", "keys": list(ks), "values": list(vs)})
                        found("Yarn Spinner")
                else:
                    ref = lambda p: yarn_ref(obj, (p or {}).get("m_FileID"), (p or {}).get("m_PathID"))
                    yarn_projects.append({"name": tt.get("m_Name") or "", "base": ref(tt.get("baseLocalization")),
                                          "locs": [ref(p) for p in tt.get("localizations") or []]})
                continue
            if ui_text_on:
                fld = ui_text_field(names)
                if fld:
                    try: v = _tt().get(fld)
                    except Exception: continue
                    if isinstance(v, str) and v.strip(): ui.add(v)
                    continue
            handled = False
            for st in mb_st:
                ef = st.get("entriesField")
                if ef and ef in names:
                    try: tt = _tt()
                    except Exception: continue
                    if st.get("localeField") and st.get("localeValue") is not None and getpath(tt, st["localeField"]) != st["localeValue"]: continue
                    fname = st.get("file") or tt.get("m_Name") or "Custom"
                    for e in (tt.get(ef) or []):
                        if not isinstance(e, dict): continue
                        k = getpath(e, st.get("keyField", "")) if st.get("keyField") else None
                        v = getpath(e, st.get("valueField", "")) if st.get("valueField") else None
                        if k and isinstance(v, str) and v: custom[fname][str(k)] = v
                    found("Custom MonoBehaviour"); handled = True
            if handled or reader_owned(names): continue   # a reader's data (even one a config turned off) is never re-walked
            fk = fungus_kind(names) if "fungus" in types else None
            if fk:
                tt = mb_tt(obj, lay)
                if tt is None: continue
                if fk == "character":                   # (Fungus' default placeholder is "Character Name")
                    nm = tt.get("nameText")
                    if isinstance(nm, str) and any(c.isalpha() for c in nm) and nm.strip().lower() != "character name":
                        fung.append(("", 0, f"CHARACTER.{nm}", nm))
                    continue
                go = (tt.get("m_GameObject") or {}).get("m_PathID")
                if go not in gos: gos[go] = _go_name(obj, tt.get("m_GameObject") or {})
                flow = gos[go]
                if fk == "command":                     # SetText / Write: StringData {stringRef, stringVal} shown in UI
                    sv = tt.get("text")
                    sv = sv.get("stringVal") if isinstance(sv, dict) else None
                    if isinstance(sv, str) and any(c.isalpha() for c in sv):
                        fung.append((flow, tt.get("itemId") or 0, f"{(sc or ('', 'COMMAND'))[1].rsplit('.', 1)[-1].upper()}.{flow}.{tt.get('itemId')}", sv))
                    continue
                char = character_name(obj, tt.get("character") or {}) if fk == "say" else ""
                line = fungus_line(fk, tt, flow, char)
                if line:
                    fung.append((flow, tt.get("itemId") or 0, line[0], line[1])); found("Fungus")
                continue
            if not fields_on: raw_scan(obj); continue
            cls = sc[1] if sc else "(unknown script)"
            pm = "playmaker" in types and playmaker_fsm(names, cls)
            if (_FIELD_SKIP_CLASS.match(cls) or _DEV_CLASS.search(cls)) and not pm:
                raw_scan(obj); continue                   # never field text — the raw scan still sees it
            try: tt = _tt()
            except Exception: tt = None
            if not isinstance(tt, dict): raw_scan(obj); continue   # layout doesn't fit its bytes → the raw scan sees it
            if pm:                                        # its string parameters only, as field paths (no raw scan:
                field_strings(PM_CLASS, playmaker_strings(tt.get("fsm")), None)   # the rest is designer names
                found("PlayMaker"); continue
            out = []
            walk_strings(tt, cls, out, ())
            field_strings(cls, out, name_lang(tt.get("m_Name")))    # "…_IT": a per-language object
        elif tn == "TextAsset" and (csv_st or json_st):
            nm, txt = textasset_text(obj)
            if not txt or len(txt) < 20 or len(txt) > 30_000_000: continue
            for st in csv_st:
                if st.get("names") and not any(fnmatch.fnmatch(nm.lower(), p.lower()) for p in st["names"]): continue
                parsed = parse_csv(nm, txt, source, st, prefer_en, picks)
                if parsed:
                    entries, header_langs = parsed
                    ta.setdefault(nm, {}).update(entries); csv_langs.update(header_langs)
                    found("TextAsset CSV"); break
            for st in json_st:
                if st.get("names") and not any(fnmatch.fnmatch(nm.lower(), p.lower()) for p in st["names"]): continue
                parsed = parse_json(txt, source, st)
                if parsed: ta.setdefault(nm, {}).update(parsed); found("TextAsset JSON"); break
    # custom user "script" strategy: exec the snippet with (objects, emit, re, json, source). Additive; runs
    # on the USER's own machine over their own game → full builtins, no sandbox. emit(key, text) collects rows.
    for st in [s for s in strategies if s["type"] == "script"]:
        code = (st.get("code") or "").strip()
        if not code: continue
        fname = st.get("file") or "Script"
        def emit(k, v, _f=fname):
            if k is not None and isinstance(v, str) and v.strip(): custom[_f][str(k)] = v
        try:
            exec(code, {"objects": list(env.objects), "emit": emit, "re": re, "json": json, "source": source})
            if custom.get(fname): found("Custom script")
        except Exception as e:
            sys.stderr.write(f"[extract] script error in {unit_name(f)}: {type(e).__name__}: {str(e)[:140]}\n")
    return {"ul": {c: {k: dict(v) for k, v in colls.items()} for c, colls in ul.items()}, "i2": i2, "ta": ta,
            "custom": {k: dict(v) for k, v in custom.items()}, "ds": {k: dict(v) for k, v in ds.items()},
            "csv_langs": sorted(csv_langs), "langs": sorted(langs), "systems": systems, "ui": sorted(ui),
            "foreign": list(foreign), "raw": raw, "fungus": fung, "gstat": gstat,
            "gtext": {c: [[p, v, lab] for (p, v), lab in m.items()] for c, m in gtext.items()}, "i2names": list(i2names),
            "gidx": [[p, v, [list(i) for i in ps]] for (p, v), ps in gidx.items()],
            "i2meta": i2meta, "dsmeta": {k: dict(v) for k, v in dsmeta.items()}, "ink": ink,
            "yarn": {"locs": yarn_locs, "projects": yarn_projects}, "picks": dict(picks), "dsdbs": sorted(dsdbs)}

# ── loose per-language localization files (StreamingAssets/Localization/English.json, etc.) ──
# Many games keep loc as loose files (e.g. V Rising: {"nodes":[{"guid","text"}]} per language).
# UnityPy never sees these (they're not in bundles) → scan the filesystem directly. Precise, by-key.
LOC_DIR_HINTS = ("localization", "localisation", "locale", "locales", "languages", "lang", "i18n", "translation", "translations")
LANG_NAME2CODE = {
    "english": "en", "ukrainian": "uk", "german": "de", "french": "fr", "spanish": "es", "italian": "it",
    "russian": "ru", "japanese": "ja", "korean": "ko", "koreana": "ko", "polish": "pl", "brazilian": "pt-BR",
    "portuguese": "pt", "latam": "es-419", "schinese": "zh-Hans", "tchinese": "zh-Hant", "chinese": "zh",
    "thai": "th", "turkish": "tr", "vietnamese": "vi", "catalan": "ca", "hungarian": "hu", "dutch": "nl",
    "swedish": "sv", "czech": "cs", "romanian": "ro", "greek": "el", "danish": "da", "norwegian": "no",
    "finnish": "fi", "arabic": "ar",
}

def _lang_of_filename(name):
    base = os.path.splitext(os.path.basename(name))[0].strip().lower()
    for j in ("loc_", "lang_", "language_", "_loc", "_lang"): base = base.replace(j, "")
    if base in LANG_NAME2CODE: return LANG_NAME2CODE[base]
    # a real language's code (en, pt-BR, en_US → en-US) — not any short name: items.json was the language "items", and
    # en_US.json none (inventory 20 #6)
    if re.fullmatch(r"[a-z]{2,3}([-_][a-z0-9]{2,8})*", base) and lang_base(base): return base.replace("_", "-")
    return None

def _entry_kv(e):
    """Case-insensitive key/value pull from a loc entry dict (Guid/guid, Text/Value/text, …)."""
    low = {k.lower(): v for k, v in e.items() if isinstance(k, str)}
    k = low.get("guid") or low.get("key") or low.get("id") or low.get("term") or low.get("name")
    v = low.get("text") or low.get("value") or low.get("translation") or low.get("localized") or low.get("string")
    return k, v

def parse_loc_obj(obj):
    """Pull {key: text} from a parsed loc JSON: V Rising nodes, list-of-entries, or flat key→value.
    Field names matched case-insensitively (English.json uses Guid/Text, others use guid/text)."""
    out = {}
    if isinstance(obj, dict):
        lists = [obj[k] for k in obj if k.lower() in ("nodes", "entries", "terms", "strings", "data", "items") and isinstance(obj[k], list)]
        for arr in lists:
            for e in arr:
                if not isinstance(e, dict): continue
                k, v = _entry_kv(e)
                if k and isinstance(v, str) and v.strip(): out[str(k)] = v
            if out: return out
        flat = {k: v for k, v in obj.items() if isinstance(v, str) and v.strip()}
        if len(flat) >= 5: return flat
    elif isinstance(obj, list):
        for e in obj:
            if not isinstance(e, dict): continue
            k, v = _entry_kv(e)
            if k and isinstance(v, str) and v.strip(): out[str(k)] = v
    return out

def scan_loose_loc(data_dir, source, extra_dirs=None, prefer_en=False):
    """Per-language loc files in a localization folder → the project, or None (fewer than 5 lines). The source file:
    raw_lang.pick_language over the files' codes in sorted order (the request, English, the first that isn't Russian —
    only Russian → None); `source` in the result = the code read when it isn't the request's language."""
    roots = []
    for base in (os.path.join(data_dir, "StreamingAssets"), data_dir):
        if not os.path.isdir(base): continue
        for r, dirs, _ in os.walk(base):
            if r[len(base):].count(os.sep) > 4: dirs[:] = []; continue       # depth cap (keep it fast)
            if os.path.basename(r).lower() in LOC_DIR_HINTS: roots.append(r)
    for d in (extra_dirs or []):                          # user-added folders (Inspector block ③): scan them directly
        p = d if os.path.isabs(d) else os.path.join(data_dir, d)
        if os.path.isdir(p): roots.append(p)
    langs = {}
    for r in dict.fromkeys(roots):
        try: names = os.listdir(r)
        except Exception: continue
        for fn in names:
            p = os.path.join(r, fn)
            if not os.path.isfile(p) or not fn.lower().endswith((".json", ".csv")): continue
            code = _lang_of_filename(fn)
            if code: langs.setdefault(code, p)
    if not langs: return None
    src = (source or "en").lower()
    code = pick_language(sorted(langs), source, prefer_en)
    if code is None: return None
    if lang_base(code) and lang_base(code) != lang_base(source): src = code
    pick = langs[code]
    try: txt = open(pick, encoding="utf-8-sig").read()
    except Exception: return None
    ent = {}
    if pick.lower().endswith(".json"):
        try: ent = parse_loc_obj(json.loads(txt))
        except Exception: ent = {}
    else:
        # one language's file (en.csv: key,text) has no two language headers — named, so its column 1 is the text
        parsed = parse_csv(os.path.basename(pick), txt, src, {"names": [os.path.basename(pick)]})
        if parsed: ent = parsed[0]
    if len(ent) < 5: return None
    label = os.path.basename(os.path.dirname(pick)) or "Localization"
    files_out = [{"file": label, "entries": [{"key": k, "source": v, "target": ""} for k, v in ent.items()]}]
    return {"files": files_out, "locales": sorted(langs.keys()), "source": src, "system": "Loose JSON/CSV loc"}

# ── Team Cherry's own localization (Hollow Knight: Silksong) ──
# Every line is in Resources TextAssets "<LANG>_<sheet>" in resources.assets: base64 of AES-encrypted XML. Python has no
# AES of its own, so the chosen language's sheets go to Node as they are (`teamcherry` in the output), which decrypts and
# reads them (src/teamcherry/sheets.mjs) — as ink stories are handed over. The code is the game's LanguageCode: "EN",
# "ZH_TW" (a language + a region its enum has — so a sheet named "UI" keeps "EN_UI" English).
TC_REGIONS = {"AT", "LI", "CH", "LU", "US", "AU", "NZ", "ZA", "CB", "TT", "GB", "CA", "IE", "JM", "BZ", "MX", "CR", "DO", "CO",
              "AR", "CL", "PY", "SV", "NI", "GT", "PA", "VE", "PE", "EC", "UY", "BO", "HN", "PR", "BE", "TW", "HK", "CN", "SG",
              "BR", "MO", "FI", "SA", "EG", "DZ", "YE", "JO", "KW", "BH", "IQ", "MA", "LY", "OM", "SY", "LB", "AE", "QA"}
TC_NAME = re.compile(r"([A-Z]{2})_(.+)")
TC_B64 = re.compile(r"[A-Za-z0-9+/=\s]+")

def tc_sheet_name(name):
    """A Team Cherry sheet's TextAsset name → (its LanguageCode, the sheet) or None: "EN_Map Zones" → ("EN", "Map Zones"),
    "ZH_TW_Caravan" → ("ZH_TW", "Caravan")."""
    m = TC_NAME.fullmatch(name or "")
    if not m: return None
    r = TC_NAME.fullmatch(m.group(2))
    if r and r.group(1) in TC_REGIONS: return m.group(1) + "_" + r.group(1), r.group(2)
    return m.group(1), m.group(2)

def tc_locale(code):
    """The game's LanguageCode → a locale code: "EN" → "en", "ZH_TW" → "zh-TW"."""
    return code[:2].lower() + ("-" + code[3:] if len(code) > 2 else "")

def scan_teamcherry(data_dir, source, prefer_en=False):
    """Team Cherry's sheets → {"lang", "locales", "sheets": [{"sheet", "data"}]} of the chosen language, or None. Only a
    game with TeamCherry.Localization.dll (its own code, not a guess from names); a language needs 3 sheets that read as
    base64. The pick: raw_lang.pick_language over the codes sorted (the request, English…; never Russian)."""
    if not os.path.isfile(os.path.join(data_dir, "Managed", "TeamCherry.Localization.dll")): return None
    path = os.path.join(data_dir, "resources.assets")
    if not os.path.isfile(path): return None
    try:
        import UnityPy
        env = UnityPy.load(path)
    except Exception as e:
        sys.stderr.write(f"[extract] Team Cherry: resources.assets did not open ({e})\n"); return None
    by_lang = collections.defaultdict(dict)
    for obj in env.objects:
        if obj.type.name != "TextAsset": continue
        name, text = textasset_text(obj)
        nm = tc_sheet_name(name)
        if not nm or not text: continue
        t = text.strip()
        if len(t) >= 24 and TC_B64.fullmatch(t): by_lang[nm[0]][nm[1]] = t
    langs = {c: s for c, s in by_lang.items() if len(s) >= 3}
    code = pick_language(sorted(langs), source, prefer_en) if langs else None
    if code is None: return None
    return {"lang": code, "locales": sorted(tc_locale(c) for c in langs),
            "sheets": [{"sheet": s, "data": d} for s, d in sorted(langs[code].items())]}

def free_ram():
    """Available physical RAM in bytes (Windows + Linux), or None if unknown."""
    try:
        if sys.platform == "win32":
            import ctypes
            class MS(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                            ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                            ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                            ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                            ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]
            m = MS(); m.dwLength = ctypes.sizeof(MS)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)): return int(m.ullAvailPhys)
        else:
            with open("/proc/meminfo") as fh:
                for line in fh:
                    if line.startswith("MemAvailable:"): return int(line.split()[1]) * 1024
    except Exception: pass
    return None

def ram_reserve():
    """RAM left to the user (LOCAFORGE_RAM_RESERVE_GB, default 3 GB)."""
    try: return float(os.environ.get("LOCAFORGE_RAM_RESERVE_GB", "3")) * 1024**3
    except ValueError: return 3 * 1024**3

# data.unity3d ("compressed player data") is read IN PLACE: one unit per inner file that can hold text, only its blocks
# decompressed (unity_common.UnityFSFile) — Nine Sols reads 1.8 of its 28 GB, a 102 MB inner file at a time. A bundle
# that can't be read in place (UnityCN-encrypted, unknown layout) is loaded whole by UnityPy, which parses EVERY object:
# RAM ≈ 1.8–3× its uncompressed size (Nine Sols 28 GB → 49 GB, PEAK 4.3 → 12.7, Skul 0.7 → 1.6) — so that path is gated.
U3D_RAM_FACTOR = 3

def gate_unity3d(files, cfg):
    """Keep a whole-loaded data.unity3d only when loading it fits in free RAM (or a config names it). → (files, RAM need)."""
    forced = any("unity3d" in str(g).lower() for g in (cfg.get("files") or []) + (cfg.get("extraFiles") or []))
    out, need_total = [], 0
    avail, reserve = free_ram(), ram_reserve()
    for f in files:
        if os.path.basename(f).lower() != "data.unity3d": out.append(f); continue
        unc = bundle_uncompressed_size(f) or os.path.getsize(f) * 6        # no readable header → assume 6×
        need = U3D_RAM_FACTOR * unc + 300 * 1024**2
        if forced or (need <= avail - reserve if avail is not None else need <= 3 * 1024**3):
            out.append(f); need_total += need
        else:
            gb = lambda b: f"{b / 1024**3:.1f} GB"
            sys.stderr.write(f"[extract] skipped data.unity3d ({gb(unc)} unpacked): loading it needs ~{gb(need)} RAM, "
                             f"{gb(avail or 0)} free, {gb(reserve)} reserved — name it in the config's extraFiles to force\n")
    return out, need_total

def work_units(files, cfg):
    """Loose files stay paths; a data.unity3d becomes one unit per inner text file (unity_fs_text_nodes); bundles that
    can't be read in place go through gate_unity3d whole. → (units, RAM promised to whole-loaded bundles)."""
    units, inplace, whole = asset_units(files)
    gb = lambda b: f"{b / 1024**3:.2f} GB"
    for f, lay in inplace:
        inner = [u for u in units if not isinstance(u, str) and u[0] == f]
        sys.stderr.write(f"[extract] data.unity3d read in place: {len(inner)} of {len(lay['nodes'])} inner files, "
                         f"{gb(sum(u[2] for u in inner))} of {gb(sum(b[0] for b in lay['blocks']))} unpacked "
                         f"(textures/audio skipped)\n")
    kept, need = gate_unity3d(whole, cfg)
    return units + kept, need

def pick_workers(units, extra=0):
    """Worker count sized to FREE RAM, leaving the user a reserve. Each worker loads a whole unit (asset file / inner
    file), so peak ≈ workers × the largest unit's need (unit_ram). Weak machines collapse to 1 worker (slow but won't
    OOM). `extra` = RAM already promised elsewhere (a whole-loaded data.unity3d). Reserve: ram_reserve()."""
    cpu = max(1, (os.cpu_count() or 2) - 1)
    largest = 0
    for u in units:
        if isinstance(u, str) and os.path.basename(u).lower() == "data.unity3d": continue   # its need is in `extra`
        largest = max(largest, unit_ram(u))
    if largest <= 0: return cpu if not extra else max(1, min(cpu, 2))
    reserve = ram_reserve()
    avail = free_ram()
    budget = (3 * 1024**3) if avail is None else max(largest, avail - reserve - extra)   # ≥1 bundle even on weak PCs
    n = max(1, min(cpu, int(budget // largest)))
    mb = lambda b: "?" if b is None else f"{int(b) // 1024 // 1024}MB"
    sys.stderr.write(f"[extract] workers={n} (cpu={cpu}, largest={mb(largest)}, freeRAM={mb(avail)}, reserve={mb(reserve)})\n")
    return n

_CODE_SHAPE = re.compile(r"[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,4}){0,2}")

def read_source(source, picks, prefer_en=False):
    """The language the structured readers really read (picks: {language → lines}, Russian never among them): the
    request while any reader read it — English instead when the request was the server's guess and any reader read
    English —, else the one read most (no English in a game: «en» asked, German read → "de", not "en" over German text),
    else the request (nothing structured read). → a code: the reader's own when it is one ("zh-Hans"), else its base."""
    by_base = collections.Counter(); label = {}
    for c, n in sorted(picks.items()):
        b = lang_base(c)
        if not b or is_russian(c): continue
        by_base[b] += n
        if n > label.get(b, ("", -1))[1]: label[b] = (c, n)
    if not by_base: return source
    want = lang_base(source)
    if prefer_en and "en" in by_base: return source if want == "en" else "en"
    if want in by_base: return source
    top = sorted(by_base.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
    c = label[top][0]
    return c.replace("_", "-") if _CODE_SHAPE.fullmatch(c) else top

def main():
    data_dir, source, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
    # --auto-source: the source is the server's guess (pickSource), not the user's pick — the readers take English first
    auto = "--auto-source" in sys.argv[5:]
    cfg, strategies = read_config(sys.argv[4] if len(sys.argv) > 4 else None)

    # 0) Loose per-language loc files (StreamingAssets/Localization/*.json) — precise & by-key. Try first.
    if cfg.get("loose", True):
        loose = scan_loose_loc(data_dir, source, cfg.get("looseDirs"), auto)
        if loose:
            n = sum(len(f["entries"]) for f in loose["files"])
            guessed = lang_base(loose["source"]) != "en" and (auto or lang_base(loose["source"]) != lang_base(source))
            dump_json({"source": loose["source"], "locales": loose["locales"], "system": loose["system"], "files": loose["files"],
                       **({"sourceGuessed": True} if guessed else {})}, out_path)
            print("PROGRESS 1 1", flush=True)
            sys.stderr.write(f"[extract] loose-loc: {n} entries, locales={loose['locales']}\n")
            emit_result({"files": len(loose["files"]), "entries": n, "source": loose["source"], "locales": loose["locales"], "system": loose["system"]})
            return

    # 0b) Team Cherry's sheets (Hollow Knight: Silksong) — the game's every line, by key: the scan of its 1 200 bundles
    # (and their PlayMaker / raw strings) would add nothing but noise. Node reads them (`teamcherry`, see scan_teamcherry).
    tc = scan_teamcherry(data_dir, source, auto)
    if tc:
        src = tc_locale(tc["lang"])
        guessed = lang_base(src) != "en" and (auto or lang_base(src) != lang_base(source))
        dump_json({"source": src, "locales": tc["locales"], "system": "Team Cherry Localization", "files": [],
                   "teamcherry": {"lang": tc["lang"], "sheets": tc["sheets"]}, **({"sourceGuessed": True} if guessed else {})}, out_path)
        print("PROGRESS 1 1", flush=True)
        sys.stderr.write(f"[extract] Team Cherry: {len(tc['sheets'])} sheets of {tc['lang']}, locales={tc['locales']}\n")
        emit_result({"files": len(tc["sheets"]), "source": src, "locales": tc["locales"], "system": "Team Cherry Localization"})
        return

    files = asset_files(data_dir, cfg.get("files"))
    if cfg.get("extraFiles"):                          # ADDITIVE: files the default scan missed (globs, abs or rel to _Data)
        seen = set(files); files += [f for f in asset_files(data_dir, cfg["extraFiles"]) if f not in seen]
    files, u3d_need = work_units(files, cfg)
    total = len(files)
    sys.stderr.write(f"[extract] {total} files, source '{source}', strategies={sorted({s['type'] for s in strategies})}\n")
    print(f"PROGRESS 0 {total}", flush=True)

    ul = {}; i2 = {}; ta = {}; custom = collections.defaultdict(dict); csvlangs = set()
    ds = collections.defaultdict(dict); langs = set(); systems = []; ui = set(); foreign = set(); rawset = {}
    fparts = {}; gparts = {}; gstat = {}                  # per unit index (merged in unit order); field-path statistics
    gidx = {}                                             # (path, text) → its places in the path's arrays (list_languages)
    i2names = set()                                       # every I2 term name: never raw text
    i2meta = {}; dsmeta = collections.defaultdict(dict)
    ink_seen = {}                                         # text → {name, text}: one copy of each story
    yarn_locs, yarn_projects = {}, []                     # Yarn Spinner: string tables by identity, projects
    picks = collections.Counter(); dsdbs = set()          # the language each reader read → its lines; DS databases read
    def merge(part):
        picks.update(part.get("picks") or {}); dsdbs.update(part.get("dsdbs") or [])
        for st in part.get("ink") or []: ink_seen.setdefault(st["text"], st)
        for lc in (part.get("yarn") or {}).get("locs") or []: yarn_locs.setdefault(lc["id"], lc)
        yarn_projects.extend((part.get("yarn") or {}).get("projects") or [])
        if part.get("fungus"): fparts[part["unit"]] = part["fungus"]
        if part.get("gtext"): gparts[part["unit"]] = part["gtext"]
        for p, v, ps in part.get("gidx") or []: gidx.setdefault((p, v), set()).update(tuple(i) for i in ps)
        for path, st in (part.get("gstat") or {}).items():
            s = gstat.setdefault(path, [0, 0, 0])
            for i, v in enumerate(st): s[i] += v
        for code, colls in part["ul"].items():
            d = ul.setdefault(code, {})
            for coll, m in colls.items(): d.setdefault(coll, {}).update(m)
        i2.update(part["i2"]); i2meta.update(part.get("i2meta") or {})
        for k, v in (part.get("dsmeta") or {}).items(): dsmeta[k].update(v)
        for k, v in part["ta"].items(): ta.setdefault(k, {}).update(v)
        for k, v in part["custom"].items(): custom[k].update(v)
        csvlangs.update(part.get("csv_langs") or [])
        for k, v in part["ds"].items():
            if k == DS_ACTORS:
                for a, nm in v.items(): ds[k].setdefault(a, nm)
            else: ds[k].update(v)
        ui.update(part["ui"]); foreign.update(part["foreign"]); i2names.update(part.get("i2names") or [])
        for k, labels in part["raw"].items(): rawset.setdefault(k, set()).update(labels)
        langs.update(part["langs"])
        for name in part["systems"]:
            if name not in systems: systems.append(name)

    # Generator only when needed (keeps auto-extract fast: CSV/embedded don't need it). ⚙ diagnose
    # sets useGenerator for Mono-no-typetree games whose strings live in custom MonoBehaviours.
    gen_enabled = bool(cfg.get("useGenerator")) or any(s.get("type") in ("monobehaviour", "script") for s in strategies)
    # Layouts of every script class the build references, generated once from the game's code (Mono or IL2CPP) —
    # release builds strip type trees, and this is what made I2 / Dialogue System games fall to the raw scan before.
    if cfg.get("generator", True): known, notext, generator = precompute_layouts(data_dir, files)
    else: known, notext, generator = {}, set(), None
    sys.stderr.write(f"[extract] layouts for {len(known)} classes ({game_code(data_dir)[0] or 'no game code'})\n")
    bundles = [u for u in files if isinstance(u, str) and u.lower().endswith(".bundle")]
    cab_index = bundle_cab_index(bundles)             # where Addressables bundles keep their MonoScripts
    uc_key = _norm_uc_key(cfg.get("unityCnKey"))   # UnityCN (Chinese fork) standardized AssetBundle key, if the config supplies one
    if uc_key: sys.stderr.write("[extract] UnityCN decrypt key set\n")
    ui_text_on, raw_on, fields_on = cfg.get("uiText", True), cfg.get("raw", True), cfg.get("fields", True)
    tasks = [(f, source, strategies, data_dir, gen_enabled, uc_key, ui_text_on, raw_on, fields_on, i) for i, f in enumerate(files)]
    # RAM-aware worker count: each worker loads a whole bundle into memory, so peak RAM ≈ workers ×
    # largest bundle. For games with huge bundles, drop the worker count so we don't blow up to 10 GB+.
    workers = min(pick_workers(files, u3d_need), max(1, total))
    done = 0
    def on_part(part):
        nonlocal done
        merge(part); done += 1
        if done % 5 == 0 or done == total: print(f"PROGRESS {done} {total}", flush=True)
    run_units(tasks, workers, (known, notext, cab_index, auto), on_part)   # always in workers: a native crash can't take us down

    # choose the source locale from what was actually found (case-insensitive: handles "EN", "en-US", ...): sorted, so
    # the pick never depends on which worker finished first; never Russian (raw_lang.pick_language)
    codes = sorted(ul.keys())
    chosen = pick_language(codes, source, auto)
    if chosen: picks[chosen] += sum(len(m) for m in ul[chosen].values())
    # Dialogue System backups: "<db> (Auto-Backup)" beside its database is a stale copy — left out; the only copy is kept.
    # Its texts join `foreign`: the raw scan read the backup's bytes too, and its old wordings (647 in While the Iron's
    # Hot) would come back as "Other text (heuristic)" once they are no longer listed.
    nback = 0
    for nm in sorted(k for k in ds if k != DS_ACTORS and DS_BACKUP.search(k)):
        if DS_BACKUP.sub("", nm) in dsdbs:
            rows = ds.pop(nm); dsmeta.pop(nm, None); nback += len(rows); foreign.update(rows.values()); continue
        for k in [k for k in ds[nm] if k.startswith("actor:")]: ds[DS_ACTORS].setdefault(k, ds[nm].pop(k))
    if nback: sys.stderr.write(f"[extract] Dialogue System: {nback} lines of auto-backup databases left out\n")
    ygroups = []
    if yarn_locs:                                         # Yarn Spinner's languages and other-language lines too
        ygroups, ycodes, yforeign = yarn_lines(list(yarn_locs.values()), yarn_projects, source, auto, picks)
        foreign.update(yforeign); langs.update(ycodes)
    # the language the readers really read: the project's source and what the filters below keep (Fungus, field text,
    # UI text, the raw scan) — the request only while a reader read it
    asked = source
    out_source = chosen or read_source(source, picks, auto)
    source = out_source if lang_base(out_source) else asked
    if out_source != asked: sys.stderr.write(f"[extract] source '{asked}' asked, '{out_source}' read ({dict(picks)})\n")
    available = sorted(set(codes) | csvlangs | langs)
    for code, colls in ul.items():                        # other locales' texts → never "source" in the raw extras
        if code != chosen: foreign.update(v for m in colls.values() for v in m.values())

    files_out = []
    if chosen:
        # "system": "ul" = a Unity Localization string table (the group = its collection, the key = the entry id): the
        # separate locale (roadmap U3, src/install/locale.mjs) puts these lines into the game's own "uk" tables
        for coll, m in sorted(ul[chosen].items()): files_out.append({"file": coll, "system": "ul", "entries": [{"key": k, "source": v, "target": ""} for k, v in m.items()]})
    # "system": "i2" / "ds" = the group is I2 terms (key = the full term) / a Dialogue System database, its actors or a
    # Pixel Crushers Text Table (the group = the asset's name): the separate locale's plugin puts them in by those keys
    i2_group, ds_groups, dup = i2_ds_groups(i2, i2meta, ds, dsmeta)
    if i2_group: files_out.append({"file": "I2Localization", "system": "i2", "entries": i2_group})
    for nm, ents in ds_groups: files_out.append({"file": nm, "system": "ds", "entries": ents})
    if dup: sys.stderr.write(f"[extract] {dup} Dialogue System lines already in I2 — listed once\n")
    if yarn_locs:                                         # Yarn Spinner: line ids as keys, the character as `speaker`
        for nm, rows in ygroups:
            files_out.append({"file": nm, "entries": [{"key": k, "source": v, "target": "", **({"speaker": who} if who else {})}
                                                      for k, v, who in rows]})
        sys.stderr.write(f"[extract] Yarn Spinner: {len(yarn_locs)} string tables, {len(yarn_projects)} projects, "
                         f"{sum(len(r) for _, r in ygroups)} lines ({', '.join(f'{nm} {len(r)}' for nm, r in ygroups)})\n")
    for nm, m in sorted(custom.items()): files_out.append({"file": nm, "entries": [{"key": k, "source": v, "target": ""} for k, v in m.items()]})
    for nm, m in sorted(ta.items()): files_out.append({"file": nm, "entries": [{"key": k, "source": v, "target": ""} for k, v in m.items()]})

    n = sum(len(f["entries"]) for f in files_out)       # the game's own loc data — decides the raw fallback below

    # Fungus lines the game doesn't already show from I2 or list elsewhere (same text), in flowchart order. Text keys
    # (one translation per text, like the runtime overlay); the Fungus string id is the context.
    used = set()                                          # text keys of every text-keyed group below
    seen = {e["source"] for f in files_out for e in f["entries"]}
    fent, by_id, nlines = [], 0, 0
    if fparts:
        covered = fungus_i2_cover(i2, build_scenes(data_dir))
        flines = sorted(((ln, unit_name(files[idx])) for idx in sorted(fparts) for ln in fparts[idx]),
                        key=lambda x: (x[0][0], x[0][1]))
        nlines = len(flines)
        for (flow, item, sid, text), unit in flines:
            if covered(unit, flow, sid, text): by_id += 1; continue
            if text in seen or text in foreign or not is_source_language(text, source): continue
            seen.add(text)
            fent.append({"key": text_key(text, used), "source": text, "target": "", "ctx": sid})
        if fent: files_out.append({"file": FUNGUS_FILE, "entries": fent})
        sys.stderr.write(f"[extract] Fungus: {nlines} lines, {by_id} shown from I2, {len(fent)} new\n")

    # Field text: a path whose values read like text is extracted ("auto", or "included" by the config), one group per
    # class (classes with < 5 lines share "Other fields"); other word-like paths are reported as candidates.
    fcfg = cfg.get("fieldPaths") or {}
    ptexts = collections.defaultdict(dict); order = []; tlabels = collections.defaultdict(set); clangs = collections.defaultdict(set)
    for idx in sorted(gparts):
        for cls, triples in gparts[idx].items():
            for path, text, lab in triples:
                ptexts[path][text] = None; order.append((cls, path, text))
                if lab: tlabels[(cls, text)].add(lab); clangs[cls].add(lab)
    src_lang = lang_base(source) or "en"
    plangs = {}                                           # path → its language-ordered array level (list_languages)
    def lang_ok(cls, text, path=None):
        """Source language? An object named "…_IT" says so exactly — trusted once its class has ≥ 2 such languages
        (Sea of Stars' LocCategoryLanguage); then the text's place in a language-ordered array (Cuphead's
        `translations[i]`); otherwise the word/orthography guess, minus other languages' known texts."""
        if len(clangs[cls]) >= 2: return src_lang in tlabels.get((cls, text), ())   # unnamed ("_QC") = not source
        v = position_verdict(plangs.get(path), gidx.get((path, text)), src_lang, text)
        if v is not None: return v
        return text not in foreign and is_source_language(text, source)
    status, okshare, pcls = {}, {}, {}
    for cls, path, _ in order: pcls.setdefault(path, cls)
    for path, texts in ptexts.items():
        nv, nt, nl = gstat.get(path, (0, 0, 0))
        status[path] = field_path_status(path, nv, nt, list(texts), nl, path_langs(texts, source, nl))
    # Per-language COLUMNS — sibling fields that differ only by a language (".en/.de/.fr", "titleEn/titleDe": Erra
    # Exordium's DialogsStorage): the source column is the game's text whatever its sentence ratio (its dialogue
    # lines mostly lack a final period), the others are other languages. One language-named field proves nothing
    # ("itemId" reads as Indonesian), so it takes two languages among the siblings.
    cols = collections.defaultdict(dict)
    for path in ptexts:
        parent, _, fname = path.rpartition(".")
        cl = column_lang(fname)
        if cl: cols[(parent, cl[0])].setdefault(cl[1], []).append(path)
    for by_lang in cols.values():
        if len(by_lang) < 2: continue
        for lang, paths in by_lang.items():
            for path in paths:
                nv, nt, nl = gstat.get(path, (0, 0, 0))
                if lang != src_lang: status[path] = "other-language"
                elif nv and (nt + nl) / nv >= 0.3: status[path] = "auto"
    for path in ptexts:
        if _glob_any(path, fcfg.get("exclude")): status[path] = "excluded"
        elif _glob_any(path, fcfg.get("include")): status[path] = "included"
    # Per-language PLACES — an array level ordered by language: Cuphead's Localization keeps every term's 12
    # translations as `translations[i]` in one path; the word guess kept 2 224 of its French/Italian/German/Spanish/
    # Polish/Portuguese lines (66 % of the group) and dropped English ones it misread. A place a language owns decides.
    pseen = collections.defaultdict(dict)
    for (path, text), ps in gidx.items():
        if status.get(path) in ("auto", "included"): pseen[path][text] = ps
    for path, seen_ in pseen.items():
        pl = list_languages(seen_, source)
        if pl: plangs[path] = pl
    if plangs:
        sys.stderr.write(f"[extract] field text: language-ordered arrays in {len(plangs)} paths ("
                         + ", ".join(f"{p} level {pl[0]}: {len(pl[1])} languages" for p, pl in sorted(plangs.items())[:3]) + ")\n")
    for path, texts in ptexts.items():
        if status[path] in ("auto", "included"):
            okshare[path] = sum(1 for t in texts if lang_ok(pcls[path], t, path)) / len(texts)
    # A path mostly NOT in the source language beside a sibling that is, is another language's copy: a column next
    # to the source column (Firewatch: allLocalizedStrings[].translation beside .english — the per-line guess kept
    # 3 014 of its Spanish/German/French lines) or the same path in a per-language class (The Coma: Google2u
    # QuestText_Ger beside QuestText_Eng). A path holding every language (Skul) has no such sibling: its lines are
    # judged one by one.
    def family(path):
        cls = pcls[path]
        return re.sub(r"_[A-Za-z]{2,5}$", "_*", cls) + path[len(cls):]
    groups = collections.defaultdict(list)
    for path in okshare:
        groups["col:" + path.rsplit(".", 1)[0]].append(path); groups["fam:" + family(path)].append(path)
    for path, share in okshare.items():
        if share >= 0.5 or status[path] != "auto": continue
        sibs = groups["col:" + path.rsplit(".", 1)[0]] + groups["fam:" + family(path)]
        if any(q != path and okshare[q] >= 0.8 for q in sibs): status[path] = "other-language"
    keep = {p for p, st in status.items() if st in ("auto", "included")}
    fgroups = {}
    for cls, path, text in order:
        if path in keep and text not in seen and text.strip().lower() not in _UI_PLACEHOLDERS and lang_ok(cls, text, path):
            seen.add(text)
            fgroups.setdefault(cls, []).append({"key": text_key(text, used), "source": text, "target": "", "ctx": path})
    short = collections.Counter(c.rsplit(".", 1)[-1] for c in fgroups); other = []; nfield = 0
    for cls in sorted(fgroups):
        ents = fgroups[cls]; nfield += len(ents)
        if len(ents) < 5: other += ents; continue
        nm = cls.rsplit(".", 1)[-1]
        files_out.append({"file": nm if short[nm] == 1 else cls, "entries": ents})
    if other: files_out.append({"file": FIELDS_OTHER, "entries": other})
    if "PlayMaker" in systems and not fgroups.get(PM_CLASS): systems.remove("PlayMaker")   # FSMs, but no text in them
    if nfield: systems.append("Field text")
    field_paths = []
    for path, texts in ptexts.items():
        if not status[path]: continue
        tl, cls = list(texts), path.split(".", 1)[0]
        field_paths.append({"path": path, "status": status[path], "texts": len(tl),
                            "new": sum(1 for t in tl if t not in seen and lang_ok(cls, t, path)),
                            "sentences": round(sum(1 for t in tl if raw_sentence(t)) / len(tl), 2), "samples": tl[:3]})
    field_paths.sort(key=lambda r: (r["status"] not in ("auto", "included"), -r["texts"]))
    sys.stderr.write(f"[extract] field text: {len(ptexts)} paths, {len(keep)} extracted ({nfield} lines), "
                     f"{sum(1 for s in status.values() if s == 'candidate')} candidates\n")

    # Static UI text not already in the loc data: own group, text keys (no stable key), other languages dropped.
    ui_vals = [v for v in sorted(ui) if v not in seen and ui_text_ok(v) and is_source_language(v, source)]
    if ui_vals:
        files_out.append({"file": UI_TEXT_FILE, "entries": [{"key": text_key(v, used), "source": v, "target": ""} for v in ui_vals]})
        systems.append("UI text")
    sys.stderr.write(f"[extract] UI text: {len(ui)} distinct, {len(ui_vals)} new\n")
    # Dialogue in Fungus / data classes is the game's text too. PlayMaker's strings are not: an FSM is designer data with
    # some text in it — a game whose only structure is its FSMs (Blue Prince) keeps the raw scan as its extraction, and
    # the FSM paths the sentence rule calls candidates (room names, terminal texts) still reach it as before.
    n += len(fent) + nfield - len(fgroups.get(PM_CLASS, ()))
    if raw_on:
        # Nothing structured to speak of: like before field text, every string that reads like text goes through the
        # raw grouping — the other paths' strings join the raw scan's (a game without a loc system keeps its labels).
        # An FSM's other strings always do: the raw scan read its bytes before the PlayMaker reader did.
        for cls, path, text in order:
            if path not in keep and status.get(path) != "excluded" and (n < STRUCTURED_MIN or cls == PM_CLASS):
                labs = tlabels.get((cls, text)) if len(clangs[cls]) >= 2 else None
                rawset.setdefault(text, set()).update(labs or {None})

    # Tier 2: raw-scan object bytes (works on any Unity game, no type trees). Runs when the structured
    # pass found NOTHING — or only a TRIVIAL amount (a stray small CSV/loc that matched but isn't the
    # real loc, e.g. Firewatch's 7-row CSV hiding all the dialogue). In the trivial case we MERGE the
    # raw text in (deduped) so dialogue-heavy games aren't truncated. Disable with config {"raw": false}.
    if raw_on:
        # fallback/augment: the game's loc data is missing or trivial → the raw scan IS the extraction (3 groups).
        # extras: loc data found → raw still runs (dialogue in Fungus Say commands, custom ScriptableObjects…) but
        # only what structure did not cover, minus every known translation, in ONE honestly named group.
        mode = "fallback" if n == 0 else ("augment" if n < STRUCTURED_MIN else "extras")
        sys.stderr.write(f"[extract] loc data: {n} entries → raw scan ({mode})\n")
        seen = {e["source"] for f in files_out for e in f["entries"]}          # don't re-list structured entries
        # The game's OTHER languages go before ranking: they used to take the capped slots of source lines.
        kept, dropped = raw_language_filter(rawset, source)
        # Deterministic order: score, then the text itself. Equal scores used to keep the order in which the
        # parallel workers happened to FINISH, so two scans of the same game ranked (and capped) differently.
        # (and never an I2 term NAME, of any term type: raw-scanning the I2 asset sees "Cafe_Chapter2/BLOCK.Chapter2.Help
        # find ingredients.", whose term has no text in the source column)
        vals = [v for v in sorted(kept, key=lambda s: (-raw_score(s), s)) if v not in seen and v not in foreign and v not in i2names]
        sys.stderr.write(f"[extract] raw: {len(rawset)} candidates, other language dropped "
                         f"{dropped['label']} by label + {dropped['guess']} by guess, {len(vals)} left\n")
        if len(vals) > RAW_CAP:
            sys.stderr.write(f"[extract] raw: over RAW_CAP — {len(vals) - RAW_CAP} lowest-ranked strings dropped\n")
            vals = vals[:RAW_CAP]
        # too few hits = no real offline text (e.g. runtime-loaded loc) → add nothing,
        # so the UI shows the honest "no strings auto-extracted" placeholder instead of junk.
        if len(vals) < RAW_MIN and mode != "extras": vals = []
        # group into navigable buckets so the editor is usable (dialogue first)
        groups = [("Dialogue & sentences", []), ("Phrases", []), ("Words & UI", [])]
        if mode == "extras":           # next to real loc data keep only sentences: A Space for the Unbound's Fungus lines
            groups = [(RAW_EXTRAS_FILE, [v for v in vals if raw_sentence(v)])]; vals = []   # stay; asset names go
            # (Windblown's extras 2103 → 12, Moonlighter 198 → 3, A Space for the Unbound 4320 → 1488 dialogue lines)
        for v in vals:
            if " " in v and any(c in v for c in ".!?"): groups[0][1].append(v)
            elif " " in v: groups[1][1].append(v)
            else: groups[2][1].append(v)
        used_keys = used
        raw_files = [{"file": name, "entries": [{"key": text_key(v, used_keys), "source": v, "target": ""} for v in lst]}
                     for name, lst in groups if lst]
        files_out += raw_files                                                  # merge (keeps any structured entries)
        if raw_files: systems.append("Raw heuristic scan" if not systems else ("raw extras" if mode == "extras" else "raw scan"))
        n = sum(len(f["entries"]) for f in files_out)
        sys.stderr.write(f"[extract] raw {mode}: +{sum(len(f['entries']) for f in raw_files)} strings (total {n})\n")

    n = sum(len(f["entries"]) for f in files_out)
    system = " + ".join(systems) or None
    # not English and not the user's pick (or not what was asked): the game page says the source was taken for want of
    # English (store.mjs keeps `sourceGuessed`; GamePage's gp.src.guessed)
    guessed = lang_base(out_source) != "en" and (auto or lang_base(out_source) != lang_base(asked))
    dump_json({"source": out_source, "locales": available, "system": system or "Unknown", "files": files_out,
               "fieldPaths": field_paths[:200], "ink": list(ink_seen.values()), **({"sourceGuessed": True} if guessed else {})}, out_path)
    sys.stderr.write(f"[extract] DONE: {len(files_out)} files, {n} entries, source={out_source}, locales={available}\n")
    emit_result({"files": len(files_out), "entries": n, "source": out_source, "locales": available, "system": system,
                 "generator": generator})

if __name__ == "__main__":
    main()
