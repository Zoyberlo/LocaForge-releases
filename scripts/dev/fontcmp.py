"""The font comparison picture, for a game whose own fonts lack Ukrainian letters (the game-recon skill,
.claude/skills/game-recon/SKILL.md -> "Font recon"). A dev tool, never shipped; Python + Pillow, nothing else.

It answers two questions, for the author to decide from one picture:
  1. Which letters does each game font lack? Found by RENDERING each letter, not by reading the font's cmap or the
     game's baked atlas: a letter counts as drawn only when it has ink and isn't the font's .notdef box.
  2. How do the missing letters look taken from free (OFL) candidate fonts, sized to the game font (an upper-case letter
     to its cap height, a lower-case one to its x-height)? And i / I with or without dots from the game's own Latin.

    python -I scripts/dev/fontcmp.py --game "Trajan ru=<dir>/TrajanPro-Bold_ru.otf" --latin "Trajan ru=<dir>/TrajanPro-Bold.otf"
        --candidate "Forum=<dir>/Forum-Regular.ttf" --candidate "EB Garamond=<dir>/EBGaramond.ttf"
        --text "<a title of the game's, in Ukrainian>" --out <scratch>/fonts-compare.png

Run it with `python -I`: the fonts come out of a game or a download, so neither the current folder nor this script's
may lend Python a module. A per-user Pillow (`pip install --user pillow`), which -I leaves out of sys.path, is appended
to it as the last place to look.

The picture holds the game's own glyphs: keep it local (the scratchpad, logs/), never commit it, publish it or put it
in a package (decisions.md -> "The separate locale: Team Cherry's fonts": no pixel of a game's font ships).
stdout: what each font lacks and the picture's path; errors: stderr, exit 1 (bad arguments: 2)."""
import argparse
import os
import sys


def chars(*codes):
    return "".join(chr(c) for c in codes)


# Letters by code point: a Cyrillic i and a Latin i look the same in source.
RUSSIAN_ONLY = chars(0x0401, 0x042A, 0x042B, 0x042D, 0x0451, 0x044A, 0x044B, 0x044D)   # Yo, hard sign, Yery, E (both cases)
UK_OWN = chars(0x0490, 0x0404, 0x0406, 0x0407, 0x0491, 0x0454, 0x0456, 0x0457)         # Ghe with upturn, Ukrainian Ie, I, Yi
APOSTROPHE = chr(0x02BC)                                                                 # the Ukrainian apostrophe
UK_ALPHABET = "".join(chr(c) for c in range(0x0410, 0x0450) if chr(c) not in RUSSIAN_ONLY) + UK_OWN
PUNCTUATION = APOSTROPHE + chars(0x2019, 0x00AB, 0x00BB, 0x2014, 0x2026)                 # ' (right quote) << >> -- ...
LETTERS = UK_ALPHABET + PUNCTUATION
# What a game font's own Latin may lend: i, i with diaeresis (both cases), and its right quote as the apostrophe.
TWIN = {chr(0x0456): "i", chr(0x0457): chr(0x00EF), chr(0x0406): "I", chr(0x0407): chr(0x00CF), APOSTROPHE: chr(0x2019)}
NOTDEF_PROBE = chr(0xFFFF)   # a noncharacter: no font maps it, so it renders the font's .notdef
DEFAULT_TEXTS = [
    "Ґудзик · Їжак · Єдиний Ірій",
    "Її ґанок, є, ї, і — пʼять своїх слів.",
]

BG, FG, DIM, HEAD = (16, 18, 24), (232, 226, 210), (140, 145, 160), (120, 190, 255)
COLOR = {"own": FG, "latin": (150, 215, 150), "cand": (255, 190, 90), "missing": (235, 80, 80)}


def fail(msg, code=1):
    print("fontcmp: " + msg, file=sys.stderr)
    sys.exit(code)


def pillow():
    """Pillow, also from the user's own site-packages, which `python -I` leaves out. Appended, so nothing there
    shadows the standard library; the current folder and this script's stay out of sys.path."""
    try:
        from PIL import Image, ImageDraw, ImageFont
        return Image, ImageDraw, ImageFont
    except ImportError:
        pass
    import site
    user = site.getusersitepackages()
    if user and os.path.isdir(user) and user not in sys.path:
        sys.path.append(user)
    try:
        from PIL import Image, ImageDraw, ImageFont
        return Image, ImageDraw, ImageFont
    except ImportError:
        fail("Pillow is needed: python -m pip install --user pillow")


Image, ImageDraw, ImageFont = pillow()


