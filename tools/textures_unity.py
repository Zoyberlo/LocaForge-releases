#!/usr/bin/env python3
# Stage E (textures with text, Unity): the game's Texture2D list, the candidates' pictures for the gallery.
# Usage:
#   python textures_unity.py scan "<_Data dir>" <out_dir> [--max N]
#       every Texture2D of the game's asset files and UnityFS bundles (StreamingAssets too — texture_units; one unit at a
#       time, a bundle read in place and a picture's bytes read by range: RAM ≈ one serialized file + one picture) →
#       the candidates (a name, a sane size, a UI-like name or no mipmaps, not a normal map / lightmap / font atlas),
#       the best N (default 1000) drawn: out_dir/thumbs/<id>.png (≤ 192 px) and out_dir/ocr/<id>.png (flattened on a
#       contrasting background, scaled for Windows' text recognition — src/textures/scan.mjs reads them, then removes).
#   python textures_unity.py export "<_Data dir>" <out_dir> <ids.json>
#       ids.json = [{id, src: {file, inner}, pathId}] → out_dir/orig/<id>.png, the full picture as the game has it.
# stdout = the framed protocol only (PROGRESS <done> <total>, RESULT {json}); logs go to stderr.
import sys, os, re, json, gc, hashlib, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # find sibling unity_common.py
from unity_common import (asset_files, unity_fs_layout, load_unit, unit_name, emit_result, isolate_native_stdout,
                          _BUNDLES, _INNER_SKIP)

def log(m): sys.stderr.write("[textures] " + m + "\n")

# A texture's name in words: "UI_MainMenu_TitleLogo" → ui, main, menu, title, logo
_TOKEN = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+")
def name_tokens(name):
    return [t.lower() for t in _TOKEN.findall(str(name or ""))]

# Words that say "a picture of the interface or with words on it"
UI_HINTS = {"ui", "gui", "hud", "logo", "logos", "title", "titles", "menu", "menus", "button", "buttons", "btn", "sign",
            "signs", "signboard", "banner", "label", "labels", "text", "texts", "txt", "tutorial", "tutorials", "tip", "tips",
            "credits", "credit", "header", "caption", "popup", "dialog", "dialogue", "panel", "press", "start", "loading",
            "splash", "intro", "gameover", "victory", "defeat", "poster", "board", "book", "letter", "note", "paper",
            "controls", "prompt", "keyboard", "gamepad", "word", "words", "chapter", "mission", "quest", "map", "pause",
            "options", "settings", "subtitle", "newspaper", "screen", "achievement", "tooltip", "hint", "warning"}
# Words of pictures that never carry text: material maps, lighting — whatever else the name says
TECH = {"normal", "normals", "nrm", "norm", "lightmap", "shadowmask", "occlusion", "rough", "roughness", "metal",
        "metallic", "metalness", "specular", "gloss", "glossiness", "height", "heightmap", "displacement", "emission",
        "emissive", "noise", "cubemap", "reflection", "probe", "skybox", "ramp", "lut", "splat", "splatmap", "flowmap",
        "bump", "smoothness", "caustic", "caustics"}
# …and of pictures that rarely do — unless the name also says interface ("StoneSign")
NATURE = {"terrain", "grass", "dirt", "detail", "albedo", "diffuse", "basecolor", "cloud", "clouds", "water", "foam",
          "fog", "smoke", "fire", "spark", "sparks", "particle", "particles", "flare", "lensflare", "dust", "rock",
          "rocks", "wood", "stone", "bark", "leaf", "leaves", "tree", "trees", "skin", "hair", "eye", "eyes", "face", "body"}
NO_TEXT_LAST = {"n", "nm", "mr", "orm", "ms", "ao", "mra", "rma", "mask", "h", "e", "s", "r", "m", "d", "bc", "c"}
FONT = {"sdf", "font", "fonts", "glyph", "glyphs", "ascii"}

MIN_SIDE, MAX_SIDE = 16, 8192

def classify(name, w, h, mips, fmt=""):
    """→ (kind, ui): kind = "candidate" | "noname" | "font" | "notext" | "small" | "big"; ui = the name says interface.
    XUnity keys a texture by its name: one without a name can't be replaced at all."""
    if not name: return "noname", False
    toks = name_tokens(name)
    ui = any(t in UI_HINTS for t in toks)
    if any(t in FONT for t in toks) or (fmt == "Alpha8" and "atlas" in toks):
        return "font", ui                                              # a raster / SDF font atlas — stage C's work
    if min(w, h) < MIN_SIDE: return "small", ui
    if max(w, h) > MAX_SIDE: return "big", ui
    if any(t in TECH for t in toks): return "notext", ui
    if not ui and (any(t in NATURE for t in toks) or ("_" in name and toks and toks[-1] in NO_TEXT_LAST)):
        return "notext", ui
    if ui or (mips or 1) <= 1: return "candidate", ui                  # interface pictures have no mipmaps
    return "notext", ui

