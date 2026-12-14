# The dictionary hints' word table (docs/PLAN-RUSSIANISMS-2026-12.md, the second level): from LanguageTool's Ukrainian
# replace lists (LGPL-2.1+) and VESUM (dict_uk, GPL-3.0) — every word form whose EVERY reading the dictionaries frown on
# (a LanguageTool key's lemma, or VESUM's :bad). A form that is also a normal word («Вона» = she, not «вон»; «Хай»;
# «їх» the pronoun; «Схоже,» beside «схоже на») has a normal reading and is left out — the homonyms the measurement showed.
# Names and abbreviations are left out too.
#
# usage: python -I scripts/dev/ru-hints.py <lang-sources dir> <out .tsv.gz>
#   <lang-sources dir> = lt/replace.txt, lt/replace_soft.txt, vesum/dict_corp_vis.txt.bz2 (logs/lang-sources-2026-12-14)
# Output (gzip, UTF-8, tab-separated): "#" comment lines (sources and licences), then one lemma a line
#   L <id> <lemma> <src: h = LanguageTool replace.txt, s = replace_soft.txt, b = VESUM :bad — any of them> <suggestions>
# then one form a line: <form> <lemma ids, comma-separated>.
import bz2, gzip, hashlib, os, re, sys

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
    """(form, lemma, tags) for every line of VESUM, names and abbreviations out."""
    lemma = None
    with bz2.open(path, "rt", encoding="utf-8") as f:
        for ln in f:
            if not ln.strip() or ln.startswith("#"): continue
            body = ln.split("#", 1)[0]
            parts = body.split()
            if len(parts) < 2: continue
            form, tags = norm(parts[0]), parts[1]
            if not ln.startswith(" "): lemma = form.lower()
            yield form.lower(), lemma, tags

VES = os.path.join(src, "vesum", "dict_corp_vis.txt.bz2")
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
with gzip.open(out, "wt", encoding="utf-8", compresslevel=9) as w:
    w.write("# LocaForge's dictionary hints (scripts/dev/ru-hints.py). Data: LanguageTool's Ukrainian replace.txt and "
            "replace_soft.txt (LGPL-2.1-or-later, github.com/languagetool-org/languagetool) and VESUM from dict_uk v6.8.6 "
            "(GPL-3.0, github.com/brown-uk/dict_uk).\n")
    w.write(f"# sha256/16: replace.txt {digest(os.path.join(src, 'lt', 'replace.txt'))} replace_soft.txt "
            f"{digest(os.path.join(src, 'lt', 'replace_soft.txt'))} dict_corp_vis.txt.bz2 {digest(VES)}\n")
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
