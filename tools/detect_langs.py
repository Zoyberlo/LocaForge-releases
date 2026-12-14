#!/usr/bin/env python3
# Detect a game's available languages by scanning asset strings for language NAMES / native autonyms.
# For games whose loc system we can't read structurally (custom MonoBehaviour selectors), the language
# selector still stores the option labels ("English", "Deutsch", "日本語", "Українська", ...) as plain
# strings — so we find those and map them to codes. LOW-RAM by design: files are scanned smallest-first,
# one at a time (each UnityPy env is released), with a byte budget so the giant content bundles are
# never loaded (the language list always lives in a small asset, found early).
# A name counts only where a language LIST lives: a small object (a selector, an enum list, a menu label); in a big
# object (a text table) a run of different languages named one after another (Skul, Long Gone Days keep their
# selector there) or a name followed by its code (I2's mLanguages: "Ukrainian", "uk"). A lone name in a big table is
# a translated word — Cuphead's table names 30 languages ("LanguageUkrainian" → "Ukrainian", "Ukrainien", …) and
# ships 12 (decisions.md → "The language scan counts names only where a language list lives").
# Usage: python detect_langs.py "<_Data dir>" <source>   ->  RESULT {"locales":[...], "ukrainianPresent":bool}
import sys, os, re
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from unity_common import asset_files, asset_units, load_unit, unit_size, emit_result

BUDGET = 400 * 1024 * 1024   # hard cap: stop after reading ~400 MB of (small-first) assets
QUIET = 60                   # early-stop: once languages are found, stop after this many files add nothing new
SMALL = 64 * 1024            # an object up to this size can be a language list; a bigger one is a text table
RUN = 3                      # in a big object: this many different languages named one after another = a list
MAXSTR = 512                 # strings up to this length are read whole (they end a run); longer ones are stepped over

# name / native autonym / enum-style name -> code. Whole strings only (no bare 2-letter codes); compared after
# norm(), so "Spanish - Latin America", "SpanishAmerica" and "Spanish (Latin America)" are one entry.
NAME2CODE = {
    "english": "en", "deutsch": "de", "german": "de", "french": "fr", "francais": "fr", "français": "fr",
    "spanish": "es", "espanol": "es", "español": "es", "spanish spain": "es", "español españa": "es",
    "spanish latam": "es-419", "latam": "es-419", "latin american spanish": "es-419", "spanish latin america": "es-419",
    "spanish america": "es-419", "spanish latin american": "es-419", "español latinoamérica": "es-419", "español latino": "es-419",
    "italian": "it", "italiano": "it", "portuguese": "pt", "português": "pt", "portugues": "pt",
    "portuguese portugal": "pt", "português portugal": "pt",
    "brazilian": "pt-BR", "brazilian portuguese": "pt-BR", "portuguese brazil": "pt-BR", "portugese brazil": "pt-BR",
    "portuguese brazilian": "pt-BR", "português brasil": "pt-BR", "português do brasil": "pt-BR", "português brasileiro": "pt-BR",
    "polish": "pl", "polski": "pl", "russian": "ru", "русский": "ru",
    "japanese": "ja", "日本語": "ja", "korean": "ko", "한국어": "ko", "koreana": "ko",
    "chinese": "zh", "中文": "zh",
    "simplified chinese": "zh-Hans", "chinese simplified": "zh-Hans", "schinese": "zh-Hans", "简体中文": "zh-Hans",
    "traditional chinese": "zh-Hant", "chinese traditional": "zh-Hant", "tchinese": "zh-Hant", "繁體中文": "zh-Hant", "繁体中文": "zh-Hant",
    "turkish": "tr", "türkçe": "tr", "turkce": "tr", "dutch": "nl", "nederlands": "nl",
    "ukrainian": "uk", "українська": "uk", "thai": "th", "ไทย": "th", "ภาษาไทย": "th",
    "vietnamese": "vi", "tiếng việt": "vi", "czech": "cs", "čeština": "cs", "cestina": "cs",
    "hungarian": "hu", "magyar": "hu", "greek": "el", "ελληνικά": "el", "romanian": "ro", "română": "ro",
    "danish": "da", "dansk": "da", "finnish": "fi", "suomi": "fi", "swedish": "sv", "svenska": "sv",
    "norwegian": "no", "norsk": "no", "indonesian": "id", "bahasa indonesia": "id", "arabic": "ar", "العربية": "ar",
}


def norm(s):
    return re.sub(r"[\s\-_()./,:]+", "", s.strip().lower())


NAMES = {norm(k): v for k, v in NAME2CODE.items()}
CODE_RE = re.compile(r"[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*")
CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def is_code_of(s, code):
    """`s` is a locale code of the same language as `code` ("uk", "uk-UA", "zh-CN" for zh-Hans)."""
    return bool(CODE_RE.fullmatch(s)) and re.split(r"[-_]", s.lower())[0] == code.split("-")[0].lower()


def text_at(raw, i, ln):
    """The string stored at raw[i:i+ln] if it is real text (UTF-8, no control characters but line breaks / tabs)."""
    if raw[i] < 0x20: return None        # cheap reject: binary fields start with zeros / small numbers
    try: s = raw[i:i+ln].decode("utf-8")
    except Exception: return None
    return None if CTRL_RE.search(s) else s


def names_in(raw):
    """Language codes named in one object's raw bytes (length-prefixed UTF-8 strings). A small object: every name.
    A big one: a RUN of consecutive strings naming >= RUN different languages (a selector's options, a row holding
    each language's own name; codes in between are fine), or a name followed by its code."""
    small = len(raw) <= SMALL
    found = set()
    run = []                             # codes named by the consecutive strings read so far
    pending = None                       # the code of the name just read — confirmed by a following code string
    n = len(raw); i = 0
    while i + 4 <= n:
        ln = int.from_bytes(raw[i:i+4], "little")
        if 1 <= ln <= MAXSTR and i + 4 + ln <= n:
            s = text_at(raw, i + 4, ln)
            if s is not None:
                c = NAMES.get(norm(s)) if ln <= 40 else None
                if c:
                    if small: found.add(c)
                    run.append(c); pending = c
                elif CODE_RE.fullmatch(s):               # a code: confirms the name before it, keeps the run going
                    if pending and is_code_of(s, pending): found.add(pending)
                    pending = None
                else:                                    # any other text ends the run
                    if len(set(run)) >= RUN: found.update(run)
                    run = []; pending = None
                i += 4 + ln; continue
        i += 1
    if len(set(run)) >= RUN: found.update(run)
    return found


def scan(data_dir):
    units, _, _ = asset_units(asset_files(data_dir))     # data.unity3d: its inner files (one unreadable in place is skipped)
    files = sorted(((unit_size(u), u) for u in units), key=lambda x: x[0])   # smallest first → loc manager before big bundles
    codes = set()
    read = 0; scanned = 0; quiet = 0
    for size, f in files:
        if read > BUDGET: break
        if codes and scanned >= 20 and quiet >= QUIET: break   # language list found + nothing new lately
        read += size; scanned += 1
        before = len(codes)
        try: env = load_unit(f, data_dir)
        except Exception: continue
        for obj in env.objects:
            if obj.type.name not in ("MonoBehaviour", "TextAsset"): continue
            try: raw = obj.get_raw_data()
            except Exception: continue
            codes |= names_in(raw)
        env = None                                 # release before the next file
        quiet = 0 if len(codes) > before else quiet + 1
    return sorted(codes)


def main():
    data_dir = sys.argv[1]
    locales = scan(data_dir)
    emit_result({"locales": locales, "ukrainianPresent": "uk" in locales})


if __name__ == "__main__":
    main()
