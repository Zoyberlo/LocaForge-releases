# Shared helpers for the Unity extraction/diagnose tools.
import os, glob, re, json, sys, contextlib

# The RESULT payload is wrapped in these unique sentinels so stray stdout (UnityPy / C-extensions / a
# worker process sharing fd 1) can never corrupt it — the Node parser extracts by sentinel, not by line
# prefix. Keep in sync with runPyScript() in src/server/util.mjs.
RESULT_BEGIN = "@@LF_RESULT@@"
RESULT_END = "@@LF_END@@"

def emit_result(obj):
    """Emit the final RESULT payload for the Node runner (sentinel-wrapped, on its own line)."""
    sys.stdout.write("\n" + RESULT_BEGIN + json.dumps(obj) + RESULT_END + "\n")
    sys.stdout.flush()

def dump_json(obj, path, indent=None):
    """json.dump(ensure_ascii=False) that survives lone surrogates from UnityPy's byte decoding
    (garbage asset names decoded with surrogateescape can't be re-encoded to UTF-8). The happy path
    writes strict UTF-8 at no extra cost; only if a dirty string trips it do we rewrite replacing the
    unencodable chars — so one bad name never aborts the whole extraction/diagnosis."""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)   # a bare file name: the current folder (inventory 19 #5)
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, indent=indent)
    except UnicodeEncodeError:
        with open(path, "w", encoding="utf-8", errors="replace") as f:
            json.dump(obj, f, ensure_ascii=False, indent=indent)

LANG_NAMES = {
    "english", "french", "german", "spanish", "italian", "russian", "ukrainian", "polish",
    "portuguese", "japanese", "korean", "chinese", "dutch", "swedish", "norwegian", "danish",
    "finnish", "czech", "hungarian", "romanian", "bulgarian", "greek", "turkish", "thai",
    "vietnamese", "arabic", "indonesian", "brazilian", "latam", "simplified", "traditional",
}
CODE2NAME = {"en": "english", "fr": "french", "de": "german", "es": "spanish", "it": "italian",
    "ru": "russian", "uk": "ukrainian", "pl": "polish", "pt": "portuguese", "ja": "japanese",
    "ko": "korean", "zh": "chinese", "nl": "dutch", "sv": "swedish", "cs": "czech"}
CODES = set(CODE2NAME)
# Native / autonym language names (so CSV headers like "Deutsch", "Українська", "日本語" are recognized).
NATIVE_NAMES = {
    "deutsch", "français", "francais", "español", "espanol", "italiano", "português", "portugues",
    "русский", "українська", "polski", "magyar", "čeština", "cestina", "türkçe", "turkce",
    "nederlands", "svenska", "suomi", "dansk", "norsk", "română", "romana", "ελληνικά",
    "日本語", "中文", "简体中文", "繁體中文", "繁体中文", "한국어", "ภาษาไทย", "tiếng việt", "العربية",
}

def is_lang(h):
    h = (h or "").strip().strip('"').lower()
    if not h:
        return False
    if h in LANG_NAMES or h in NATIVE_NAMES or h in CODES:
        return True
    # region/variant forms: "en-US", "en_US", "Español (España)", "pt-BR" → check the base token (en_US: inventory 19 #4)
    base = re.split(r"[-_(]", h)[0].strip()
    return bool(base) and (base in CODES or base in LANG_NAMES or base in NATIVE_NAMES)

def asset_files(data_dir, globs=None):
    """Default scan set, or a custom list of globs (relative to data_dir, supports **). The folder itself is escaped: a
    game in `Game [GOG]` read `[GOG]` as a character class and matched nothing (inventory 19 #1)."""
    files = []
    data_dir = glob.escape(data_dir)
    if globs:
        for g in globs:
            files += glob.glob(os.path.join(data_dir, g), recursive=True)
    else:
        aa = os.path.join(data_dir, "StreamingAssets", "aa")
        if os.path.isdir(aa):
            files += glob.glob(os.path.join(aa, "**", "*.bundle"), recursive=True)
        # data.unity3d = "compressed player data": EVERY scene/asset in one bundle (Nine Sols 2.8 GB, PEAK, Sea of
        # Stars, Skul, For The King II). Never scanning it made Nine Sols look "runtime-only" — its I2 is in there.
        for pat in ("resources.assets", "sharedassets*.assets", "globalgamemanagers.assets", "data.unity3d"):
            files += glob.glob(os.path.join(data_dir, pat))
        files += [f for f in glob.glob(os.path.join(data_dir, "level*")) if not f.endswith(".resS")]
    seen = set(); out = []
    for f in files:
        if os.path.isfile(f) and f not in seen:
            seen.add(f); out.append(f)
    return out

# ---- UnityFS bundles read in place (data.unity3d = "compressed player data") ----
# UnityPy.load() decompresses a whole bundle into memory and parses every object in it: Nine Sols' data.unity3d
# (2.6 GB → 28 GB unpacked) took 49 GB of RAM. But its directory says what is inside, and 26 of those 28 GB are
# textures/audio (.resS/.resource) that never hold text — so we decompress only the blocks of the inner files we
# read, one inner file at a time. Header layout mirrors UnityPy's BundleFile.read_fs (alignment + flag variants).

