#!/usr/bin/env python3
# The game's fonts (Unity): every Font asset that carries its TrueType / OpenType file (m_FontData) — the fonts a
# TextMesh Pro atlas was made from, and the dynamic fonts UI Text draws with. For the Fonts tab (src/fonts/game.mjs):
# which Ukrainian letters each lacks (read in Node by src/fonts/sfnt.mjs) and a live preview in the page.
# Usage:
#   python fonts_unity.py scan "<_Data dir>" <out_dir>
#       → out_dir/<sha1-16>.font (each font once, by its bytes) + RESULT {fonts: [{name, file, size, sha1, src}], units}
# The files are the game's own: they stay on this PC (the project's cache, never a package or a copy of the project).
# stdout = the framed protocol only (PROGRESS <done> <total>, RESULT {json}); logs go to stderr.
import sys, os, hashlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # find sibling unity_common.py / textures_unity.py
from unity_common import emit_result, isolate_native_stdout, unit_name
from textures_unity import texture_units, each_unit

def log(m): sys.stderr.write("[fonts] " + m + "\n")

SFNT = (b"\x00\x01\x00\x00", b"OTTO", b"true", b"ttcf")             # TrueType, CFF OpenType, Apple TrueType, a collection

def font_bytes(data):
    """A Font object's file: m_FontData as bytes, or None (a font without its file — an OS font by name only)."""
    raw = getattr(data, "m_FontData", None)
    if not raw: return None
    b = bytes(raw) if not isinstance(raw, (bytes, bytearray)) else bytes(raw)
    return b if len(b) >= 12 and b[:4] in SFNT else None

def scan(data_dir, out_dir):
    units = texture_units(data_dir)
    total = len(units)
    print(f"PROGRESS 0 {total}", flush=True)
    fonts, seen = [], set()
    def look(unit, env):
        if isinstance(env, Exception):
            log(f"skipped {unit_name(unit)}: {type(env).__name__}: {str(env)[:160]}"); return
        for obj in env.objects:
            if obj.type.name != "Font": continue
            try:
                d = obj.read()
                b = font_bytes(d)
                if b is None: continue
                h = hashlib.sha1(b).hexdigest()[:16]
                if h in seen: continue
                seen.add(h)
                p = os.path.join(out_dir, h + ".font")
                if not os.path.exists(p):
                    with open(p + ".tmp", "wb") as f: f.write(b)
                    os.replace(p + ".tmp", p)
                fonts.append({"name": str(getattr(d, "m_Name", "") or getattr(d, "name", "") or ""), "file": h + ".font",
                              "size": len(b), "sha1": h, "src": unit_name(unit)})
            except Exception as e:
                log(f"a Font in {unit_name(unit)}: {type(e).__name__}: {str(e)[:160]}")
    for i in each_unit(units, data_dir, look):
        if i % 5 == 4 or i + 1 == total: print(f"PROGRESS {i + 1} {total}", flush=True)
    return {"fonts": fonts, "units": total}

def main():
    isolate_native_stdout()
    mode, data_dir, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(out_dir, exist_ok=True)
    if mode == "scan": emit_result(scan(data_dir, out_dir))
    else: emit_result({"error": f"unknown mode {mode}"})

if __name__ == "__main__":
    try: main()
    except Exception as e:
        import traceback
        sys.stderr.write(traceback.format_exc())
        emit_result({"error": str(e)})
