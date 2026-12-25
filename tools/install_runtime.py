#!/usr/bin/env python3
# Runtime install: set up BepInEx + XUnity.AutoTranslator in the game and feed it our translation.
# Reliable (only ADDS files; never patches game assets) and engine-agnostic (XUAT overlays text at runtime).
# Usage: python install_runtime.py <game_dir> <project.json> <target_lang> [--no-download] [--capture] [--stage <dir>] [--textures] [--no-xunity]
#   --stage <dir>: write the files into <dir> instead of the game (the game is only inspected: backend, Unity version,
#   an existing BepInEx / XUnity / config). LocaForge then copies the tree into the game with a record of what it added
#   (src/install/record.mjs).
#   --package (with --stage): the tree for a PLAYER package — always the full BepInEx + XUnity + config (the player's PC
#   is not this one), and no arialuni font bundle (Arial Unicode MS may not be redistributed): RESULT.fontFetch says
#   which bundle the package's installer downloads from XUnity's release on the player's PC.
#   --textures: the install carries edited textures (stage E): XUnity's [Texture] keys are written into the config
#   (src/textures/ puts the PNGs into the staging tree's BepInEx/Translation/<lang>/Texture/).
#   --no-xunity: BepInEx only — no XUnity, no XUnity config, no translation file, no TMP font bundle. For the separate
#   locale of a localization system XUnity has no part in (Team Cherry's: src/install/locale.mjs LOCALE_SYSTEMS
#   `overlay: false`): LocaForge's own plugin is the whole translation. RESULT.overlay says which it was.
# A game that ships its own MonoMod in <Game>_Data/Managed (Haste) gets Doorstop's DLL search path override in the
# staged doorstop_config.ini (see DOORSTOP_* below) — RESULT.doorstopOverride says what was done.
# BepInEx 6's .NET runtime in dotnet/ is swapped for the last .NET 6 (see DOTNET_* below) — RESULT.dotnet says what was done.
# Emits: PROGRESS <done> <total>  and  RESULT {json}
import sys, os, json, io, re, glob, shutil, zipfile, hashlib, urllib.request, traceback

# RESULT sentinels — kept in sync with tools/unity_common.py + runPyScript() in src/server/util.mjs, so a
# stray stdout write can't corrupt the payload the Node runner reads.
RESULT_BEGIN = "@@LF_RESULT@@"
RESULT_END = "@@LF_END@@"
def emit_result(obj):
    sys.stdout.write("\n" + RESULT_BEGIN + json.dumps(obj) + RESULT_END + "\n")
    sys.stdout.flush()

# Official XUnity TMP font asset bundles (Cyrillic etc.) — without these, TextMeshPro shows □□□.
TMP_FONTS_URL = "https://github.com/bbepis/XUnity.AutoTranslator/releases/download/v5.5.0/TMP_Font_AssetBundles_2025-12-08.7z"

# The runtimes LocaForge downloads — ONE pinned version each, never "the latest" (DEF-250, 2026-12-12; decisions.md →
# "The runtimes are pinned"): the separate locale's IL2CPP plugin is built against exactly this BepInExPack_IL2CPP
# (scripts/build.ps1 reads its URL out of THIS file by the pattern `"bepinex_il2cpp": "https://…"` — keep the line's shape),
# and the versions here are the ones checked in games. A newer one = a new pin (URL + size + SHA-256), read before it lands.
FALLBACK = {
    "bepinex_mono": "https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.5/BepInEx_win_x64_5.4.23.5.zip",
    "bepinex_il2cpp": "https://thunderstore.io/package/download/BepInEx/BepInExPack_IL2CPP/6.0.755/",
    # 5.6.2+: a SYSTEM font name works as a TextMeshPro font (TMP 3.2+, i.e. Unity 6) — see write_config
    "xuat_mono": "https://github.com/bbepis/XUnity.AutoTranslator/releases/download/v5.6.2/XUnity.AutoTranslator-BepInEx-5.6.2.zip",
    "xuat_il2cpp": "https://github.com/bbepis/XUnity.AutoTranslator/releases/download/v5.6.2/XUnity.AutoTranslator-BepInEx-IL2CPP-5.6.2.zip",
}
# size + SHA-256 of each pinned file: GitHub's own asset digests (the releases API's `digest`, read 2026-12-12 — BepInEx
# 5.4.23.5's also measured on the file, 2026-12-11). Thunderstore publishes no hash for a package version, so the IL2CPP
# pack's was measured on the file itself (2026-12-25, two downloads). scripts/build.ps1 reads it out of THIS file too.
PINNED = {
    FALLBACK["bepinex_mono"]: (639118, "82f9878551030f54657792c0740d9d51a09500eeae1fba21106b0c441e6732c4"),
    FALLBACK["bepinex_il2cpp"]: (34367097, "a3ec977c7760c6045b742a9bf3e59c7b11baa80b023f402ebdbff07bad6b0d96"),
    FALLBACK["xuat_mono"]: (758678, "836a4066b9369b0d23dc1b0ef6336ad7fe7ae16880931259ec4d157aff7a81c0"),
    FALLBACK["xuat_il2cpp"]: (761721, "639392d3ee3c7542cca98c6c04b384deee4961fe965f3d80a4d9c8413884a0f3"),
    TMP_FONTS_URL: (134844329, "889e963fb9dbd4b64927e0adf5d9060e1d0fb9d6bceb0c407d0597643e2b54ec"),
}