def _unity_version_tuple(s):
    m = re.match(r"(\d+)\.(\d+)\.(\d+)", s or "")
    return tuple(int(x) for x in m.groups()) if m else (0,)

def unity_fs_layout(path):
    """{"data": file offset of the first block, "blocks": [(uncompressed, compressed, flags)], "nodes": [(offset, size,
    flags, path)]} of a UnityFS bundle, read from its header (only the small blocks-info section is decompressed). Node
    offsets index the concatenated UNCOMPRESSED blocks. None: not UnityFS, encrypted (UnityCN) or unreadable."""
    import struct
    try:
        with open(path, "rb") as f:
            head = f.read(4096)
            if not head.startswith(b"UnityFS\0"):
                return None
            pos = 8
            version = struct.unpack(">I", head[pos:pos + 4])[0]; pos += 4
            strs = []
            for _ in range(2):                                    # player version ("5.x.x"), engine version
                end = head.index(b"\0", pos); strs.append(head[pos:end].decode("latin1")); pos = end + 1
            _, csize, usize, flags = struct.unpack(">qIII", head[pos:pos + 20]); pos += 20
            eng = _unity_version_tuple(strs[1])
            # Unity CN's encryption flag (0x200) became BlockInfoNeedPaddingAtStart in these versions (UnityPy's rule)
            old_flags = eng < (2020,) or (eng[0] == 2020 and eng < (2020, 3, 34)) or \
                (eng[0] == 2021 and eng < (2021, 3, 2)) or (eng[0] == 2022 and eng < (2022, 1, 1))
            if flags & (0x200 if old_flags else 0x1400):
                return None
            if version >= 7 or (eng[0] == 2019 and eng >= (2019, 4, 15)):
                pos = (pos + 15) // 16 * 16
            if flags & 0x80:                                      # blocks info at the end of the file
                f.seek(os.path.getsize(path) - csize); info = f.read(csize); data = pos
            else:
                f.seek(pos); info = f.read(csize); data = pos + csize
            if not old_flags and flags & 0x200:
                data = (data + 15) // 16 * 16
        from UnityPy.helpers.CompressionHelper import DECOMPRESSION_MAP
        info = DECOMPRESSION_MAP[flags & 0x3F](info, usize)
        n = struct.unpack(">i", info[16:20])[0]; p = 20
        blocks = [struct.unpack(">IIH", info[p + i * 10:p + i * 10 + 10]) for i in range(n)]; p += n * 10
        m = struct.unpack(">i", info[p:p + 4])[0]; p += 4
        nodes = []
        for _ in range(m):
            off, size, fl = struct.unpack(">qqI", info[p:p + 20]); p += 20
            end = info.index(b"\0", p); nodes.append((off, size, fl, info[p:end].decode("utf-8", "replace"))); p = end + 1
        return {"data": data, "blocks": blocks, "nodes": nodes, "engine": strs[1]}
    except Exception:
        return None

def bundle_uncompressed_size(path):
    """Total uncompressed size of a UnityFS bundle, from its header only, or None (not UnityFS / unreadable / encrypted)."""
    lay = unity_fs_layout(path)
    return sum(b[0] for b in lay["blocks"]) if lay else None

class UnityFSFile:
    """Random access to the inner files of a UnityFS bundle: read(offset, size) decompresses only the blocks that
    cover that range. One open handle; the block index is built once."""
    def __init__(self, path, layout=None):
        import bisect
        self.path, self.layout = path, layout or unity_fs_layout(path)
        if not self.layout:
            raise ValueError("not a readable UnityFS bundle")
        self._bisect = bisect.bisect_right
        self.ustart, self.cstart = [], []
        u, c = 0, self.layout["data"]
        for us, cs, _ in self.layout["blocks"]:
            self.ustart.append(u); self.cstart.append(c); u += us; c += cs
        self.fh = open(path, "rb")

    def read(self, offset, size):
        """The uncompressed bytes [offset, offset + size) as a bytearray (UnityPy reads it without copying)."""
        from UnityPy.helpers.CompressionHelper import DECOMPRESSION_MAP
        blocks, out, end, at = self.layout["blocks"], bytearray(size), offset + size, 0
        i = max(0, self._bisect(self.ustart, offset) - 1)
        while i < len(blocks) and self.ustart[i] < end:
            us, cs, fl = blocks[i]
            self.fh.seek(self.cstart[i])
            raw = DECOMPRESSION_MAP[fl & 0x3F](self.fh.read(cs), us)
            lo, hi = max(0, offset - self.ustart[i]), min(us, end - self.ustart[i])
            out[at:at + hi - lo] = memoryview(raw)[lo:hi]; at += hi - lo; i += 1
        if at != size:
            raise ValueError(f"short read: {at} of {size} bytes")
        return out

    def node(self, name):
        """(offset, size) of an inner file by name (case-insensitive, with or without its folder), or None."""
        want = name.replace("\\", "/").lower()
        for off, size, _, path in self.layout["nodes"]:
            p = path.lower()
            if p == want or p.rsplit("/", 1)[-1] == want.rsplit("/", 1)[-1]:
                return off, size
        return None

    def close(self):
        try: self.fh.close()
        except Exception: pass