def priority(t):
    """The order the candidates are drawn in: a UI-like name first, then no mipmaps, then the bigger picture."""
    return (0 if t["ui"] else 1, 0 if (t.get("mips") or 1) <= 1 else 1, -(t["w"] * t["h"]))

def tex_id(src, path_id):
    return hashlib.sha1(f"{src['file']}|{src.get('inner') or ''}|{path_id}".encode("utf-8")).hexdigest()[:12]

def thumb_image(img, side=192):
    from PIL import Image
    im = img.convert("RGBA")
    im.thumbnail((side, side), Image.LANCZOS)
    return im

def ocr_image(img):
    """The picture for text recognition: its transparency flattened on a background that contrasts with what is drawn
    (light letters on black, dark ones on white — Windows reads premultiplied alpha, so dark text on transparent would
    vanish), small pictures enlarged (the recognizer wants letters ≥ ~10 px), huge ones reduced. None = all transparent."""
    from PIL import Image, ImageStat
    im = img.convert("RGBA")
    alpha = im.getchannel("A")
    mask = alpha.point(lambda v: 255 if v > 127 else 0)
    if mask.getbbox() is None: return None
    rgb = im.convert("RGB")
    mean = ImageStat.Stat(rgb.convert("L"), mask).mean[0]
    base = Image.new("RGB", im.size, (0, 0, 0) if mean > 127 else (255, 255, 255))
    base.paste(rgb, mask=alpha)
    side = max(im.size)
    f = min(4.0, 640 / side) if side < 640 else (2400 / side if side > 2400 else 1.0)
    if f != 1.0:
        base = base.resize((max(1, round(im.size[0] * f)), max(1, round(im.size[1] * f))), Image.LANCZOS)
    return base.convert("L")              # grey: a third of the file (a 4096 atlas → ~2 MB, not ~9), the same reading

def tex_format(tex):
    f = getattr(tex, "m_TextureFormat", None)
    try:
        from UnityPy.enums import TextureFormat
        return TextureFormat(int(f)).name
    except Exception:
        return str(f) if f is not None else ""

def tex_mips(tex):
    m = getattr(tex, "m_MipCount", None)
    if isinstance(m, int): return m
    return 2 if getattr(tex, "m_MipMap", False) else 1

def pptr_path_id(p):
    for k in ("path_id", "m_PathID"):
        v = getattr(p, k, None)
        if isinstance(v, int): return v
    return None

def list_objects(objects, src):
    """One unit's Texture2D rows + how many of its Sprites point at each (an atlas). Pure over UnityPy-like objects
    (`.type.name`, `.path_id`, `.read()`) — the tests pass stand-ins."""
    rows, sprites = [], collections.Counter()
    for obj in objects:
        tn = obj.type.name
        if tn == "Sprite":
            try:
                spr = obj.read()
                rd = getattr(spr, "m_RD", None)
                pid = pptr_path_id(getattr(rd, "texture", None)) if rd is not None else None
                if pid: sprites[pid] += 1
            except Exception: pass
            continue
        if tn != "Texture2D": continue
        try:
            tex = obj.read()
            name = getattr(tex, "m_Name", "") or ""
            w, h = int(getattr(tex, "m_Width", 0) or 0), int(getattr(tex, "m_Height", 0) or 0)
            mips = tex_mips(tex)
            fmt = tex_format(tex)
            kind, ui = classify(name, w, h, mips, fmt)
            rows.append({"id": tex_id(src, obj.path_id), "name": name, "w": w, "h": h, "format": fmt,
                         "mips": mips, "kind": kind, "ui": ui, "src": src, "pathId": obj.path_id})
        except Exception as e:
            log(f"{src['file']}: a Texture2D unreadable: {type(e).__name__}: {str(e)[:120]}")
    for r in rows: r["sprites"] = sprites.get(r["pathId"], 0)
    return rows

def unit_src(unit, data_dir):
    if isinstance(unit, str):
        return {"file": os.path.relpath(unit, data_dir).replace(os.sep, "/"), "inner": None}
    return {"file": os.path.relpath(unit[0], data_dir).replace(os.sep, "/"), "inner": unit[1]}

def src_unit(src, data_dir):
    f = os.path.join(data_dir, *src["file"].split("/"))
    return (f, src["inner"], 0) if src.get("inner") else f

def is_unityfs(path):
    try:
        with open(path, "rb") as f: return f.read(8) == b"UnityFS\0"
    except OSError: return False

WHOLE_MAX = 512 * 1024**2          # a bundle that can't be read in place is loaded whole only up to this size