class Face:
    """One font file: its sizes, what it draws (by rendering) and its cap height / x-height per em."""

    def __init__(self, name, path):
        self.name, self.path, self.cache = name, path, {}
        try:
            self.probe = self.font(100)
        except OSError as e:
            fail("can't open the font '%s' (%s): %s" % (name, path, e))
        self.notdef = self.mask(NOTDEF_PROBE)
        self.cap = self.height("H", chr(0x041D))   # H, else the Cyrillic En
        self.xh = self.height("x", chr(0x0445))    # x, else the Cyrillic Ha

    def font(self, size):
        if size not in self.cache:
            self.cache[size] = ImageFont.truetype(self.path, size, layout_engine=ImageFont.Layout.BASIC)
        return self.cache[size]

    def mask(self, ch):
        m = self.probe.getmask(ch)
        return m.size, bytes(m)

    def draws(self, ch):
        if ch.isspace():
            return True
        size, data = self.mask(ch)
        if 0 in size or not any(data):
            return False   # no ink: an empty glyph, or a font whose .notdef is blank
        return (size, data) != self.notdef

    def height(self, *probes):
        for ch in probes:
            if self.draws(ch):
                return -self.font(400).getbbox(ch, anchor="ls")[1] / 400
        return None

    def lacks(self, letters):
        return "".join(c for c in letters if not self.draws(c))


def scale(base, donor, ch):
    """A borrowed letter's size: an upper-case one (or a sign) to the game font's cap height, a lower-case one to its
    x-height."""
    a, b = (base.xh, donor.xh) if ch.islower() else (base.cap, donor.cap)
    return a / b if a and b else 1.0


def pick_alone(face):
    return lambda ch: (face, ch, "own" if face.draws(ch) else "missing")


def pick_mix(game, latin, cand, take):
    """The game font's own letter; else its Latin twin (i, i with diaeresis, the right quote) from the game's Latin
    font; else the candidate's. `take` = letters borrowed even where the game font draws them (to compare)."""
    def pick(ch):
        if ch not in take and game.draws(ch):
            return game, ch, "own"
        twin = TWIN.get(ch)
        if twin and latin.draws(twin):
            return latin, twin, "latin"
        if cand and cand.draws(ch):
            return cand, ch, "cand"
        return game, ch, "own" if game.draws(ch) else "missing"
    return pick


def layout(text, base, size, pick):
    """-> ([(x, ch, drawn, face, px, kind, width)], total width)."""
    items, x = [], 0.0
    for ch in text:
        face, drawn, kind = pick(ch)
        if kind == "missing":
            w = size * 0.55
            items.append((x, ch, ch, base, size, kind, w))
            x += w + size * 0.08
            continue
        px = size if face is base else max(4, round(size * scale(base, face, ch)))
        w = face.font(px).getlength(drawn)
        items.append((x, ch, drawn, face, px, kind, w))
        x += w
    return items, x