# Inner files that never hold text: texture/mesh/audio/video payloads and the engine's built-in resources.
_INNER_SKIP = re.compile(r"\.(resS|resource)$|(^|/)(unity default resources|unity_builtin_extra)$", re.I)
_INNER_KEEP = re.compile(r"^(resources\.assets|sharedassets\d+\.assets|globalgamemanagers\.assets|level\d+)$", re.I)

def unity_fs_text_nodes(layout):
    """The inner files of a player-data bundle that the extraction reads — the same set asset_files() takes from a
    loose _Data folder: [(path, offset, size)]."""
    return [(path, off, size) for off, size, _, path in layout["nodes"]
            if not _INNER_SKIP.search(path) and _INNER_KEEP.match(path.rsplit("/", 1)[-1])]

_ENV_CLASS = None

def open_inner(bundle, name, data_dir=None):
    """UnityPy Environment holding ONE inner file of a UnityFS bundle (a UnityFSFile). Its objects are that file's;
    external references (a MonoBehaviour's m_Script → MonoScript in globalgamemanagers.assets) load the sibling from
    the same bundle on demand as a dependency (not listed in env.objects) — as UnityPy does for loose files."""
    global _ENV_CLASS
    import UnityPy
    if _ENV_CLASS is None:
        class BundleEnv(UnityPy.Environment):
            def find_file(self, name, is_dependency=True):
                cab = self.get_cab(name)
                if cab: return cab
                node = self.bundle.node(name)
                if node:
                    return self.load_file(self.bundle.read(*node), name=name, is_dependency=True)
                return super().find_file(name, is_dependency)       # e.g. "unity default resources" next to it
        _ENV_CLASS = BundleEnv
    # An inner file read on its own doesn't know the bundle header's Unity version, and stripped files ("0.0.0" —
    # Sea of Stars' script CAB) can't be parsed without one: UnityPy's fallback version stands in for it.
    eng = bundle.layout.get("engine") or ""
    if re.match(r"[1-9]\d*\.\d+\.\d+[abfpx]\d+", eng) and not UnityPy.config.FALLBACK_UNITY_VERSION:
        UnityPy.config.FALLBACK_UNITY_VERSION = eng
    env = _ENV_CLASS(path=data_dir or os.path.dirname(os.path.abspath(bundle.path)))
    env.bundle = bundle
    node = bundle.node(name)
    if node is None:
        raise FileNotFoundError(name)
    env.load_file(bundle.read(*node), name=name)
    return env

# A unit of work is a loose asset file (path) or one inner file of a player-data bundle (bundle path, inner name, size).
def unit_name(unit):
    return os.path.basename(unit) if isinstance(unit, str) else f"{os.path.basename(unit[0])}/{unit[1]}"

def unit_size(unit):
    if not isinstance(unit, str): return unit[2]
    try: return os.path.getsize(unit)
    except OSError: return 0

def asset_units(files):
    """Work units for asset files: a loose file stays its path, a data.unity3d becomes one unit per inner text file.
    → (units, [(bundle, layout)] read in place, [bundles that can't be read in place — loading them whole is the
    caller's RAM decision])."""
    units, inplace, whole = [], [], []
    for f in files:
        if os.path.basename(f).lower() != "data.unity3d": units.append(f); continue
        lay = unity_fs_layout(f)
        if not lay: whole.append(f); continue
        units += [(f, name, size) for name, _, size in unity_fs_text_nodes(lay)]
        inplace.append((f, lay))
    return units, inplace, whole

_BUNDLES = {}        # per process: bundle path → UnityFSFile (its block index is built once)

def load_unit(unit, data_dir=None):
    """UnityPy Environment of one unit."""
    import UnityPy
    if isinstance(unit, str): return UnityPy.load(unit)
    bundle, name, _ = unit
    b = _BUNDLES.get(bundle) or _BUNDLES.setdefault(bundle, UnityFSFile(bundle))
    return open_inner(b, name, data_dir)

def field_names(obj):
    try:
        return [c.m_Name for c in obj.serialized_type.nodes.m_Children]
    except Exception:
        return []

def text_of_bytes(b):
    """A TextAsset's bytes as text: by its BOM (UTF-8, UTF-16 LE / BE), UTF-16 without one by its NUL pattern (when it then
    reads as text), else UTF-8. None: no text we can tell (a binary asset, a cp1252 one) — the caller keeps its old
    reading. Read as UTF-8 only, a UTF-16 CSV / XML parsed to nothing (inventory 20 #4: Lacuna's DialogueLog / Steps XML,
    Chained Echoes' backers CSV)."""
    if b.startswith(b"\xef\xbb\xbf"):
        try: return b[3:].decode("utf-8")
        except UnicodeDecodeError: return None
    if b[:2] in (b"\xff\xfe", b"\xfe\xff"):
        try: return b[2:].decode("utf-16-le" if b[0] == 0xFF else "utf-16-be")
        except UnicodeDecodeError: return None
    head = b[:400]; n = len(head) // 2
    if n >= 2 and len(b) % 2 == 0:
        ev, od = head[0::2].count(0), head[1::2].count(0)
        if od > n * 0.4 and ev <= n * 0.05 or ev > n * 0.4 and od <= n * 0.05:
            try:                                   # 16-bit numbers look the same: it must read as text
                t = b.decode("utf-16-le" if od > ev else "utf-16-be")
                if not re.search("[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]", t): return t
            except UnicodeDecodeError: pass
    try: return b.decode("utf-8")
    except UnicodeDecodeError: return None
    # no cp1252 guess: over 42 games it read only Valheim's font licence, and turned GTFO's obfuscated `*_bin` data
    # blocks (ASCII with a few high bytes, no NUL) into Latin-1 letters for the raw scan (2026-12-05)