# BepInEx 6 (BepInExPack_IL2CPP 6.0.755) brings the .NET 6.0.7 runtime (July 2022) in dotnet/: Doorstop starts BepInEx on
# it (doorstop_config.ini: coreclr_path = dotnet\coreclr.dll, corlib_dir = dotnet). .NET 6 fixed 40 CVEs after 6.0.7,
# and its deps.json says 6.0.7 to any dependency scanner: LBK marked the Windblown archive «В архіві є файл із відомою
# вразливістю» (2026-12-15). The author's decision (2026-12-15): the runtime's files are swapped for the same files of the
# last .NET 6, 6.0.36 (2024-11-12, the end of 6.0's support), from Microsoft's own zip. Only the files BepInEx ships are
# taken: BepInEx leaves out the zip's api-ms-win-*.dll forwarders, ucrtbase.dll and createdump.exe. BepInEx's own
# libraries in dotnet/ (Microsoft.Extensions.*, Microsoft.Bcl.AsyncInterfaces) stay. A newer major (.NET 8, 10) is not
# taken: BepInEx 6's MonoMod is built for .NET 6. decisions.md → "BepInEx 6 runs on .NET 6.0.36".
DOTNET_VERSION = "6.0.36"
DOTNET_URL = f"https://builds.dotnet.microsoft.com/dotnet/Runtime/{DOTNET_VERSION}/dotnet-runtime-{DOTNET_VERSION}-win-x64.zip"
DOTNET_SHARED = f"shared/Microsoft.NETCore.App/{DOTNET_VERSION}/"      # the runtime's files in Microsoft's zip
DOTNET_EXTRA = ("LICENSE.txt", "ThirdPartyNotices.txt")                 # from the zip's root into dotnet/ too (MIT asks for them)
DOTNET_DEPS = "Microsoft.NETCore.App.deps.json"
DOTNET_PACK = "Microsoft.NETCore.App.Runtime.win-x64/"                  # the deps.json key: <pack>/<version>
DOTNET_DAC = "mscordaccore_amd64_amd64_"                                # the debugger's DAC, named after the runtime's build
# measured on the file 2026-12-15; its SHA-512 matched Microsoft's (release-metadata/6.0/releases.json, 935db5c6…7f4bf2)
PINNED[DOTNET_URL] = (33057872, "c077ccc342c5571ceb7a3c06d1dfbc99b989ed5a6e0f3a0b0b450531c1259615")

def log(m): sys.stderr.write("[install] " + m + "\n")