def texture_units(data_dir):
    """The units a texture scan reads: loose asset files as they are; every UnityFS bundle — Addressables, anything in
    StreamingAssets (Cuphead keeps 4.9 GB of sprite atlases in StreamingAssets/AssetBundles), data.unity3d — read in
    place, one unit per serialized inner file (its .resS is never loaded whole: a picture's bytes are read by range)."""
    files, seen = asset_files(data_dir), set()
    sa = os.path.join(data_dir, "StreamingAssets")
    for root, _dirs, names in os.walk(sa):
        for n in sorted(names): files.append(os.path.join(root, n))
    units = []
    for f in files:
        key = os.path.normcase(os.path.abspath(f))
        if key in seen or not os.path.isfile(f): continue
        seen.add(key)
        if not is_unityfs(f):
            if not f.startswith(sa): units.append(f)                 # a loose .assets / level file
            continue
        lay = unity_fs_layout(f)
        if lay is None:
            if os.path.getsize(f) <= WHOLE_MAX: units.append(f)
            else: log(f"skipped {os.path.basename(f)}: it can't be read in place")
            continue
        units += [(f, name, size) for _off, size, _fl, name in lay["nodes"] if not _INNER_SKIP.search(name)]
    return units

def close_bundle(unit):
    """Done with a bundle read in place: its handle closed (Cuphead has 421 of them)."""
    if not isinstance(unit, str):
        b = _BUNDLES.pop(unit[0], None)
        if b: b.close()

def stream_bytes(tex, unit):
    """A picture kept in its bundle's .resS: just its bytes, read by range from the bundle (never the whole .resS).
    None = the picture is inside the object (or the unit is a loose file — UnityPy reads its .resS itself)."""
    sd = getattr(tex, "m_StreamData", None)
    if isinstance(unit, str) or not sd or not getattr(sd, "size", 0): return None
    b = _BUNDLES.get(unit[0])
    node = b.node(str(sd.path).split("/")[-1]) if b else None
    if not node: raise FileNotFoundError(str(sd.path))
    return bytes(b.read(node[0] + int(sd.offset), int(sd.size)))

def texture_objects(env, wanted):
    """The Texture2D objects of `env` whose path id is in `wanted`."""
    for obj in env.objects:
        if obj.path_id in wanted and obj.type.name == "Texture2D": yield obj

def draw(env, todo, out_dir, unit=None, write_thumb=True, write_ocr=True, write_orig=False):
    """Decode the pictures of `todo` (path id → row) from `env` and write them. → {id: error} for the failed ones."""
    failed = {}
    for obj in texture_objects(env, todo):
        row = todo[obj.path_id]
        try:
            t = obj.read()
            data = stream_bytes(t, unit)
            if data is not None: t.image_data = data
            img = t.image
            if write_orig:
                p = os.path.join(out_dir, "orig", row["id"] + ".png")
                os.makedirs(os.path.dirname(p), exist_ok=True)
                img.save(p + ".tmp", "PNG"); os.replace(p + ".tmp", p)
            if write_thumb:
                p = os.path.join(out_dir, "thumbs", row["id"] + ".png")
                os.makedirs(os.path.dirname(p), exist_ok=True)
                thumb_image(img).save(p, "PNG")
            if write_ocr:
                o = ocr_image(img)
                if o is not None:
                    p = os.path.join(out_dir, "ocr", row["id"] + ".png")
                    os.makedirs(os.path.dirname(p), exist_ok=True)
                    o.save(p, "PNG")
            del img
        except Exception as e:
            failed[row["id"]] = f"{type(e).__name__}: {str(e)[:160]}"
    for pid, row in todo.items():
        if row["id"] not in failed and write_orig and not os.path.exists(os.path.join(out_dir, "orig", row["id"] + ".png")):
            failed[row["id"]] = "not found"
    return failed

def each_unit(units, data_dir, fn):
    """fn(unit, env) for every unit, one at a time; a bundle's handle closed once its last unit is done."""
    for i, unit in enumerate(units):
        env = None
        try:
            env = load_unit(unit, data_dir)
            fn(unit, env)
        except Exception as e:
            fn(unit, e)
        env = None; gc.collect()
        nxt = units[i + 1] if i + 1 < len(units) else None
        if not isinstance(unit, str) and (nxt is None or isinstance(nxt, str) or nxt[0] != unit[0]): close_bundle(unit)
        yield i