def textasset_text(obj):
    try:
        d = obj.read()
        raw = d.m_Script
        if isinstance(raw, str):              # UnityPy decodes it as UTF-8 with its bad bytes as surrogates: re-read those
            text = raw
            if "\x00" in raw or re.search("[\udc80-\udcff]", raw):
                try: text = text_of_bytes(raw.encode("utf-8", "surrogateescape")) or raw
                except UnicodeEncodeError: pass
        else:
            b = bytes(raw); text = text_of_bytes(b) or b.decode("utf-8", "replace")
        # a leading BOM is never text: it hid an ink story (`startswith('{"inkVersion"')`) and broke json.loads
        return d.m_Name, (text[1:] if text.startswith("\ufeff") else text)
    except Exception:
        return None, None

# ---- Type trees for player data that has none (release builds strip them) ----
# UnityPy's TypeTreeGenerator rebuilds them from the game's own code — Mono: Managed/*.dll; IL2CPP: GameAssembly +
# global-metadata.dat through its bundled Cpp2IL (~0.9 GB and ~6 s per process). That Cpp2IL (pre-release.19 in
# TypeTreeGeneratorAPI 0.0.10) reads metadata 23–31 only: Unity 6000.3+ (v39, Windblown) failed → None. For those the
# server runs a newer Cpp2IL (src/server/cpp2il.mjs, on demand) and names the folder of its dummy DLLs in
# LOCAFORGE_DUMMY_DLLS: it loads like a Mono game's Managed folder. This is what UABEA/AssetStudio do with
# Cpp2IL/Il2CppDumper dummy DLLs. Backend "AssetStudio" reads the I2 sources where "AssetsTools" fails (Moonlighter,
# Unsouled, Bō, A Space for the Unbound) — AssetsTools is the retry. Research: docs/RESEARCH-TOOLING-2026-10.md §2.
GEN_BACKENDS = ("AssetStudio", "AssetsTools")
DUMMY_DLLS_ENV = "LOCAFORGE_DUMMY_DLLS"

def generator_api():
    """TypeTreeGeneratorAPI (the .NET generator, pip-installed best effort) is there — found, not loaded."""
    try:
        import importlib.util
        return importlib.util.find_spec("TypeTreeGeneratorAPI") is not None
    except Exception:
        return False

def dummy_dll_dir():
    """The folder of Cpp2IL dummy DLLs the server named for this run (LOCAFORGE_DUMMY_DLLS), or None (unset, missing,
    or no .dll in it)."""
    d = os.environ.get(DUMMY_DLLS_ENV) or ""
    try:
        return d if d and any(f.lower().endswith(".dll") for f in os.listdir(d)) else None
    except OSError:
        return None

def read_unity_version(data_dir):
    for f in ("globalgamemanagers", "data.unity3d"):
        try:
            with open(os.path.join(data_dir, f), "rb") as fh:
                head = fh.read(4096).decode("latin1", "replace")
            m = re.search(r"\d{1,4}\.\d+\.\d+[abfpx]\d+", head)
            if m: return m.group(0)
        except Exception:
            pass
    return None

_NATIVE_ISOLATED = False

def isolate_native_stdout():
    """Native code (the .NET type-tree generator) prints straight to fd 1, and our stdout is the framed protocol. So
    fd 1 is pointed at stderr ONCE for the rest of the process, and sys.stdout moves to a private copy of the real
    stdout. Never swapped back: .NET caches the console handle on its first write, and restoring fd 1 closed that
    handle — the next generator error died with "The handle is invalid" (diagnose on PEAK). Spawned workers inherit
    fd 1 = stderr. Idempotent."""
    global _NATIVE_ISOLATED
    if _NATIVE_ISOLATED: return
    _NATIVE_ISOLATED = True
    try:
        out = sys.stdout
        out.flush()
        keep = os.dup(1)
        os.dup2(2, 1)
        sys.stdout = os.fdopen(keep, "w", encoding=out.encoding or "utf-8", errors=out.errors or "strict", buffering=1)
    except (OSError, ValueError, AttributeError):
        pass

@contextlib.contextmanager
def native_stdout_to_stderr():
    """Around calls into native code that may print: makes sure fd 1 is already stderr (isolate_native_stdout)."""
    isolate_native_stdout()
    yield