class _HttpsOnlyRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is followed only to another https:// URL: urlopen's own handler followed one to http://, so a checked
    https URL could still end in a plaintext download (GitHub's release links all redirect)."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not str(newurl).lower().startswith("https://"):
            raise ValueError("refusing a redirect to a non-HTTPS URL: " + str(newurl))
        return super().redirect_request(req, fp, code, msg, headers, newurl)

_OPENER = urllib.request.build_opener(_HttpsOnlyRedirect)

def fetch(url):
    # Only HTTPS — never fetch runtimes/fonts over plaintext (defends the download path from MITM), redirects included.
    if not str(url).lower().startswith("https://"):
        raise ValueError("refusing non-HTTPS download: " + str(url))
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with _OPENER.open(req, timeout=120) as r:
        return r.read()

def check_pinned(url, data):
    """A pinned file that arrives different (size or SHA-256) is refused — never installed, never swapped for another
    (DEF-250). A URL with no hash pinned (None) passes; one not in PINNED at all is refused."""
    if url not in PINNED: raise ValueError("not a pinned download: " + str(url))
    pin = PINNED[url]
    if pin is None: return data
    size, sha = pin
    got = hashlib.sha256(data).hexdigest()
    if len(data) != size or got != sha:
        raise ValueError(f"the download is not the pinned file ({len(data)} bytes, sha256 {got[:16]}…; expected {size} bytes, {sha[:16]}…)")
    return data

def download_zip(url): return check_pinned(url, fetch(url))

def pinned_file(url, path):
    """Is the file at `path` the pinned file of `url`? (read in pieces: the TMP fonts' archive is 135 MB)"""
    pin = PINNED.get(url)
    if pin is None: return url in PINNED
    h = hashlib.sha256()
    try:
        if os.path.getsize(path) != pin[0]: return False
        with open(path, "rb") as f:
            for b in iter(lambda: f.read(1 << 20), b""): h.update(b)
    except OSError: return False
    return h.hexdigest() == pin[1]

def resolve_urls(il2cpp, xunity=True):
    """The pinned BepInEx + XUnity download URLs (DEF-250: no "latest" lookup — the IL2CPP plugin is built against
    exactly the pinned BepInEx 6, and an unpinned file can't be checked). `xunity` False (--no-xunity): XUnity's URL is None."""
    return (FALLBACK["bepinex_il2cpp" if il2cpp else "bepinex_mono"],
            FALLBACK["xuat_il2cpp" if il2cpp else "xuat_mono"] if xunity else None)

def extract_zip(data, dest, strip_top=None, skip=()):
    z = zipfile.ZipFile(io.BytesIO(data))
    dest_abs = os.path.abspath(dest)
    for name in z.namelist():
        if name.endswith("/"): continue
        rel = name
        # a Thunderstore pack keeps BepInEx under BepInExPack/ and its own icon.png / manifest.json / README.md at the
        # zip's root (checked on BepInExPack_IL2CPP 6.0.755): only the folder's files are BepInEx — the rest landed in
        # the game's root (or the player package's), over a game's own README.md
        if strip_top:
            if not rel.startswith(strip_top): continue
            rel = rel[len(strip_top):]
        if not rel or rel.lower() in skip: continue
        out = os.path.abspath(os.path.join(dest, rel.replace("/", os.sep)))
        # Zip Slip guard: never write outside `dest`, even if the archive contains ../ traversal entries
        # (a compromised/MITM'd release could otherwise drop files anywhere on disk).
        if out != dest_abs and not out.startswith(dest_abs + os.sep):
            log(f"skipping unsafe zip entry: {name}"); continue
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with z.open(name) as src, open(out, "wb") as dst: dst.write(src.read())

def bepinex_strip(data):
    # Thunderstore packs nest files under ".../BepInExPack/"; GitHub BepInEx has files at root.
    z = zipfile.ZipFile(io.BytesIO(data))
    for n in z.namelist():
        parts = n.split("/")
        if "BepInExPack" in parts:
            i = parts.index("BepInExPack")
            return "/".join(parts[:i + 1]) + "/"
    return None

def runtime_version(dotnet_dir):
    """The .NET runtime version a dotnet/ folder's deps.json declares ("6.0.7"); None without one."""
    try:
        with open(os.path.join(dotnet_dir, DOTNET_DEPS), encoding="utf-8-sig") as f: deps = json.load(f)
        for target in (deps.get("targets") or {}).values():
            for key in (target or {}):
                if key.startswith(DOTNET_PACK): return key[len(DOTNET_PACK):]
    except (OSError, ValueError, AttributeError): pass
    return None

def runtime_files(dotnet_dir):
    """The runtime's own files in a dotnet/ folder: what its deps.json lists (runtime + native), the deps.json itself,
    .version and the runtimeconfig — the ones present. The rest of the folder is BepInEx's (Microsoft.Extensions.*…)."""
    with open(os.path.join(dotnet_dir, DOTNET_DEPS), encoding="utf-8-sig") as f: deps = json.load(f)
    names = {DOTNET_DEPS, ".version", "Microsoft.NETCore.App.runtimeconfig.json"}
    for target in deps["targets"].values():
        for key, v in target.items():
            if key.startswith(DOTNET_PACK):
                for sec in ("runtime", "native"): names |= set((v.get(sec) or {}).keys())
    present = set(os.listdir(dotnet_dir))
    return sorted(n for n in names if n in present)

def dotnet_older(version):
    """Is `version` a .NET 6.0 before DOTNET_VERSION? (another major is never swapped: BepInEx built for it)"""
    try: have, want = [tuple(int(x) for x in v.split(".")) for v in (version, DOTNET_VERSION)]
    except (AttributeError, ValueError): return False
    return len(have) == 3 and have[:2] == want[:2] and have < want

def swap_dotnet(dotnet_dir, data):
    """dotnet/'s runtime files → the same files of Microsoft's runtime zip `data` (each by its name; the DAC, named after
    the build, by the zip's one), + DOTNET_EXTRA. Every file is read from the zip first: a zip that lacks one changes
    nothing. Files the zip has and BepInEx left out stay out; BepInEx's own files stay. Read back: the deps.json must
    say DOTNET_VERSION and each written file must be the zip's. → {"from", "to", "files"}; raises otherwise."""
    old = runtime_version(dotnet_dir)
    if not old: raise ValueError("dotnet/ has no .NET runtime deps.json")
    z = zipfile.ZipFile(io.BytesIO(data))
    new = {n[len(DOTNET_SHARED):]: n for n in z.namelist()
           if n.startswith(DOTNET_SHARED) and not n.endswith("/") and "/" not in n[len(DOTNET_SHARED):]}
    dac = [n for n in new if n.lower().startswith(DOTNET_DAC)]
    plan = {}                                            # dotnet/'s name → the zip's name
    for n in runtime_files(dotnet_dir):
        if n in new: plan[n] = new[n]
        elif n.lower().startswith(DOTNET_DAC) and len(dac) == 1: plan[n] = new[dac[0]]
        else: raise ValueError(f"the .NET {DOTNET_VERSION} runtime zip has no {n}")
    names = set(z.namelist())
    for n in DOTNET_EXTRA:
        if n not in names: raise ValueError(f"the .NET {DOTNET_VERSION} runtime zip has no {n}")
    blobs = {os.path.basename(src): z.read(src) for src in list(plan.values()) + list(DOTNET_EXTRA)}
    for n, src in plan.items():                          # a name that changes (the DAC) goes; the rest is written over
        if os.path.basename(src) != n: os.remove(os.path.join(dotnet_dir, n))
    for name, b in blobs.items():
        with open(os.path.join(dotnet_dir, name), "wb") as f: f.write(b)
    for name, b in blobs.items():
        with open(os.path.join(dotnet_dir, name), "rb") as f:
            if f.read() != b: raise ValueError(f"dotnet/{name} reads back different from the zip's")
    got = runtime_version(dotnet_dir)
    if got != DOTNET_VERSION: raise ValueError(f"dotnet/ reads back as .NET {got}, not {DOTNET_VERSION}")
    return {"from": old, "to": got, "files": len(blobs)}

def runtime_zip(no_dl):
    """Microsoft's pinned runtime zip: the cached one (`_fontcache/runtime/`, or LOCAFORGE_RUNTIME_CACHE) when it is the
    pinned file, else downloaded and cached. None with --no-download and no cached copy."""
    here = os.path.dirname(os.path.abspath(__file__))
    cache = os.environ.get("LOCAFORGE_RUNTIME_CACHE") or os.path.join(os.path.dirname(here), "_fontcache", "runtime")
    path = os.path.join(cache, DOTNET_URL.rsplit("/", 1)[1])
    if pinned_file(DOTNET_URL, path):
        with open(path, "rb") as f: return f.read()
    if no_dl: return None
    log(f"downloading .NET {DOTNET_VERSION}: {DOTNET_URL}")
    data = download_zip(DOTNET_URL)
    try:
        os.makedirs(cache, exist_ok=True)
        with open(path + ".part", "wb") as f: f.write(data)
        os.replace(path + ".part", path)                 # never a cut-off zip under the name
    except OSError as e: log(f"the .NET zip was not cached: {e}")
    return data

def update_dotnet(dotnet_dir, no_dl):
    """BepInEx 6's dotnet/ → DOTNET_VERSION when it holds an older .NET 6.0 → {"from", "to", "files"} (`kept`: why
    nothing changed — "not-older" or "no-download"); raises when the swap can't be made."""
    old = runtime_version(dotnet_dir)
    if not dotnet_older(old): return {"from": old, "to": old, "files": 0, "kept": "not-older"}
    data = runtime_zip(no_dl)
    if data is None:
        log(f"BepInEx's .NET {old} kept: --no-download and no cached .NET {DOTNET_VERSION}")
        return {"from": old, "to": old, "files": 0, "kept": "no-download"}
    r = swap_dotnet(dotnet_dir, data)
    log(f"BepInEx's .NET {old} -> {r['to']} ({r['files']} files)")
    return r

# What a staged runtime carries that LocaForge's install never uses — left out of the tree we stage, so neither an install
# nor a package (main or LBK zip) has it (the author, 2026-12-15: «треба все зайве поприбирати з архіву»):
# - XUnity's online translators (Translators/: Google, DeepL, Baidu, Papago, Yandex… and their out-of-process FullNET
#   helpers). Our config's endpoint is empty, so LocaForge never machine-translates in the game. Among them is the file
#   SecureAge flags (Common.ExtProtocol.dll).
# - The developers' docs: XUnity's README, BepInEx's IntelliSense *.xml.
# - From BepInEx 6's .NET: the native MsQuic (QUIC / HTTP/3, off in .NET 6; 1.9.1 has 8 advisories), and what only a
#   debugger or a crash dump loads (mscordbi, dbgshim, the DAC, DiaSymReader).
# System.Net.Quic.dll (managed) stays: System.Net.Http's code refers to it, and BepInEx 6 fetches the Unity libraries
# over HTTP on its first start. Only from a tree WE stage — never a game's own files.
# decisions.md → "The runtime carries only what it uses".
UNUSED = ["BepInEx/plugins/XUnity.AutoTranslator/Translators/", "BepInEx/plugins/README (AutoTranslator).md",
          "BepInEx/core/*.xml", "dotnet/msquic.dll", "dotnet/mscordbi.dll", "dotnet/dbgshim.dll", "dotnet/mscordaccore.dll",
          f"dotnet/{DOTNET_DAC}*.dll", "dotnet/Microsoft.DiaSymReader.Native.amd64.dll"]

def has_xunity(game_dir):
    """XUnity.AutoTranslator is in the game: its core DLL, not just its folder. XUnity makes an empty Translators/ there
    whenever the game runs, and that stays after our removal: the folder alone made a reinstall leave XUnity out (DEF-278)."""
    return os.path.isfile(os.path.join(game_dir, "BepInEx", "plugins", "XUnity.AutoTranslator", "XUnity.AutoTranslator.Plugin.Core.dll"))

def drop_unused(stage):
    """UNUSED out of a staged tree → the paths removed ("/"-separated, relative to it), sorted."""
    gone = []
    rel = lambda p: os.path.relpath(p, stage).replace(os.sep, "/")
    for pat in UNUSED:
        if pat.endswith("/"):
            d = os.path.join(stage, *pat.rstrip("/").split("/"))
            if os.path.isdir(d):
                gone += [rel(os.path.join(r, f)) for r, _ds, fs in os.walk(d) for f in fs]
                shutil.rmtree(d)
            continue
        for p in glob.glob(os.path.join(glob.escape(stage), *pat.split("/"))):
            if os.path.isfile(p): os.remove(p); gone.append(rel(p))
    return sorted(gone)

_YARN_SELF_CLOSING = re.compile(r"(?<!\\)\[[^\[\]\n]*/\][ \t]?")     # [thought/] — and one space after it, as Yarn trims
_YARN_MARKER = re.compile(r"(?<!\\)\[[^\[\]\n]*\]")
_YARN_ESCAPE = re.compile(r"\\([\[\]\\])")

def yarn_shown(s):
    """A Yarn Spinner line as the game shows it: its markers gone, \\[ \\] back to brackets (src/install/unity.mjs)."""
    return _YARN_ESCAPE.sub(r"\1", _YARN_MARKER.sub("", _YARN_SELF_CLOSING.sub("", s)))

def src2tgt_of(view):
    """The translation file's pairs from a project view: source → translation (a later line with the same source wins,
    in the first one's place). An ink line (src/ink/) the game may show with its speaker — "STEWART: Jim!" — gets that
    form too; a Yarn Spinner line (its key a Yarn line id, "line:…") gets the form the game shows — markers gone,
    "[thought/]Odd." → "Odd." — alone and with its character ("Player: Odd."). src/install/unity.mjs unityTranslationText
    writes the same, byte for byte (the live update)."""
    src2tgt = {}
    for f in view.get("files", []):
        for e in f.get("entries", []):
            if e.get("target"):
                src2tgt[e["source"]] = e["target"]
                key, who = str(e.get("key", "")), e.get("speaker")
                if key.startswith("ink_") and who:
                    src2tgt.setdefault(who + ": " + e["source"], who + ": " + e["target"])
                elif key.startswith("line:"):
                    s, t = yarn_shown(e["source"]), yarn_shown(e["target"])
                    if s.strip():
                        src2tgt.setdefault(s, t)
                        if who: src2tgt.setdefault(who + ": " + s, who + ": " + t)
    return src2tgt


def xunity_escape(s):
    """One side of a "source=translation" line as XUnity reads it — src/install/unity.mjs xunityEscape, byte for byte
    (DEF-36): a line break as \\n; a backslash goes with the next character as it is (a game's own "\\n"); "=", the
    second "/" of "//" and the "%" of "%3D" escaped, else XUnity drops the line, cuts it or reads "=" there."""
    # a lone surrogate (json.load gives one for a text cut mid-emoji) → U+FFFD, as Node's UTF-8 write: it made the whole
    # install fail with UnicodeEncodeError (DEF-38)
    t = re.sub("[\ud800-\udfff]", "�", s).replace("\r", "")
    out, i, slash = [], 0, False
    while i < len(t):
        c = t[i]
        if c == "/":
            out.append("\\u002F" if slash else "/"); slash = not slash; i += 1; continue
        slash = False
        # a line break as \n in this pass: made before it, a backslash ending a line took its "\" as the escape (inventory 25)
        if c == "\n": out.append("\\n")
        elif c == "\\":
            if i + 1 < len(t) and t[i + 1] != "\n":
                out.append(t[i:i + 2]); i += 2; continue
            out.append("\\\\")
        elif c == "=": out.append("\\=")
        elif c == "%" and t[i + 1:i + 3] == "3D": out.append("\\u0025")
        else: out.append(c)
        i += 1
    return "".join(out)

def write_translation_file(game_dir, target, src2tgt):
    # XUAT loads every .txt under Translation/<lang>/Text/ as "source=translation" lines.
    d = os.path.join(game_dir, "BepInEx", "Translation", target, "Text")
    os.makedirs(d, exist_ok=True)
    esc = xunity_escape
    lines = [f"{esc(k)}={esc(v)}" for k, v in src2tgt.items() if k and v]
    with open(os.path.join(d, "_LocaForge.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    return len(lines)

def detect_unity_version(game_dir):
    for data in glob.glob(os.path.join(glob.escape(game_dir), "*_Data")):
        # data.unity3d too: a game that packs its player data (Nine Sols, Sea of Stars, Skul…) has no globalgamemanagers,
        # and version 0 picked the TMP font bundle of Unity 5.5–2017 (inventory 20 #1); its header names the version
        # after the "5.x.x" token, which the 4-digit year skips
        for name in ("globalgamemanagers", "data.unity3d"):
            f = os.path.join(data, name)
            try:
                if os.path.exists(f):
                    m = re.search(rb"(\d{4})\.\d+\.\d+[fpab]?\d*", open(f, "rb").read(4096))
                    if m: return int(m.group(1))
            except Exception: pass
    return 0

def tmp_font_for_version(major):
    # arialuni_sdf bundle name per Unity major (mirrors XUnity's TMP font bundles). Unity 6 gets NONE: XUnity's
    # "arialuni_sdf_u6000" is really ZCOOL KuaiLe, with no Cyrillic at all; Unity 6's TextMeshPro (3.2+) builds a
    # font from a SYSTEM font instead (XUnity 5.6.2+) — see write_config.
    if major >= 6000: return None
    if major == 0 or major <= 2017: return "arialuni_sdf-u55to2017"
    if major == 2018: return "arialuni_sdf_u2018"
    if major in (2019, 2020): return "arialuni_sdf_u2019"
    if major == 2021: return "arialuni_sdf_u2021"
    return "arialuni_sdf_u2022"

def find_or_fetch_font(tmp_name, no_dl):
    """Locate the TMP font bundle (local override → cache → download+extract). Returns a path or None."""
    here = os.path.dirname(os.path.abspath(__file__)); proj = os.path.dirname(here)
    cache = os.path.join(proj, "_fontcache")
    for root in (os.environ.get("LOCAFORGE_FONTS"), os.path.join(proj, "fonts"), cache):
        if root and os.path.isfile(os.path.join(root, tmp_name)): return os.path.join(root, tmp_name)
    if no_dl: return None
    try: import py7zr
    except Exception: log("py7zr not installed — skipping TMP font (pip install py7zr)"); return None
    archive = os.path.join(cache, "TMP_Font_AssetBundles.7z")
    def download():
        log(f"downloading TMP fonts: {TMP_FONTS_URL}")
        data = check_pinned(TMP_FONTS_URL, fetch(TMP_FONTS_URL))
        with open(archive + ".part", "wb") as f: f.write(data)
        os.replace(archive + ".part", archive)       # never a cut-off archive under the name (a crash mid-write)
    # a cached archive that won't open (cut off, damaged) is downloaded again ONCE — it used to fail every install
    for attempt in (0, 1):
        fresh = False
        try:
            os.makedirs(cache, exist_ok=True)
            fresh = not os.path.exists(archive)
            if fresh: download()
            elif not pinned_file(TMP_FONTS_URL, archive):   # a cached archive that isn't the pinned file (DEF-250) → fetched again
                os.remove(archive); fresh = True; download()
            with py7zr.SevenZipFile(archive, "r") as z: z.extractall(path=cache)
            for r, _d, files in os.walk(cache):
                if tmp_name in files: return os.path.join(r, tmp_name)
            return None
        except Exception as e:
            log(f"TMP font fetch failed: {e}")
            if fresh or attempt: return None
            try: os.remove(archive)
            except OSError: return None
    return None

# TextMeshPro gets our font as a FALLBACK only: the game's own font keeps every glyph it has (its look), ours fills
# the letters it lacks. An override replaced every TMP font in the game. Unity 6 → the system Arial (XUnity builds a
# TMP font from it); older → the arialuni bundle next to the exe.
def font_lines(tmp_font):
    return ["OverrideFontTextMeshPro=", f"FallbackFontTextMeshPro={tmp_font or 'Arial'}"]

# Edited textures (stage E, --textures): XUnity replaces a picture by the PNG in Translation/<lang>/Texture whose name
# ends in "[<key>-<original's hash>]", the key = the hash of the texture's NAME (src/textures/xunity.mjs — read from
# XUnity's own code). Scanned on scene load too: a picture set in a prefab never passes XUnity's setters. Never dumping
# (README: never ship with it). The same keys as src/textures/xunity.mjs TEXTURE_SETTINGS.
TEXTURE_KEYS = [("TextureDirectory", "Translation\\{Lang}\\Texture"), ("EnableTextureTranslation", "True"),
                ("EnableTextureScanOnSceneLoad", "True"), ("EnableTextureDumping", "False"),
                ("TextureHashGenerationStrategy", "FromImageName")]

def ini_set(text, section, key, value):
    """`key=value` in `[section]` of an ini text: replaced where it is, else added under the section (made if missing)."""
    lines = text.split("\n")
    start = next((i for i, l in enumerate(lines) if l.strip().lower() == f"[{section.lower()}]"), None)
    if start is None:
        return text.rstrip("\n") + f"\n\n[{section}]\n{key}={value}\n"
    end = next((i for i in range(start + 1, len(lines)) if lines[i].strip().startswith("[")), len(lines))
    for i in range(start + 1, end):
        if lines[i].split("=", 1)[0].strip().lower() == key.lower():
            lines[i] = f"{key}={value}"; return "\n".join(lines)
    lines.insert(start + 1, f"{key}={value}")
    return "\n".join(lines)

def texture_ini(text):
    for k, v in TEXTURE_KEYS: text = ini_set(text, "Texture", k, v)
    return text

def ini_get(text, section, key):
    """The value of `key` in `[section]` of an ini text, stripped; None when the key (or the section) isn't there."""
    sec = None
    for line in text.split("\n"):
        s = line.strip()
        if s.startswith("["): sec = s.strip("[]").strip().lower(); continue
        if sec == section.lower() and "=" in s and s.split("=", 1)[0].strip().lower() == key.lower():
            return s.split("=", 1)[1].strip()
    return None

# XUnity reads its translations from Translation/<[General] Language>/Text and translates only text it takes for
# [General] FromLanguage; a key missing from the file is XUnity's default (Language=en, FromLanguage=ja — it writes them
# in at the game's first start). A player's own config (XUnity tried before, another mod's set) is kept, but these two are
# set to ours: with Language=ru our Translation/uk went unread and the install said nothing (inventory 20 #2; the
# author's call, 2026-12-05). The removal brings the player's config back from its backup (RUNTIME_REWRITES).
XUNITY_DEFAULTS = {"Language": "en", "FromLanguage": "ja"}

def config_language(text, source, target):
    """(the config text with [General] Language / FromLanguage set to target / source, {key: the value it had} for the
    ones that differed — {} when both already match)."""
    was = {}
    for key, want in (("Language", target), ("FromLanguage", source)):
        if not want: continue                              # no source known: leave the player's
        have = ini_get(text, "General", key)
        if (have if have is not None else XUNITY_DEFAULTS[key]).lower() != str(want).lower():
            was[key] = have if have is not None else ""
            text = ini_set(text, "General", key, want)
    return text, was

# A game that ships its own MonoMod in <Game>_Data/Managed (Haste 1.3: MonoMod.Utils 25.0.9 + RuntimeDetour 25.3.1, for
# its Steam Workshop modloader) stops BepInEx 5.4.23.5's preloader: Mono takes MonoMod.Utils from Managed first, and
# BepInEx's code wants its own 22.1.29.1 (TypeLoadException 'MonoMod.Utils.Platform'). Doorstop 4's DLL search path
# override (BepInEx 5.4.23.5 ships Doorstop 4.5.0: [UnityMono] dll_search_path_override, read in its winhttp.dll) puts
# BepInEx\core before Managed. Only for such games (the author's choice, 2026-12-01): the game's own modloader then gets
# BepInEx's older MonoMod / Mono.Cecil and may not work while the translation is installed; removal takes the config.
# The same rule as src/detect/engine.mjs `ownMonoMod` (the Install tab's note). Relative, as Doorstop's target_assembly.
DOORSTOP_CONFIG = "doorstop_config.ini"
DOORSTOP_SECTION, DOORSTOP_KEY, DOORSTOP_VALUE = "UnityMono", "dll_search_path_override", "BepInEx\\core"

def game_monomod(game_dir):
    """The MonoMod DLLs the game itself ships (MonoMod*.dll in <Game>_Data/Managed), sorted; [] for none."""
    found = set()
    for data in glob.glob(os.path.join(glob.escape(game_dir), "*_Data")):
        try: found.update(f for f in os.listdir(os.path.join(data, "Managed")) if f.lower().startswith("monomod") and f.lower().endswith(".dll"))
        except OSError: pass
    return sorted(found)

def doorstop_search_path(text):
    """The [UnityMono] dll_search_path_override value of a doorstop_config.ini text: "" when empty, None without the key."""
    section = None
    for line in text.replace("\r\n", "\n").split("\n"):
        s = line.strip()
        if s.startswith("["): section = s.strip("[]").strip().lower(); continue
        if section == DOORSTOP_SECTION.lower() and "=" in s and not s.startswith(("#", ";")):
            k, v = s.split("=", 1)
            if k.strip().lower() == DOORSTOP_KEY: return v.strip()
    return None

def doorstop_override(path):
    """Set the override in a STAGED doorstop_config.ini (ours: BepInEx's own file) → "written" (set now, or already
    BepInEx\\core) · "kept" (another value is there: left) · "no-key" (no [UnityMono] section — not Doorstop 4's file:
    nothing written) · "no-file". Line ends and a BOM kept; every other line as it was."""
    try: raw = open(path, "rb").read()
    except OSError: return "no-file"
    bom = raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig", errors="replace")
    eol = "\r\n" if "\r\n" in text else "\n"
    lines = text.replace("\r\n", "\n").split("\n")
    start = next((i for i, l in enumerate(lines) if l.strip().lower() == f"[{DOORSTOP_SECTION.lower()}]"), None)
    if start is None: return "no-key"
    end = next((i for i in range(start + 1, len(lines)) if lines[i].strip().startswith("[")), len(lines))
    at = next((i for i in range(start + 1, end) if "=" in lines[i] and not lines[i].strip().startswith(("#", ";"))
               and lines[i].split("=", 1)[0].strip().lower() == DOORSTOP_KEY), None)
    if at is not None:
        have = lines[at].split("=", 1)[1].strip()
        if have.replace("/", "\\").rstrip("\\").lower() == DOORSTOP_VALUE.lower(): return "written"
        if have: return "kept"
        lines[at] = f"{DOORSTOP_KEY} = {DOORSTOP_VALUE}"
    else:
        lines.insert(start + 1, f"{DOORSTOP_KEY} = {DOORSTOP_VALUE}")
    with open(path, "wb") as f: f.write((b"\xef\xbb\xbf" if bom else b"") + eol.join(lines).encode("utf-8"))
    return "written"

def write_config(out_dir, game_dir, source, target, tmp_font, textures=False, known_source=True):
    """The XUnity config → {key: the value it had} for the [General] Language / FromLanguage it set in the player's own
    config ({} when none). An existing one is the user's — kept, except: its Language / FromLanguage are set to ours (else
    XUnity reads another folder — see config_language); one written by an earlier LocaForge with the Unity 6 bundle that
    has no Cyrillic gets its two font lines corrected; and with edited textures its [Texture] keys are set (the original
    goes back on uninstall)."""
    rel = os.path.join("BepInEx", "config", "AutoTranslatorConfig.ini")
    have = os.path.join(game_dir, rel) if game_dir else None   # None: a player package — always our config
    out = os.path.join(out_dir, rel)
    if have and os.path.exists(have):
        try: text = open(have, encoding="utf-8-sig").read()
        except Exception: return {}
        # runtime capture has no project: its "en" is a guess, so the player's FromLanguage stays (`known_source`)
        fixed, was = config_language(text, source if known_source else None, target)
        if "arialuni_sdf_u6000" not in text and not textures and not was: return {}
        if "arialuni_sdf_u6000" in text: fixed = re.sub(r"(?m)^OverrideFontTextMeshPro=.*$", font_lines(tmp_font)[0], fixed)
        if "arialuni_sdf_u6000" in text: fixed = re.sub(r"(?m)^FallbackFontTextMeshPro=.*$", font_lines(tmp_font)[1], fixed)
        if textures: fixed = texture_ini(fixed)
        if os.path.abspath(out) != os.path.abspath(have) or fixed != text:
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with open(out, "w", encoding="utf-8") as f: f.write(fixed)
        return was
    ini = (
        "[Service]\nEndpoint=\n\n"                       # empty = no online auto-translate; use our file only
        "[General]\n"
        f"Language={target}\nFromLanguage={source}\n\n"
        "[Behaviour]\nEnableTextMeshProImmersionFix=True\n"
        "OverrideFont=Arial\n"                           # Cyrillic for legacy UGUI / IMGUI text
        + "\n".join(font_lines(tmp_font)) + "\n"
        "IgnoreTextStartingWith=\\u180e;\nMaxCharactersPerTranslation=2500\n"
    )
    if textures: ini += "\n[Texture]\n" + "".join(f"{k}={v}\n" for k, v in TEXTURE_KEYS)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f: f.write(ini)
    return {}

def main():
    game_dir, project_json, target = sys.argv[1], sys.argv[2], sys.argv[3]
    no_dl = "--no-download" in sys.argv
    out_dir = sys.argv[sys.argv.index("--stage") + 1] if "--stage" in sys.argv else game_dir
    package = "--package" in sys.argv and out_dir != game_dir
    os.makedirs(out_dir, exist_ok=True)
    # Capture mode: install BepInEx + XUAT with NO translations, so XUAT dumps every displayed (already
    # decrypted) string to _AutoGeneratedTranslations.txt as you play — the runtime-harvest path.
    capture = "--capture" in sys.argv
    # --no-xunity: BepInEx alone (the separate locale of a system XUnity doesn't serve: our plugin is the translation)
    overlay = "--no-xunity" not in sys.argv
    proj = {} if (capture or project_json == "-" or not overlay) else json.load(open(project_json, encoding="utf-8-sig"))
    source = proj.get("source", "en")
    src2tgt = {} if (capture or not overlay) else src2tgt_of(proj)

    il2cpp = os.path.exists(os.path.join(game_dir, "GameAssembly.dll"))
    steps = ["bepinex", "xuat", "translate"]
    total = len(steps); done = 0
    print(f"PROGRESS 0 {total}", flush=True)

    bep_url, xuat_url = (None, None) if no_dl else resolve_urls(il2cpp, xunity=overlay)
    bepinex_ok = not package and os.path.isdir(os.path.join(game_dir, "BepInEx", "core"))
    bep_downloaded = False
    errors = []
    if not no_dl and not bepinex_ok:
        try:
            log(f"downloading BepInEx: {bep_url}")
            data = download_zip(bep_url)
            # BepInEx's changelog.txt would land in the game's root, where a game may keep its own — not needed
            extract_zip(data, out_dir, strip_top=bepinex_strip(data), skip=("changelog.txt",))
            bepinex_ok = bep_downloaded = True
        except Exception as e:
            errors.append(f"BepInEx download failed: {e}")
    # BepInEx 6's .NET runtime → the last .NET 6 (DOTNET_* above): only in a tree WE stage (downloaded, or a runtime a
    # caller staged before running this); a BepInEx already in the game keeps its own. A swap that fails = no BepInEx:
    # the install refuses rather than put in the old runtime unsaid.
    dotnet = None
    ddir = os.path.join(out_dir, "dotnet")
    if (bep_downloaded or out_dir != game_dir) and runtime_version(ddir):
        try: dotnet = update_dotnet(ddir, no_dl)
        except Exception as e:
            errors.append(f".NET {DOTNET_VERSION} for BepInEx failed: {e}"); bepinex_ok = False; dotnet = {"error": str(e)}
    # The game ships its own MonoMod (Haste): Doorstop gets BepInEx\core first — only in the doorstop config WE put in
    # (the staged tree's: downloaded, or BepInEx's files a caller staged before running this). A BepInEx the game already
    # has keeps its own config: "game-has" (it has the override) or "not-ours" (it hasn't — that BepInEx won't load either).
    monomod = [] if il2cpp else game_monomod(game_dir)
    doorstop = None
    if monomod:
        state = doorstop_override(os.path.join(out_dir, DOORSTOP_CONFIG)) if (out_dir != game_dir or bep_downloaded) else "no-file"
        if state == "no-file":
            try: theirs = doorstop_search_path(open(os.path.join(game_dir, DOORSTOP_CONFIG), encoding="utf-8-sig").read())
            except OSError: theirs = None
            state = "game-has" if (theirs or "").replace("/", "\\").rstrip("\\").lower() == DOORSTOP_VALUE.lower() else "not-ours"
        doorstop = {"monomod": monomod, "override": state, "value": DOORSTOP_VALUE}
        log(f"the game ships its own MonoMod ({', '.join(monomod)}): Doorstop's {DOORSTOP_KEY} = {DOORSTOP_VALUE} -> {state}")
    done += 1; print(f"PROGRESS {done} {total}", flush=True)

    xuat_ok = overlay and not package and has_xunity(game_dir)
    if overlay and not no_dl and not xuat_ok:
        try:
            log(f"downloading XUAT: {xuat_url}")
            data = download_zip(xuat_url)
            extract_zip(data, out_dir)
            xuat_ok = True
        except Exception as e:
            errors.append(f"XUAT download failed: {e}")
    # what the install never uses stays out (UNUSED above) — only from a staging tree, which holds nothing of the game's
    unused = drop_unused(out_dir) if out_dir != game_dir else []
    if unused: log(f"left out what the install never uses: {len(unused)} files")
    done += 1; print(f"PROGRESS {done} {total}", flush=True)

    # Cyrillic font: legacy text via OverrideFont=Arial (always); TextMeshPro: Unity 6 → the system Arial, older →
    # the arialuni bundle next to the exe.
    major = detect_unity_version(game_dir)
    tmp_font = tmp_font_for_version(major) if overlay else None     # --no-xunity: XUnity's font settings don't apply
    font_ok = tmp_font is None                           # Unity 6: the system font needs nothing installed
    cyrillic = target.lower().startswith(("uk", "ru", "be", "bg", "sr", "mk"))
    font_fetch = {"file": tmp_font, "url": TMP_FONTS_URL, "size": PINNED[TMP_FONTS_URL][0], "sha256": PINNED[TMP_FONTS_URL][1]} if package and tmp_font and cyrillic else None
    if not overlay: pass                                 # no XUnity: no bundle, no config, no translation file
    elif package: pass                                   # the player's installer fetches it (font_fetch)
    elif tmp_font and cyrillic:                          # Cyrillic targets need the TMP font
        if os.path.isfile(os.path.join(game_dir, tmp_font)): font_ok = True
        else:
            src = find_or_fetch_font(tmp_font, no_dl)
            if src:
                try: shutil.copyfile(src, os.path.join(out_dir, tmp_font)); font_ok = True
                except Exception as e: errors.append(f"font copy failed: {e}")
            elif not no_dl:
                errors.append(f"TMP font '{tmp_font}' not installed (need py7zr, or drop the bundle next to the game exe / into LocaForge/fonts/). Legacy UI already uses Arial; TextMeshPro text may show squares until the bundle is present.")
    elif tmp_font:
        font_ok = os.path.isfile(os.path.join(game_dir, tmp_font))
    # the player's own config's Language / FromLanguage, set to ours (the Install tab says so)
    xlang = write_config(out_dir, None if package else game_dir, source, target, tmp_font, textures="--textures" in sys.argv,
                         known_source=not capture and project_json != "-") if overlay else {}
    n = 0 if (capture or not overlay) else write_translation_file(out_dir, target, src2tgt)
    done += 1; print(f"PROGRESS {done} {total}", flush=True)

    emit_result({"il2cpp": il2cpp, "bepinex": bepinex_ok, "xuat": xuat_ok, "overlay": overlay,
                 "translations": n, "unityVersion": major, "tmpFont": (tmp_font or "Arial (system)") if overlay else None,
                 "fontInstalled": font_ok, "fontFetch": font_fetch, "doorstopOverride": doorstop, "dotnet": dotnet,
                 "unused": len(unused),
                 **({"xunityLanguage": {"set": {k: (target if k == "Language" else source) for k in xlang}, "was": xlang}} if xlang else {}),
                 "errors": errors})

if __name__ == "__main__":
    try: main()
    except Exception as e:
        sys.stderr.write(traceback.format_exc())
        emit_result({"errors": [str(e)]})