def scan(data_dir, out_dir, max_n):
    units = texture_units(data_dir)
    files = len({u if isinstance(u, str) else u[0] for u in units})
    total = len(units)
    print(f"PROGRESS 0 {total * 2}", flush=True)
    rows = []
    def listed(unit, env):                                           # pass 1: list every Texture2D
        if isinstance(env, Exception): log(f"skipped {unit_name(unit)}: {type(env).__name__}: {str(env)[:160]}")
        else: rows.extend(list_objects(env.objects, unit_src(unit, data_dir)))
    for i in each_unit(units, data_dir, listed):
        if i % 5 == 4 or i + 1 == total: print(f"PROGRESS {i + 1} {total * 2}", flush=True)
    names = collections.Counter(r["name"] for r in rows if r["name"])
    kinds = collections.Counter(r["kind"] for r in rows)
    cands = sorted((r for r in rows if r["kind"] == "candidate"), key=priority)
    drawn, capped = cands[:max_n], max(0, len(cands) - max_n)
    for r in drawn: r["dupes"] = names[r["name"]] - 1                 # other textures with this name: XUnity replaces all
    by_unit = collections.defaultdict(dict)
    for r in drawn: by_unit[(r["src"]["file"], r["src"].get("inner"))][r["pathId"]] = r
    failed = {}
    skey = lambda u: (unit_src(u, data_dir)["file"], unit_src(u, data_dir)["inner"])
    order = [u for u in units if skey(u) in by_unit]
    def drawn_in(unit, env):                                         # pass 2: draw the candidates, file by file
        todo = by_unit[skey(unit)]
        if isinstance(env, Exception):
            for r in todo.values(): failed[r["id"]] = f"{type(env).__name__}: {str(env)[:160]}"
        else: failed.update(draw(env, todo, out_dir, unit))
    for j in each_unit(order, data_dir, drawn_in):
        print(f"PROGRESS {total + round((j + 1) * total / max(1, len(order)))} {total * 2}", flush=True)
    for r in drawn:
        if r["id"] in failed: r["error"] = failed[r["id"]]
        r.pop("kind", None)
        r["pathId"] = str(r["pathId"])        # a bundle's path ids are 64-bit: a JS number would round them (export → int)
    print(f"PROGRESS {total * 2} {total * 2}", flush=True)
    log(f"{len(rows)} textures in {files} files ({total} units), {len(cands)} candidates, {len(drawn) - len(failed)} drawn")
    return {"textures": len(rows), "files": files, "kinds": dict(kinds), "capped": capped, "candidates": drawn}

def export(data_dir, out_dir, ids_file):
    with open(ids_file, encoding="utf-8") as f: want = json.load(f)
    groups = collections.defaultdict(dict)
    for w in want: groups[(w["src"]["file"], w["src"].get("inner"))][int(w["pathId"])] = w
    failed, units = {}, [src_unit({"file": f, "inner": i}, data_dir) for f, i in groups]
    print(f"PROGRESS 0 {len(units)}", flush=True)
    def exported(unit, env):
        todo = groups[(unit_src(unit, data_dir)["file"], unit_src(unit, data_dir)["inner"])]
        if isinstance(env, Exception):
            for r in todo.values(): failed[r["id"]] = f"{type(env).__name__}: {str(env)[:160]}"
        else: failed.update(draw(env, todo, out_dir, unit, write_thumb=False, write_ocr=False, write_orig=True))
    for i in each_unit(units, data_dir, exported): print(f"PROGRESS {i + 1} {len(units)}", flush=True)
    return {"exported": [w["id"] for w in want if w["id"] not in failed], "failed": [{"id": k, "error": v} for k, v in failed.items()]}

def same(a_dir, b_dir, ids_file):
    """Which pictures of two folders are the same by their PIXELS (a game update's recheck: another Pillow can write the
    same picture with other bytes). A pair that won't open counts as changed."""
    from PIL import Image
    with open(ids_file, encoding="utf-8") as f: ids = json.load(f)
    out = {"same": [], "differ": []}
    for i in ids:
        try:
            with Image.open(os.path.join(a_dir, i + ".png")) as a, Image.open(os.path.join(b_dir, i + ".png")) as b:
                eq = a.size == b.size and a.convert("RGBA").tobytes() == b.convert("RGBA").tobytes()
        except Exception as e:
            log(f"compare {i}: {type(e).__name__}: {str(e)[:160]}"); eq = False
        out["same" if eq else "differ"].append(i)
    return out

def main():
    isolate_native_stdout()                                          # a native decoder's print never reaches the protocol
    mode, data_dir, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(out_dir, exist_ok=True)
    if mode == "scan":
        n = int(sys.argv[sys.argv.index("--max") + 1]) if "--max" in sys.argv else 1000
        emit_result(scan(data_dir, out_dir, n))
    elif mode == "export":
        emit_result(export(data_dir, out_dir, sys.argv[4]))
    elif mode == "same":                                             # same <orig dir> <fresh dir> <ids.json>
        emit_result(same(data_dir, out_dir, sys.argv[4]))
    else:
        emit_result({"error": f"unknown mode {mode}"})

if __name__ == "__main__":
    try: main()
    except Exception as e:
        import traceback
        sys.stderr.write(traceback.format_exc())
        emit_result({"error": str(e)})