def game_code(data_dir):
    """("mono", Managed dir) / ("il2cpp", (GameAssembly, metadata)) / (None, None) — what a generator loads."""
    managed = os.path.join(data_dir, "Managed")
    if os.path.isdir(managed) and any(f.lower().endswith(".dll") for f in os.listdir(managed)):
        return "mono", managed
    root = os.path.dirname(os.path.abspath(data_dir))
    meta = os.path.join(data_dir, "il2cpp_data", "Metadata", "global-metadata.dat")
    for name in ("GameAssembly.dll", "GameAssembly.so"):
        ga = os.path.join(root, name)
        if os.path.isfile(ga) and os.path.isfile(meta):
            return "il2cpp", (ga, meta)
    return None, None

def make_generator(data_dir, backend=GEN_BACKENDS[0]):
    """A TypeTreeGenerator for the game's script classes (Mono or IL2CPP), or None. `g.lf_source` says what it was made
    from: "mono", "il2cpp" (the bundled Cpp2IL) or "dlls" (the dummy DLLs of LOCAFORGE_DUMMY_DLLS — an IL2CPP game
    only, tried first; the bundled Cpp2IL is the fallback when they don't load)."""
    kind, src = game_code(data_dir)
    if not kind:
        return None
    try:
        from UnityPy.helpers.TypeTreeGenerator import TypeTreeGenerator
    except Exception:
        return None
    dlls = dummy_dll_dir() if kind == "il2cpp" else None
    for how in (["dlls"] if dlls else []) + [kind]:
        try:
            with native_stdout_to_stderr():
                g = TypeTreeGenerator(read_unity_version(data_dir) or "2021.3.0f1", backend)
                if how == "il2cpp":
                    with open(src[0], "rb") as a, open(src[1], "rb") as m:
                        g.load_il2cpp(a.read(), m.read())
                else:
                    g.load_local_dll_folder(dlls if how == "dlls" else src)
            g.lf_source = how
            return g
        except Exception as e:
            if how == "dlls": sys.stderr.write(f"[gen] the dummy DLLs did not load ({type(e).__name__}: {e}) — the bundled Cpp2IL\n")
    return None

def node_rows(gen, assembly, fullname):
    """Generated layout of a script class as picklable rows [(level, type, name, metaflag)], or None. IL2CPP
    registers modules WITHOUT ".dll" while MonoScript.m_AssemblyName has it (UnityPy's get_nodes_up only adds it)."""
    alt = assembly[:-4] if assembly.lower().endswith(".dll") else assembly + ".dll"
    for asm in (assembly, alt):
        try:
            with native_stdout_to_stderr():
                base = gen.get_nodes(asm, fullname)
        except Exception:
            continue
        if base:
            return [(b.m_Level, b.m_Type, b.m_Name, b.m_MetaFlag) for b in base]
    return None

def node_from_rows(rows):
    """UnityPy TypeTreeNode root for obj.read_typetree(...). (Feeding the generator's own node list fails on
    UnityPy 1.25: "'TypeTreeNode' object has no attribute 'm_Children'".)"""
    from UnityPy.helpers.TypeTreeNode import TypeTreeNode
    return TypeTreeNode.from_list([TypeTreeNode(lv, tp, nm, 0, 0, m_MetaFlag=mf) for lv, tp, nm, mf in rows])

# Addressables bundles keep their MonoScripts in ANOTHER bundle ("archive:/CAB-<hash>/…"): a shared script bundle
# (Sea of Stars, For The King II — whose file is named <hash>.bundle) or a scene bundle's .sharedAssets (Chained
# Echoes). UnityPy can't find those by name, and while trying it lists the whole folder. So the CAB is located here —
# <hash>.bundle next to the bundle, else the caller's CAB index (bundle_cab_index) — and only that inner file is read
# (UnityFSFile), once per process, keeping just its {pathID: class} table.
_CAB_INDEX = {}       # "cab-<hash>" → bundle path (set_cab_index)
_CAB_SCRIPTS = {}     # inner file name (lower) → {pathID: (assembly, "Namespace.Class")}

def set_cab_index(index):
    _CAB_INDEX.clear(); _CAB_INDEX.update(index or {})

def bundle_cab_index(bundles, limit=3000):
    """{"cab-<hash>": bundle path} from the headers of up to `limit` bundles (~1 s per 1k bundles once cached;
    For The King II's 6.2k cold took 76 s — above the limit the <hash>.bundle naming has to do)."""
    out = {}
    if len(bundles) > limit: return out
    for f in bundles:
        lay = unity_fs_layout(f)
        for _, _, _, path in (lay or {}).get("nodes", []):
            if not _INNER_SKIP.search(path): out[path.split(".")[0].lower()] = f
    return out

def _cab_scripts(inner, here_dir):
    inner = inner.lower()
    if inner in _CAB_SCRIPTS: return _CAB_SCRIPTS[inner]
    out, cab = {}, inner.split(".")[0]
    bundle = _CAB_INDEX.get(cab)
    if bundle is None and here_dir and cab.startswith("cab-"):
        cand = os.path.join(here_dir, cab[4:] + ".bundle")
        if os.path.isfile(cand): bundle = cand
    if bundle:
        b = None
        try:
            b = UnityFSFile(bundle)
            env = open_inner(b, inner)
            for o in env.objects:
                if o.type.name == "MonoScript":
                    d = o.read()
                    out[o.path_id] = (d.m_AssemblyName, ((d.m_Namespace + ".") if d.m_Namespace else "") + d.m_ClassName)
        except Exception:
            pass
        finally:
            if b: b.close()
    _CAB_SCRIPTS[inner] = out
    return out

