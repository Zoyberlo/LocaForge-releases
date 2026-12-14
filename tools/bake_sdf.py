"""Bake the separate locale's Ukrainian letters from a free (OFL) font into a TextMesh Pro 1.x signed-distance atlas:
LocaForge's own ".lffont" text file, which the plugin (tools/localeplugin/LocaForgeLocale.cs, Team Cherry's fonts) turns
into a TMProOld font asset at run time. Offline, by a developer; Python + Pillow, nothing else.

    python -P tools/bake_sdf.py tools/localeplugin/fonts/sources.json <folder with the source fonts> [<out folder>]
        bakes every entry of sources.json (each source font is checked against its pinned SHA-256 first)
    python -P tools/bake_sdf.py --measure <font file>
        prints a font's capHeight / xHeight / capStem / lowStem per em (sources.json's "match" numbers - measured once on
        the game's own fonts on the developer's PC: only these four numbers are kept, never a pixel of the game's)

The encoding was measured on the game's own atlases (Hollow Knight: Silksong, 2026-12-11; .agent/context/decisions.md ->
"The separate locale: Team Cherry's fonts"):
  - a glyph's metrics are its ink box at the atlas's point size (FreeType's pixels per em): width / height, xOffset =
    the left bearing, yOffset = the top above the baseline, xAdvance; its rect (x, y) counts y from the atlas's TOP;
  - a texel holds 0.5 - d / (2 * GS) (d = the distance to the outline in texels, > 0 outside; GS = padding + 1, the
    material's _GradientScale), clamped to 0..1.
Each letter is sized to the game font it stands next to (an upper-case one by the cap height, a lower-case one by the
x-height) and made as heavy as it (its stem grown or thinned by half the difference on each side - the distance field
shifted, its range kept whole). The plugin runs the same algorithm (class Sdf) on the game's own font for the letters
that must not ship; test/tc-fonts.test.mjs holds the two to the same bytes. stdout: only the result, framed as every
tool's (@@LF_RESULT@@{json}@@LF_END@@); logs: stderr."""
import base64
import hashlib
import json
import math
import os
import sys

FORMAT = "LocaForge.Font"
VERSION = "1"
INSIDE = 128            # a hi-res pixel with coverage >= 128 (of 255) is inside the glyph
LEVEL = 127.5           # the outline: where the coverage crosses this, interpolated between two pixel centres


RESULT_BEGIN = "@@LF_RESULT@@"
RESULT_END = "@@LF_END@@"


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def emit_result(obj):
    """The result on stdout, framed as tools/unity_common.py frames it (stray output can't be mistaken for it)."""
    sys.stdout.write("\n" + RESULT_BEGIN + json.dumps(obj) + RESULT_END + "\n")
    sys.stdout.flush()


# ---- the signed distance field (the plugin's Sdf class is the same algorithm, line for line) ----

def ink_box(cov, w, h):
    """The ink box of a coverage bitmap (bytes, w * h, rows top-down): [x0, y0, x1, y1], end exclusive; None if empty."""
    x0, y0, x1, y1 = w, h, -1, -1
    for y in range(h):
        r = y * w
        for x in range(w):
            if cov[r + x] >= INSIDE:
                if x < x0: x0 = x
                if x > x1: x1 = x
                if y < y0: y0 = y
                y1 = y
    return None if x1 < 0 else [x0, y0, x1 + 1, y1 + 1]


def outline_points(cov, w, h):
    """Points on the outline (hi-res pixel units, pixel centres at +0.5): one per pair of 4-neighbours on either side of
    INSIDE, placed where the coverage crosses LEVEL. The bitmap's border is outside (render with room around the ink)."""
    pts = []
    for y in range(h):
        r = y * w
        for x in range(w):
            a = cov[r + x]
            ain = a >= INSIDE
            if x + 1 < w:
                b = cov[r + x + 1]
                if (b >= INSIDE) != ain:
                    pts.append((x + 0.5 + (LEVEL - a) / (b - a), y + 0.5))
            if y + 1 < h:
                b = cov[r + w + x]
                if (b >= INSIDE) != ain:
                    pts.append((x + 0.5, y + 0.5 + (LEVEL - a) / (b - a)))
    return pts


