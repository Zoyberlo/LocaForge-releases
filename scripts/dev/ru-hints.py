# The dictionary hints' word table (docs/PLAN-RUSSIANISMS-2026-12.md, the second level): from LanguageTool's Ukrainian
# replace lists (LGPL-2.1+) and VESUM in dict_uk's edition for LanguageTool, `morfologik-ukrainian-lt` (LGPL-2.1+ by its own
# README; dict_uk's other data files are CC BY-NC-SA, never use them here: DEF-276) — every word form whose EVERY reading
# the dictionaries frown on
# (a LanguageTool key's lemma, or VESUM's :bad). A form that is also a normal word («Вона» = she, not «вон»; «Хай»;
# «їх» the pronoun; «Схоже,» beside «схоже на») has a normal reading and is left out — the homonyms the measurement showed.
# Names and abbreviations are left out too.
#
# usage: python -I scripts/dev/ru-hints.py <lang-sources dir> <out .tsv.gz>
#   <lang-sources dir> = lt/replace.txt, lt/replace_soft.txt, morfologik-lt/morfologik-ukrainian-lt-6.8.7.jar (from
#   repo1.maven.org/maven2/ua/net/nlp/morfologik-ukrainian-lt/6.8.7/) — logs/lang-sources-2026-12-14
# Output (gzip, UTF-8, tab-separated): "#" comment lines (sources and licences), then one lemma a line
#   L <id> <lemma> <src: h = LanguageTool replace.txt, s = replace_soft.txt, b = VESUM :bad — any of them> <suggestions>
# then one form a line: <form> <lemma ids, comma-separated>.
import gzip, hashlib, io, os, re, sys, zipfile

src, out = sys.argv[1], sys.argv[2]
APOS = re.compile(r"[’ʼ`]")
norm = lambda s: APOS.sub("'", s)

def read_list(name):
    d = {}
    for ln in open(os.path.join(src, "lt", name), encoding="utf-8"):
        ln = ln.rstrip("\n")
        if not ln or ln.startswith("#") or "=" not in ln: continue
        k, v = ln.split("=", 1)
        k = norm(k.strip()).lower()
        if " " in k or not k: continue                     # phrases: not word forms (the plan's step 3)
        d[k] = v.strip()
    return d
hard, soft = read_list("replace.txt"), read_list("replace_soft.txt")

def lemma_src(lemma, tags):
    s = ("h" if lemma in hard else "") + ("s" if lemma in soft else "") + ("b" if ":bad" in tags else "")
    return s

def readings(path):
    """(form, lemma, tags) for every reading in the jar's ukrainian.dict: a Morfologik automaton (FSA, CFSA2 layout)
    of `<form>+<how to make the lemma><lemma's ending>+<tags>`, in UTF-8."""
    with zipfile.ZipFile(path) as z: data = z.read("org/languagetool/resource/uk/ukrainian.dict")
    if data[:5] != b"\\fsa\xc6": sys.exit("ukrainian.dict isn't a CFSA2 automaton")
    n = data[7]
    labels, a = data[8:8 + n], data[8 + n:]
    nodes = {}
    def arcs(node):
        """[(label, final, the node it goes to or 0)]"""
        if node in nodes: return nodes[node]
        out, o, last = [], node, False
        while not last:
            flags = a[o]; o += 1
            k = flags & 31
            if k: label = labels[k]
            else: label = a[o]; o += 1
            to = None                                       # None = the node right after this one
            if not flags & 0x80:
                to = shift = 0
                while True:
                    v = a[o]; o += 1
                    to |= (v & 0x7F) << shift; shift += 7
                    if not v & 0x80: break
            out.append((label, bool(flags & 0x20), to)); last = bool(flags & 0x40)
        nodes[node] = out = [(l, f, o if to is None else to) for l, f, to in out]
        return out
    def ends(node):
        stack, out = [(node, b"")], []
        while stack:
            at, pre = stack.pop()
            for label, final, to in arcs(at):
                s = pre + bytes((label,))
                if final: out.append(s)
                if to: stack.append((to, s))
        return out
    split = {}                                              # many forms share one node of readings
    SEP = ord("+")
    stack = [(arcs(0)[0][2], b"")]
    while stack:
        at, pre = stack.pop()
        for label, _, to in arcs(at):
            if label != SEP:
                if to: stack.append((to, pre + bytes((label,))))
                continue
            if to not in split: split[to] = [e.split(b"+", 1) for e in ends(to)]
            form = norm(pre.decode("utf-8")).lower()
            for how, tags in split[to]:
                cut = (how[0] - 65) & 0xFF                  # 255 = the whole form goes
                lemma = (b"" if cut == 255 else pre[:len(pre) - cut]) + how[1:]
                yield form, norm(lemma.decode("utf-8")).lower(), tags.decode("ascii")

VES = os.path.join(src, "morfologik-lt", "morfologik-ukrainian-lt-6.8.7.jar")
bad_tag = lambda tags: ":prop" in tags or ":abbr" in tags
# pass 1: the forms with a frowned-on reading, and their lemmas
flag = {}                                            # form -> {lemma: src}
for form, lemma, tags in readings(VES):
    if bad_tag(tags): continue
    s = lemma_src(lemma, tags)
    if s: flag.setdefault(form, {}).setdefault(lemma, set()).update(s)
# pass 2: a form with any normal reading (or a name's) is out
normal = set()
for form, lemma, tags in readings(VES):
    if form in flag and (bad_tag(tags) or not lemma_src(lemma, tags)): normal.add(form)
keep = {f: l for f, l in flag.items() if f not in normal}

lemmas = sorted({l for ls in keep.values() for l in ls})
ids = {l: i for i, l in enumerate(lemmas)}
srcs = {}
for ls in keep.values():
    for l, s in ls.items(): srcs.setdefault(l, set()).update(s)
digest = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()[:16]
# no name and no time in the gzip header: the same sources give the same file
with open(out, "wb") as raw, gzip.GzipFile("", "wb", 9, raw, mtime=0) as gz, io.TextIOWrapper(gz, "utf-8", newline="\n") as w:
    w.write("# LocaForge's dictionary hints (scripts/dev/ru-hints.py). Data: LanguageTool's Ukrainian replace.txt and "
            "replace_soft.txt (github.com/languagetool-org/languagetool) and VESUM as dict_uk's morfologik-ukrainian-lt "
            "6.8.7 has it (github.com/brown-uk/dict_uk), both LGPL-2.1-or-later.\n")
    w.write(f"# sha256/16: replace.txt {digest(os.path.join(src, 'lt', 'replace.txt'))} replace_soft.txt "
            f"{digest(os.path.join(src, 'lt', 'replace_soft.txt'))} morfologik-ukrainian-lt-6.8.7.jar {digest(VES)}\n")
    for l in lemmas:
        sugg = hard.get(l) or soft.get(l) or ""
        w.write(f"L\t{ids[l]}\t{l}\t{''.join(sorted(srcs[l]))}\t{sugg}\n")
    for f in sorted(keep):
        w.write(f"{f}\t{','.join(str(ids[l]) for l in sorted(keep[f]))}\n")
print("flagged forms", len(flag), "with a normal reading", len(normal), "kept forms", len(keep), "lemmas", len(lemmas))
by = {}
for l in lemmas:
    for c in srcs[l]: by[c] = by.get(c, 0) + 1
print("lemmas per source", by, "out", out, os.path.getsize(out), "bytes")