def script_ref(obj):
    """(m_FileID, m_PathID) of a MonoBehaviour's m_Script, read from its first bytes: m_GameObject PPtr, m_Enabled
    (+ align), m_Script PPtr. NOT obj.read(): that parses the whole object, and UnityPyBoost segfaults on some
    [SerializeReference] data (Skul) — a dead worker used to hang the whole extraction."""
    data = obj.get_raw_data()
    wide = obj.assets_file.header.version >= 14                  # 64-bit path ids since Unity 5
    order = "big" if getattr(obj.reader, "endian", "<") == ">" else "little"
    at = 4 + (8 if wide else 4) + 4
    fid = int.from_bytes(data[at:at + 4], order, signed=True)
    pid = int.from_bytes(data[at + 4:at + 4 + (8 if wide else 4)], order, signed=True)
    return fid, pid

def resolve_pptr(obj, fid, pid):
    """The ObjectReader a PPtr (fid, pid) of `obj` points to — same file, or a sibling found by UnityPy's own rules
    (container files, then environment) — or None. Not for "archive:/" CABs (see _cab_scripts)."""
    if not pid: return None
    f = obj.assets_file
    try:
        if fid == 0: return f.objects[pid]
        ext = f.externals[fid - 1].path
        name = (ext[9:] if ext.startswith("archive:/") else ext).rsplit("/", 1)[-1].lower()
        target = next((x for k, x in (getattr(f.parent, "files", None) or {}).items() if k.lower() == name), None)
        if target is None: target = f.environment.find_file(name)
        return target.objects[pid]
    except Exception:
        return None

def script_class(obj):
    """(assembly, "Namespace.Class") of a MonoBehaviour's script, or None (e.g. a PPtr into a bundle we can't find)."""
    try:
        fid, pid = script_ref(obj)
        if fid:
            ext = obj.assets_file.externals[fid - 1].path
            if ext.startswith("archive:/"):
                here = getattr(obj.assets_file.environment, "path", None)
                return _cab_scripts(ext.rsplit("/", 1)[-1], here).get(pid)
        target = resolve_pptr(obj, fid, pid)
        if target is None or target.type.name != "MonoScript": return None
        sc = target.read()
        return sc.m_AssemblyName, ((sc.m_Namespace + ".") if sc.m_Namespace else "") + sc.m_ClassName
    except Exception:
        return None

def build_scenes(data_dir):
    """Scene names in build order (levelN = scene N) from BuildSettings in globalgamemanagers (loose or inside
    data.unity3d), or []."""
    loose, bundle = os.path.join(data_dir, "globalgamemanagers"), os.path.join(data_dir, "data.unity3d")
    try:
        if os.path.isfile(loose): env = load_unit(loose, data_dir)
        elif os.path.isfile(bundle): env = load_unit((bundle, "globalgamemanagers", 0), data_dir)
        else: return []
        for o in env.objects:
            if o.type.name == "BuildSettings":
                return [os.path.splitext(s.replace("\\", "/").rsplit("/", 1)[-1])[0] for s in (o.read().scenes or [])]
    except Exception:
        pass
    return []

def script_classes(units, data_dir=None):
    """{(assembly, "Namespace.Class")} of every MonoScript in the player data's globalgamemanagers.assets (loose or
    inside data.unity3d) — the scripts any scene or resource of the build can reference. Empty when there is none."""
    ggm = next((u for u in units if (u if isinstance(u, str) else u[1]).replace("\\", "/").rsplit("/", 1)[-1].lower()
                == "globalgamemanagers.assets"), None)
    out = set()
    if ggm is None: return out
    try: env = load_unit(ggm, data_dir)
    except Exception: return out
    for o in env.objects:
        if o.type.name != "MonoScript": continue
        try:
            d = o.read()
            out.add((d.m_AssemblyName, ((d.m_Namespace + ".") if d.m_Namespace else "") + d.m_ClassName))
        except Exception:
            pass
    return out

# Engine modules and packages whose classes hold no game text — and whose generated layouts are where the .NET
# generator dies (UnityEngine.UIElements.VisualTreeAsset overflows its stack). Rewired: controller-definition names,
# the bulk of Chained Echoes' raw-scan noise.
_NO_TEXT_ASSEMBLIES = re.compile(r"^(UnityEngine(\.\w+Module)?|Unity\.(RenderPipelines|Postprocessing|Burst|Collections|"
                                 r"Mathematics|Timeline|Cinemachine|InputSystem|Addressables|ResourceManager|"
                                 r"VisualEffectGraph|Animation|AI|Entities|Physics|Splines|ProBuilder)[\w.]*|Cinemachine|"
                                 r"Rewired[\w.]*|FMODUnity|AkSoundEngine|Wwise[\w.]*|DOTween[\w.]*|Sirenix[\w.]*)(\.dll)?$", re.I)

def text_capable(rows):
    """A layout that can hold text: a string field other than the object's own m_Name."""
    return any(t == "string" and not (lv == 1 and nm == "m_Name") for lv, t, nm, _ in rows)