def sdf_tile(cov, w, h, ss, gs, margin, grow, ink):
    """The glyph's tile -> (bytes, tw, th). ss = hi-res pixels per texel, gs = the gradient scale (padding + 1), margin =
    empty texels around the ink, grow = hi-res pixels added to each side of the outline (< 0 thins it). The tile covers
    the grown ink box + the margin; each texel the encoded signed distance at its centre."""
    ix0, iy0, ix1, iy1 = ink
    tw = int(math.ceil((ix1 - ix0 + 2 * grow) / ss - 1e-9)) + 2 * margin
    th = int(math.ceil((iy1 - iy0 + 2 * grow) / ss - 1e-9)) + 2 * margin
    reach = gs * ss + abs(grow)                          # beyond this every value is clamped: no point needs a look
    buckets = {}
    for p in outline_points(cov, w, h):
        k = (int(math.floor(p[0] / reach)), int(math.floor(p[1] / reach)))
        buckets.setdefault(k, []).append(p)
    lim = reach * reach
    out = bytearray(tw * th)
    for ty in range(th):
        hy = (iy0 - grow) + (ty - margin + 0.5) * ss
        for tx in range(tw):
            hx = (ix0 - grow) + (tx - margin + 0.5) * ss
            px, py = int(math.floor(hx)), int(math.floor(hy))
            inside = 0 <= px < w and 0 <= py < h and cov[py * w + px] >= INSIDE
            bx, by = int(math.floor(hx / reach)), int(math.floor(hy / reach))
            best = lim
            for cy in (by - 1, by, by + 1):
                for cx in (bx - 1, bx, bx + 1):
                    for (qx, qy) in buckets.get((cx, cy), ()):
                        d = (qx - hx) * (qx - hx) + (qy - hy) * (qy - hy)
                        if d < best: best = d
            d = math.sqrt(best) / ss
            s = (-d if inside else d) - grow / ss
            v = 0.5 - s / (2 * gs)
            v = 0.0 if v < 0 else 1.0 if v > 1 else v
            out[ty * tw + tx] = int(math.floor(v * 255 + 0.5))
    return bytes(out), tw, th


# ---- one glyph from a font file (Pillow / FreeType) ----

def render(font_path, ch, size, room):
    """The glyph's coverage at `size` pixels per em, `room` empty pixels around its ink: (bytes, w, h, ox, oy, advance) -
    (ox, oy) = the pen origin on the baseline in the bitmap, advance in pixels."""
    from PIL import Image, ImageDraw, ImageFont
    font = ImageFont.truetype(font_path, size)
    l, t, r, b = font.getbbox(ch, anchor="ls")
    w, h = (r - l) + 2 * room, (b - t) + 2 * room
    ox, oy = room - l, room - t
    im = Image.new("L", (w, h), 0)
    ImageDraw.Draw(im).text((ox, oy), ch, font=font, fill=255, anchor="ls")
    return im.tobytes(), w, h, ox, oy, font.getlength(ch)


def measure(font_path, size=1000):
    """capHeight / xHeight (the tops of "H" and "x" above the baseline) and capStem / lowStem (the vertical stem of the
    Cyrillic "Г" / "г": the median width of the first ink run from the left over the middle third of the letter), per em."""
    cov, w, h, ox, oy, _ = render(font_path, "H", size, 4)
    cap = (oy - ink_box(cov, w, h)[1]) / size
    cov, w, h, ox, oy, _ = render(font_path, "x", size, 4)
    xh = (oy - ink_box(cov, w, h)[1]) / size
    return {"capHeight": round(cap, 4), "xHeight": round(xh, 4),
            "capStem": round(stem(font_path, chr(0x413), size), 4), "lowStem": round(stem(font_path, chr(0x433), size), 4)}