def ui_font(size, bold=False):
    win = os.environ.get("WINDIR", "C:/Windows")
    names = ["arialbd.ttf", "DejaVuSans-Bold.ttf"] if bold else ["arial.ttf", "DejaVuSans.ttf"]
    places = [os.path.join(win, "Fonts", names[0]), "/usr/share/fonts/truetype/dejavu/" + names[1],
              "/System/Library/Fonts/Supplemental/" + ("Arial Bold.ttf" if bold else "Arial.ttf")]
    for p in places:
        if os.path.isfile(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default(size)


def named(values, what):
    """["NAME=PATH", ...] -> [(name, path)]; no "=" -> the file's name."""
    out = []
    for v in values or []:
        name, sep, path = v.partition("=")
        if not sep:
            name, path = os.path.splitext(os.path.basename(v))[0], v
        name, path = name.strip(), path.strip()
        if not os.path.isfile(path):
            fail("%s '%s': no such file: %s" % (what, name, path))
        if any(n == name for n, _ in out):
            fail("%s '%s' given twice" % (what, name), 2)
        out.append((name, path))
    return out


def parse_args(argv):
    ap = argparse.ArgumentParser(
        prog="python -I scripts/dev/fontcmp.py",
        description="The font comparison picture: which Ukrainian letters a game's fonts lack (found by rendering) "
                    "and how they look taken from OFL candidate fonts. Dev-only; the picture holds the game's glyphs - "
                    "keep it local, never commit or ship it.",
        epilog="Take the game's fonts out first, into a scratch folder (Unity: a Font object's m_FontData, read with "
               "UnityPy; a TMP asset's atlas is NOT a font file). The game's Russian fonts may be used for their "
               "Cyrillic letter shapes; a sample text in Russian is refused. Colours: white = the game font's own, "
               "green = its Latin twin, orange = the candidate's, red box = missing.")
    ap.add_argument("--game", action="append", required=True, metavar="NAME=FONT",
                    help="a font file of the game (TTF / OTF); repeat for each")
    ap.add_argument("--latin", action="append", metavar="NAME=FONT",
                    help="the game's Latin font of the same family as the game font NAME (e.g. its English one): "
                         "lends i, i with diaeresis and the right quote; default: the game font itself")
    ap.add_argument("--candidate", action="append", metavar="NAME=FONT",
                    help="a free (OFL) font to borrow the missing letters from; repeat for each")
    ap.add_argument("--text", action="append", metavar="SAMPLE",
                    help="a sample line in Ukrainian (repeat; best: the game's own names and titles); "
                         "default: two lines with every letter Ukrainian adds")
    ap.add_argument("--text-file", metavar="FILE", help="sample lines, one a line (UTF-8)")
    ap.add_argument("--take", default="", metavar="LETTERS",
                    help="letters borrowed even where the game font draws them - to compare its own with a candidate's")
    ap.add_argument("--size", type=int, default=48, help="the samples' size in pixels (default 48)")
    ap.add_argument("--out", required=True, metavar="PNG", help="where the picture goes")
    a = ap.parse_args(argv)
    texts = list(a.text or [])
    if a.text_file:
        try:
            with open(a.text_file, encoding="utf-8-sig") as f:
                texts += [ln.rstrip("\r\n") for ln in f if ln.strip()]
        except OSError as e:
            fail("can't read the text file: %s" % e)
    a.texts = texts or DEFAULT_TEXTS
    ru = sorted({c for t in a.texts for c in t if c in RUSSIAN_ONLY})
    if ru:
        fail("the sample has letters Ukrainian doesn't use (%s): LocaForge never works with Russian - give a Ukrainian "
             "sample" % " ".join(ru), 2)
    if not 8 <= a.size <= 400:
        fail("--size must be 8..400", 2)
    return a


def main(argv):
    a = parse_args(argv)
    games = [Face(n, p) for n, p in named(a.game, "game font")]
    cands = [Face(n, p) for n, p in named(a.candidate, "candidate")]
    latin = {}
    for n, p in named(a.latin, "Latin font"):
        if not any(g.name == n for g in games):
            fail("--latin '%s' names no --game font" % n, 2)
        latin[n] = Face(n + " (Latin)", p)
    size, rows = a.size, []

    def header(text):
        rows.append(("h", text))

    def row(label, base, text, pick):
        items, w = layout(text, base, size, pick)
        rows.append(("r", label, base, items, w))

    header("1. The game's fonts as they are (red box = a letter the font doesn't draw, found by rendering)")
    for g in games:
        for t in a.texts:
            row(g.name, g, t, pick_alone(g))
    if cands:
        take = "".join(c for c in a.take if not c.isspace())
        header("2. The missing letters borrowed: green = the game's own Latin twin, orange = the candidate's, sized to "
               "the game font" + ("; taken even where it draws them: " + take if take else ""))
        for g in games:
            for c in cands:
                for t in a.texts:
                    row(g.name + " + " + c.name, g, t, pick_mix(g, latin.get(g.name, g), c, take))
        header("3. Each candidate alone")
        for c in cands:
            for t in a.texts:
                row(c.name, c, t, pick_alone(c))

    lab, hf = ui_font(18), ui_font(22, bold=True)
    label_w = 40 + max(lab.getlength(r[1]) for r in rows if r[0] == "r")
    legend = ("White = the game font's own · green = its Latin twin · orange = from the candidate · red = missing.  "
              "The game's own glyphs are in this picture: keep it local, never commit or ship it.")
    width = 40 + max([label_w + r[4] for r in rows if r[0] == "r"] + [hf.getlength(r[1]) for r in rows if r[0] == "h"]
                     + [lab.getlength(legend)])
    row_h, head_h = int(size * 1.6) + 10, 52
    height = 50 + sum(head_h if r[0] == "h" else row_h for r in rows) + 20
    im = Image.new("RGB", (int(width), int(height)), BG)
    d = ImageDraw.Draw(im)
    d.text((20, 34), legend, font=lab, fill=DIM, anchor="ls")
    y = 50
    for r in rows:
        if r[0] == "h":
            d.text((20, y + 38), r[1], font=hf, fill=HEAD, anchor="ls")
            y += head_h
            continue
        _, label, base, items, _w = r
        line = y + int(size * 1.2)
        d.text((20, line), label, font=lab, fill=DIM, anchor="ls")
        for x, ch, drawn, face, px, kind, w in items:
            x0 = label_w + x
            if kind == "missing":
                h = size * ((base.xh if ch.islower() else base.cap) or 0.7)
                d.rectangle([x0 + 2, line - h, x0 + w - 2, line], outline=COLOR[kind], width=2)
            else:
                d.text((x0, line), drawn, font=face.font(px), fill=COLOR[kind], anchor="ls")
        y += row_h
    out_dir = os.path.dirname(os.path.abspath(a.out))
    os.makedirs(out_dir, exist_ok=True)
    im.save(a.out)

    def show(letters):
        return " ".join(letters) if letters else "-"
    for kind, faces in (("game", games), ("Latin", list(latin.values())), ("candidate", cands)):
        for f in faces:
            wanted = LETTERS if kind != "Latin" else "".join(TWIN.values())
            print("%-9s %-24s lacks %s   (%s)" % (kind, f.name, show(f.lacks(wanted)), os.path.basename(f.path)))
    missing_in_texts = sorted({c for t in a.texts for c in t if not c.isspace() and all(not g.draws(c) for g in games)})
    print("sample letters no game font draws: %s" % show(missing_in_texts))
    print("picture: %s (%d x %d)" % (os.path.abspath(a.out), im.size[0], im.size[1]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