def _layouts_child(data_dir, backend, classes, conn):
    """Generator side of generate_layouts. classes: [(assembly or None, fullname)] — None = find the module (a loc
    system's ScriptableObject named by class only: such classes are not in get_monobehaviour_definitions)."""
    g = make_generator(data_dir, backend)
    if g is None:
        conn.send(("nogen",)); return
    conn.send(("gen", getattr(g, "lf_source", None)))
    mods = None
    for asm, full in classes:
        conn.send(("begin", full))
        if asm:
            rows = node_rows(g, asm, full)
        else:
            if mods is None:
                try: mods = sorted({a for a, _ in g.get_monobehaviour_definitions()})
                except Exception: mods = []
            rows = next((r for r in (node_rows(g, m, full) for m in mods) if r), None)
        conn.send(("rows", full, rows))
    conn.send(("done",))

def generate_layouts(data_dir, classes, backend=GEN_BACKENDS[0], keep=text_capable, max_restarts=8,
                     init_timeout=180, class_timeout=20):
    """Generated layouts for script classes [(assembly or None, fullname)], made in throwaway processes (an IL2CPP
    generator holds ~0.9 GB; nothing of it stays in ours). A class whose generation KILLS the process (the .NET
    generator overflows its stack on PEAK's VisualTreeAsset) or hangs it (> class_timeout s) is skipped and a fresh
    child goes on after it.
    → ({fullname: rows} passing `keep`, {fullnames generated but not kept},
       {"failed": n, "crashed": [names], "source": what the generator was made from (make_generator's lf_source) or None
        when none could be made})."""
    from multiprocessing import get_context
    ctx = get_context("spawn")
    todo = sorted({c for c in classes if not (c[0] and _NO_TEXT_ASSEMBLIES.match(c[0]))},
                  key=lambda c: (c[0] is not None, c[0] or "", c[1]))     # module searches first, then stable order
    out, dropped, crashed, failed, restarts, source = {}, set(), [], 0, 0, None
    while todo and restarts <= max_restarts:
        rd, wr = ctx.Pipe(duplex=False)
        p = ctx.Process(target=_layouts_child, args=(data_dir, backend, todo, wr), daemon=True)
        p.start(); wr.close()
        current, seen, finished, first = None, set(), False, True
        try:
            while True:
                if not rd.poll(init_timeout if first else class_timeout):
                    break                                        # hung: treated like a crash below
                msg = rd.recv(); first = False
                if msg[0] == "gen": source = msg[1]
                elif msg[0] == "begin": current = msg[1]
                elif msg[0] == "rows":
                    seen.add(msg[1]); current = None
                    rows = msg[2] and (strip_ref_registry(msg[2]) or msg[2])     # read without the registry
                    if not rows: failed += 1
                    elif keep(rows): out.setdefault(msg[1], rows)
                    else: dropped.add(msg[1])
                else:
                    finished = True; break                       # "done" / "nogen"
        except (EOFError, OSError):
            pass                                                 # the child died mid-class
        if not finished and p.is_alive(): p.kill()               # hung
        p.join(timeout=30)
        if p.is_alive(): p.kill()
        if finished or current is None: break
        crashed.append(current); restarts += 1
        todo = [c for c in todo if c[1] not in seen and c[1] != current]
    return out, dropped - set(out), {"failed": failed, "crashed": crashed, "source": source}

class TypeTrees:
    """Generated type trees for one game, per script class: tries GEN_BACKENDS in order; each generator is built
    on first use. Use for ARBITRARY classes (diagnose, custom configs) — known loc classes are precomputed once."""
    def __init__(self, data_dir):
        self.data_dir, self.gens, self.rows = data_dir, {}, {}

    def available(self):
        return self._gen(GEN_BACKENDS[0]) is not None

    def _gen(self, backend):
        if backend not in self.gens:
            self.gens[backend] = make_generator(self.data_dir, backend)
        return self.gens[backend]

    def _rows(self, i, assembly, fullname):
        key = (i, assembly, fullname)
        if key not in self.rows:
            g = self._gen(GEN_BACKENDS[i])
            self.rows[key] = node_rows(g, assembly, fullname) if g else None
        return self.rows[key]

    def names_node(self, assembly, fullname):
        """(top-level field names, node) from the first backend that knows the class, or ([], None)."""
        for i in range(len(GEN_BACKENDS)):
            rows = self._rows(i, assembly, fullname)
            if rows:
                return [nm for lv, _, nm, _ in rows if lv == 1], node_from_rows(rows)
        return [], None

    def read(self, obj, assembly, fullname):
        """Typetree dict, retrying the other backend when a layout doesn't fit the object's bytes; or None."""
        for i in range(len(GEN_BACKENDS)):
            rows = self._rows(i, assembly, fullname)
            if not rows:
                continue
            try:
                return read_generated(obj, node_from_rows(rows))
            except Exception:
                continue
        return None

_PRIM_SIZE = {"bool": 1, "SInt8": 1, "UInt8": 1, "char": 1, "SInt16": 2, "UInt16": 2, "short": 2, "unsigned short": 2,
              "SInt32": 4, "UInt32": 4, "int": 4, "unsigned int": 4, "float": 4, "Type*": 4, "SInt64": 8, "UInt64": 8,
              "long long": 8, "unsigned long long": 8, "double": 8, "FileSize": 8}