def stem(font_path, ch, size):
    cov, w, h, ox, oy, _ = render(font_path, ch, size, 4)
    x0, y0, x1, y1 = ink_box(cov, w, h)
    runs = []
    for y in range(y0 + (y1 - y0) // 3, y0 + 2 * (y1 - y0) // 3):
        x = x0
        while x < x1 and cov[y * w + x] < INSIDE: x += 1
        s = x
        while x < x1 and cov[y * w + x] >= INSIDE: x += 1
        runs.append(x - s)
    runs.sort()
    return runs[len(runs) // 2] / size


def bake_glyph(font_path, ch, point_size, scale, ss, padding, margin, grow_em):
    """One letter at point_size * scale pixels per em, supersampled ss times; grow_em = its outline moved out (per em of
    the point size) on each side."""
    gs = padding + 1
    grow = grow_em * point_size * ss
    room = margin * ss + int(math.ceil(abs(grow))) + ss + 2
    cov, w, h, ox, oy, adv = render(font_path, ch, point_size * scale * ss, room)
    ink = ink_box(cov, w, h)
    if ink is None:
        raise ValueError("no ink for U+%04X in %s" % (ord(ch), font_path))
    tile, tw, th = sdf_tile(cov, w, h, ss, gs, margin, grow, ink)
    return {"id": ord(ch), "tile": tile, "tw": tw, "th": th, "margin": margin,
            "width": (ink[2] - ink[0] + 2 * grow) / ss, "height": (ink[3] - ink[1] + 2 * grow) / ss,
            "xOffset": (ink[0] - grow - ox) / ss, "yOffset": (oy - ink[1] + grow) / ss, "xAdvance": (adv + 2 * grow) / ss}


# ---- the atlas and the file ----

def pack(glyphs, width):
    """Shelf packing in the given order: each tile at (tx, ty) from the top-left -> the atlas height (a multiple of 4)."""
    x = y = row = 0
    for g in glyphs:
        if g["tw"] > width:
            raise ValueError("a tile wider than the atlas")
        if x + g["tw"] > width:
            x, y, row = 0, y + row, 0
        g["tx"], g["ty"] = x, y
        x += g["tw"]
        row = max(row, g["th"])
    return (y + row + 3) // 4 * 4


def atlas_pixels(glyphs, width, height):
    px = bytearray(width * height)
    for g in glyphs:
        for r in range(g["th"]):
            at = (g["ty"] + r) * width + g["tx"]
            px[at:at + g["tw"]] = g["tile"][r * g["tw"]:(r + 1) * g["tw"]]
    return bytes(px)


def rle(data):
    """Runs of 0 and of 255 as (byte, count 1..255); any other byte is itself (LfFont.Unrle in the plugin)."""
    out = bytearray()
    i, n = 0, len(data)
    while i < n:
        v = data[i]
        if v in (0, 255):
            j = i
            while j < n and data[j] == v and j - i < 255:
                j += 1
            out += bytes((v, j - i))
            i = j
        else:
            out.append(v)
            i += 1
    return bytes(out)


def unrle(data):
    out = bytearray()
    i = 0
    while i < len(data):
        v = data[i]
        if v in (0, 255):
            out += bytes((v,)) * data[i + 1]
            i += 2
        else:
            out.append(v)
            i += 1
    return bytes(out)


def num(v):
    s = ("%.4f" % v).rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def lffont_text(name, source, sha256, point_size, padding, width, height, glyphs, pixels):
    """The .lffont file (the plugin's LfFont.Parse): UTF-8, tab-separated, LF; the pixels (rows top-down) run-length
    coded and base64'd; "count" last - a file cut short is refused."""
    lines = ["%s\t%s" % (FORMAT, VERSION), "name\t" + name, "source\t%s\t%s" % (source, sha256),
             "pointSize\t" + num(point_size), "padding\t%d" % padding, "atlas\t%d\t%d" % (width, height)]
    for g in glyphs:
        lines.append("\t".join(["G", str(g["id"]), str(g["tx"] + g["margin"]), str(g["ty"] + g["margin"]),
                                num(g["width"]), num(g["height"]), num(g["xOffset"]), num(g["yOffset"]), num(g["xAdvance"])]))
    lines.append("pixels\t" + base64.b64encode(rle(pixels)).decode("ascii"))
    lines.append("count\t%d" % len(glyphs))
    return "\n".join(lines) + "\n"


def parse_lffont(text):
    """A .lffont file read back the way the plugin reads it -> dict; raises ValueError."""
    rows = [l for l in text.replace("\r\n", "\n").split("\n") if l]      # a CRLF checkout (core.autocrlf) reads as LF
    if not rows or rows[0].split("\t")[:2] != [FORMAT, VERSION]:
        raise ValueError("not a LocaForge font file (version 1)")
    f = {"glyphs": []}
    count = -1
    for l in rows[1:]:
        c = l.split("\t")
        if c[0] == "G":
            f["glyphs"].append({"id": int(c[1]), "x": int(c[2]), "y": int(c[3]), "width": float(c[4]), "height": float(c[5]),
                                "xOffset": float(c[6]), "yOffset": float(c[7]), "xAdvance": float(c[8])})
        elif c[0] == "atlas": f["width"], f["height"] = int(c[1]), int(c[2])
        elif c[0] == "pointSize": f["pointSize"] = float(c[1])
        elif c[0] == "padding": f["padding"] = int(c[1])
        elif c[0] == "name": f["name"] = c[1]
        elif c[0] == "source": f["source"], f["sha256"] = c[1], c[2]
        elif c[0] == "pixels": f["pixels"] = unrle(base64.b64decode(c[1]))
        elif c[0] == "count": count = int(c[1])
    if count != len(f["glyphs"]):
        raise ValueError("incomplete: %d glyphs, %d expected" % (len(f["glyphs"]), count))
    if len(f.get("pixels", b"")) != f.get("width", 0) * f.get("height", 0):
        raise ValueError("the pixels are not the atlas's size")
    return f


def sha256_of(path):
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def bake(entry, font_dir, ss=6, margin=16, width=512):
    """One sources.json entry -> the .lffont text. A letter's scale: the game font's cap height (upper case) or x-height
    (lower case) over the source's; its growth: half the game font's stem minus the scaled source stem, per side."""
    path = os.path.join(font_dir, entry["font"])
    digest = sha256_of(path)
    if digest != entry["sha256"]:
        raise ValueError("%s is not the pinned file (sha256 %s, pinned %s)" % (entry["font"], digest, entry["sha256"]))
    src, game = measure(path), entry["match"]
    up, low = game["capHeight"] / src["capHeight"], game["xHeight"] / src["xHeight"]
    grow_up = (game["capStem"] - src["capStem"] * up) / 2 if entry.get("weight", True) else 0.0
    grow_low = (game["lowStem"] - src["lowStem"] * low) / 2 if entry.get("weight", True) else 0.0
    log("%s: %s scaled x%.3f (upper) x%.3f (lower), grown %.4f / %.4f em a side" % (entry["out"], entry["font"], up, low, grow_up, grow_low))
    glyphs = []
    for ch in entry["chars"]:
        upper = ch.isupper()
        g = bake_glyph(path, ch, entry["pointSize"], up if upper else low, ss, entry["padding"], margin, grow_up if upper else grow_low)
        glyphs.append(g)
        log("  U+%04X  %dx%d texels" % (ord(ch), g["tw"], g["th"]))
    height = pack(glyphs, width)
    return lffont_text(entry["name"], entry["font"], digest, entry["pointSize"], entry["padding"], width, height, glyphs,
                       atlas_pixels(glyphs, width, height))


def main(argv):
    if len(argv) == 3 and argv[1] == "--measure":
        emit_result(measure(argv[2]))
        return 0
    if len(argv) < 3:
        log(__doc__)
        return 2
    sources, font_dir = argv[1], argv[2]
    out_dir = argv[3] if len(argv) > 3 else os.path.dirname(os.path.abspath(sources))
    with open(sources, encoding="utf-8") as fh:
        spec = json.load(fh)
    made = []
    for e in spec["fonts"]:
        text = bake(e, font_dir)
        with open(os.path.join(out_dir, e["out"]), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        made.append(e["out"])
    emit_result({"baked": made})
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