def layout_fits(root, data, big_endian=False):
    """True when a GENERATED layout can read `data` without overrunning it: every string length and array count must
    fit the bytes left — checked by walking the layout like UnityPy's read_value, skipping instead of building values.
    A layout that doesn't match the object read a garbage count, and UnityPyBoost allocated it whole: a 236-byte
    AttackSensor in Nine Sols spiked a worker to 8.5 GB (and the extraction to 40 GB). Managed references → False."""
    n, order, pos = len(data), ("big" if big_endian else "little"), 0
    def count():
        nonlocal pos
        if pos + 4 > n: raise IndexError
        c = int.from_bytes(data[pos:pos + 4], order, signed=True); pos += 4
        if c < 0 or c > n - pos: raise IndexError
        return c
    def walk(node):
        nonlocal pos
        t, kids = node.m_Type, node.m_Children or []
        align = bool(node.m_MetaFlag & 0x4000)
        size = _PRIM_SIZE.get(t)
        if size is not None: pos += size
        elif t in ("string", "TypelessData"):
            c = count(); pos += c                                 # (not `pos += count()`: count() moves pos too)
            align = align or t == "string"
        elif t in ("ReferencedObject", "ManagedReferencesRegistry"): raise IndexError
        elif kids and kids[0].m_Type == "Array":
            arr = kids[0]
            if arr.m_MetaFlag & 0x4000: align = True
            c, sub = count(), arr.m_Children[1]
            esize = _PRIM_SIZE.get(sub.m_Type)
            if esize is not None: pos += c * esize
            elif c:
                start = pos; walk(sub)
                if pos > start:                                   # elements that take no bytes: one pass is all
                    for _ in range(c - 1):
                        walk(sub)
                        if pos > n: raise IndexError
        else:
            for k in kids: walk(k)
        if pos > n: raise IndexError
        if align: pos = (pos + 3) // 4 * 4
    try:
        walk(root)
        return pos <= n + 3                                       # trailing alignment may point past the end
    except (IndexError, AttributeError, RecursionError):
        return False

def tree_rows(node, level=0, out=None):
    """A TypeTreeNode tree as rows [(level, type, name, metaflag)] (node_from_rows' input)."""
    out = [] if out is None else out
    out.append((level, node.m_Type, node.m_Name, node.m_MetaFlag))
    for c in node.m_Children or []:
        tree_rows(c, level + 1, out)
    return out

def strip_ref_registry(rows):
    """Rows without the [SerializeReference] registry (a ManagedReferencesRegistry field, always serialized last), or
    None when there is none. UnityPy can't read a registry whose referenced types it doesn't know ("Failed to get ref
    type node") and then fails the WHOLE object — Planet of Lana's StringTables (English + an official Ukrainian)
    were unreadable for that. Nothing we read lives in the registry; read the result with check_read=False."""
    out, skip = [], None
    for r in rows:
        if skip is not None and r[0] > skip: continue
        skip = None
        if r[1] == "ManagedReferencesRegistry":
            skip = r[0]; continue
        out.append(r)
    return out if len(out) < len(rows) else None

def read_embedded(obj):
    """obj.read_typetree(), retried without the reference registry when that is what failed."""
    try:
        return obj.read_typetree()
    except Exception:
        rows = strip_ref_registry(tree_rows(obj.serialized_type.node))
        if rows is None: raise
        return obj.read_typetree(node_from_rows(rows), check_read=False)

def read_generated(obj, node):
    """obj.read_typetree through a GENERATED layout, refused (ValueError) when the layout doesn't fit the bytes."""
    if not layout_fits(node, obj.get_raw_data(), getattr(obj.reader, "endian", "<") == ">"):
        raise ValueError("generated layout does not fit the object")
    return obj.read_typetree(node, check_read=False)

class LayoutTable:
    """TypeTrees' interface over precomputed layouts {fullname: rows} (generate_layouts) — never starts a generator
    in this process, so a generator crash can't take it down."""
    def __init__(self, rows):
        self.rows, self.nodes = rows or {}, {}

    def available(self):
        return bool(self.rows)

    def _node(self, fullname):
        if fullname not in self.nodes:
            r = self.rows.get(fullname)
            self.nodes[fullname] = node_from_rows(r) if r else None
        return self.nodes[fullname]

    def names_node(self, assembly, fullname):
        node = self._node(fullname)
        return ([nm for lv, _, nm, _ in self.rows[fullname] if lv == 1], node) if node else ([], None)

    def read(self, obj, assembly, fullname):
        node = self._node(fullname)
        if node is None: return None
        try: return read_generated(obj, node)
        except Exception: return None

def mb_names_nodes(obj, trees):
    """(top_field_names, node, script) for a MonoBehaviour. node is None for an embedded type tree (use
    obj.read_typetree()); else a generated root (obj.read_typetree(node, check_read=False)). trees may be None."""
    names = field_names(obj)
    if names:
        return names, None, None
    sc = script_class(obj) if trees is not None else None
    if not sc:
        return [], None, None
    names, node = trees.names_node(*sc)
    return names, node, sc
